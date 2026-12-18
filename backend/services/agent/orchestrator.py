"""Agent Orchestrator - coordinates the model/tool loop and response assembly."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

from .runtime_manager import RuntimeManager
from .inference_client import InferenceClient
from .conversation_manager import ConversationManager
from .tool_executor import ToolExecutor
from .prompt_manager import build_system_prompt, filter_relevant_tools
from .schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentContext,
    ToolCall,
)
from .exceptions import (
    RuntimeUnavailableError,
    ModelResponseError,
    ToolExecutionError,
    ToolNotFoundError,
    ToolValidationError,
    ConversationError,
)

logger = logging.getLogger(__name__)

_TEXT_TOOL_CALL_RE = re.compile(
    r"<start_function_call>\s*(?:call:)?([A-Za-z0-9_]+)\s*\{(.*?)\}(?=\s*(?:<end_function_call>|$))",
    re.S,
)
_ARG_RE = re.compile(
    r"([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(?:<escape>(.*?)<escape>|([^,}]*))",
    re.S,
)
_SPECIAL_TOKEN_RE = re.compile(
    r"</?(?:start_function_call|end_function_call|start_function_response|end_function_response|escape|start_of_turn|end_of_turn|think)>"
)

_KNOWN_MODEL_IDS: Optional[set[str]] = None


def _known_model_ids() -> set[str]:
    global _KNOWN_MODEL_IDS
    if _KNOWN_MODEL_IDS is not None:
        return _KNOWN_MODEL_IDS
    ids: set[str] = set()
    try:
        manifest = Path(__file__).resolve().parents[2] / "config" / "models.yaml"
        data = yaml.safe_load(manifest.read_text(encoding="utf-8")) or {}
        for feature_models in data.values():
            if isinstance(feature_models, dict):
                ids.update(str(model_id) for model_id in feature_models)
    except Exception as exc:
        logger.warning("Could not load model registry for tool validation: %s", exc)
    _KNOWN_MODEL_IDS = ids
    return ids


def _coerce_arg(value: str) -> Any:
    raw = value.strip()
    if raw in ("true", "false"):
        return raw == "true"
    if re.fullmatch(r"-?\d+", raw):
        try:
            return int(raw)
        except ValueError:
            return raw
    if re.fullmatch(r"-?\d+\.\d+", raw):
        try:
            return float(raw)
        except ValueError:
            return raw
    return raw


def parse_text_tool_calls(text: str) -> List[Dict[str, Any]]:
    """Parse FunctionGemma-style raw text tool calls from model output."""
    calls: List[Dict[str, Any]] = []
    if not text:
        return calls
    for idx, match in enumerate(_TEXT_TOOL_CALL_RE.finditer(text)):
        name = match.group(1).strip()
        raw_args = match.group(2) or ""
        arguments: Dict[str, Any] = {}
        for arg_match in _ARG_RE.finditer(raw_args):
            key = arg_match.group(1)
            value = arg_match.group(2) if arg_match.group(2) is not None else arg_match.group(3)
            arguments[key] = _coerce_arg(value or "")
        calls.append({"id": f"call_{idx}", "name": name, "arguments": arguments})
    return calls


def clean_model_text(text: str) -> str:
    """Remove raw function-call markup from model text."""
    if not text:
        return ""
    cleaned = _TEXT_TOOL_CALL_RE.sub("", text)
    cleaned = _SPECIAL_TOKEN_RE.sub("", cleaned)
    # Residual fragments from truncated FunctionGemma calls are never user-facing.
    cleaned = re.sub(r"<start_function_call>.*$", "", cleaned, flags=re.S)
    cleaned = re.sub(r"(?m)^\s*call:[A-Za-z0-9_]+\b.*$", "", cleaned)
    cleaned = cleaned.strip()
    if cleaned and not re.search(r"[A-Za-z0-9]", cleaned):
        return ""
    return cleaned


class AgentOrchestrator:
    """Orchestrates the Agent chat flow: runtime, model, tools, conversation."""

    def __init__(
        self,
        runtime_manager: RuntimeManager,
        inference_client: InferenceClient,
        conversation_manager: ConversationManager,
        tool_executor: ToolExecutor,
        max_tool_rounds: int = 5,
    ):
        self.runtime_manager = runtime_manager
        self.inference_client = inference_client
        self.conversation_manager = conversation_manager
        self.tool_executor = tool_executor
        self.max_tool_rounds = max_tool_rounds

    async def process_chat(self, request: AgentChatRequest) -> AgentChatResponse:
        """Process a single chat request through the full model/tool loop."""
        # Get or create conversation state
        state = self.conversation_manager.get_or_create(request.conversation_id)

        # Update context from request
        if request.context:
            state.update_context(request.context)
        if request.workspace_id:
            state.workspace_id = request.workspace_id
            if state.context:
                state.context.workspace_id = request.workspace_id
            else:
                state.context = AgentContext(workspace_id=request.workspace_id)

        if request.resend:
            self.conversation_manager.resume_user_message(request.conversation_id, request.message)
        else:
            self.conversation_manager.add_user_message(request.conversation_id, request.message)

        # Mark activity in runtime manager
        epoch = self.runtime_manager.mark_activity()
        active_count = self.runtime_manager.increment_active_requests()

        tool_calls: List[ToolCall] = []
        final_message = ""
        turn_state = "completed"

        try:
            # Run the model/tool loop
            for round_num in range(self.max_tool_rounds):
                logger.debug("Agent turn %d/%d for conversation %s",
                           round_num + 1, self.max_tool_rounds, request.conversation_id)

                # Get response from model
                response = await self._call_model(request.conversation_id, state)

                # Check if model wants to call tools
                tool_calls_in_response = self._extract_tool_calls(response)

                if not tool_calls_in_response:
                    # No tool calls - this is the final response
                    final_message = self._extract_text(response)
                    break

                # Execute tool calls
                round_tool_calls = await self._execute_tool_calls(
                    tool_calls_in_response,
                    state.context,
                    state,
                )
                tool_calls.extend(round_tool_calls)

                # Add tool results to conversation
                for tc in round_tool_calls:
                    if tc.status == "completed":
                        self.conversation_manager.add_tool_result(
                            request.conversation_id,
                            tc.tool,
                            tc.operation_id or tc.error or "completed",
                        )
                    else:
                        self.conversation_manager.add_tool_result(
                            request.conversation_id,
                            tc.tool,
                            f"ERROR: {tc.error}",
                        )

                # Continue loop for model to process tool results

            else:
                # Max tool rounds reached
                logger.warning("Max tool rounds (%d) reached for conversation %s",
                             self.max_tool_rounds, request.conversation_id)
                final_message = "I've reached the maximum number of tool calls for this request. Please try a simpler query or break it into multiple steps."
                turn_state = "completed"

        except RuntimeUnavailableError as exc:
            turn_state = "error"
            final_message = f"Agent runtime is unavailable: {exc}"
            logger.error("Runtime unavailable: %s", exc)
        except ModelResponseError as exc:
            turn_state = "error"
            final_message = f"Model error: {exc}"
            logger.error("Model error: %s", exc)
        except Exception as exc:
            turn_state = "error"
            final_message = f"Unexpected error: {exc}"
            logger.exception("Unexpected error in agent orchestrator")

        finally:
            # Decrement active requests
            self.runtime_manager.decrement_active_requests()

        # Add assistant message to history
        self.conversation_manager.add_assistant_message(
            request.conversation_id,
            final_message,
            tool_calls,
        )

        # Generate conversation ID if new
        conv_id = request.conversation_id or state.conversation_id

        return AgentChatResponse(
            conversation_id=conv_id,
            message=final_message,
            state=turn_state,
            tool_calls=tool_calls,
        )

    async def _call_model(
        self,
        conversation_id: str,
        state,
    ) -> Dict[str, Any]:
        """Call the model with current conversation state."""
        # Build system prompt
        system_prompt = build_system_prompt(state.context, state.get_recent_history(6))

        # Build messages
        messages = state.get_messages_for_model()

        # Filter relevant tools
        tools = filter_relevant_tools(messages[-1].get("content", "") if messages else "", state.context)

        # Call model
        response = await self.inference_client.chat_completion(
            messages=[{"role": "system", "content": system_prompt}] + messages,
            tools=tools,
            tool_choice="auto",
            temperature=0.7,
            top_p=0.95,
            max_tokens=2048,
        )

        return response

    def _extract_tool_calls(self, response: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Extract tool calls from model response."""
        try:
            choices = response.get("choices", [])
            if not choices:
                return []

            message = choices[0].get("message", {})
            tool_calls = message.get("tool_calls", [])

            # Convert to standard format
            result = []
            for tc in tool_calls:
                func = tc.get("function", {})
                raw_args = func.get("arguments", "{}")
                try:
                    args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                except (TypeError, ValueError):
                    args = {}
                result.append({
                    "id": tc.get("id", ""),
                    "name": func.get("name", ""),
                    "arguments": args if isinstance(args, dict) else {},
                })
            if result:
                return result
            # FunctionGemma emits raw text tool calls instead of structured tool_calls.
            return parse_text_tool_calls(message.get("content", "") or "")
        except Exception as exc:
            logger.warning("Failed to extract tool calls: %s", exc)
            return []

    def _extract_text(self, response: Dict[str, Any]) -> str:
        """Extract text content from model response."""
        try:
            choices = response.get("choices", [])
            if not choices:
                return ""

            message = choices[0].get("message", {})
            return clean_model_text(message.get("content", "") or "")
        except Exception:
            return ""

    def normalize_tool_call(
        self,
        tool_name: str,
        arguments: Dict[str, Any],
        state,
    ) -> Dict[str, Any]:
        """Fill missing/placeholder context and drop invalid model-invented values."""
        args = dict(arguments or {})
        context = state.context
        workspace_id = state.workspace_id or (getattr(context, "workspace_id", None) if context else None)
        if workspace_id:
            # Workspace ownership is server context, never model-invented text.
            args["workspace_id"] = workspace_id

        if tool_name == "generate_mesh":
            image_file_id = getattr(context, "active_image_file_id", None) if context else None
            if image_file_id:
                args["image_file_id"] = image_file_id
            if "image_asset_id" in args and not args.get("image_file_id"):
                args["image_file_id"] = args.pop("image_asset_id")
            model_id = str(args.get("model_id") or "").strip()
            if model_id and model_id not in _known_model_ids():
                args.pop("model_id", None)
            if "parameters" in args and not isinstance(args.get("parameters"), dict):
                args.pop("parameters", None)
            image_name = getattr(context, "active_image_name", None) if context else None
            prompt = str(args.get("prompt") or "").strip()
            if prompt and (prompt == image_name or prompt.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))):
                args.pop("prompt", None)

        if tool_name in ("retopology", "unwrap_uv", "generate_lod", "generate_collision", "auto_rig", "export_engine_pack", "export_mesh") and not args.get("source_asset_id") and not args.get("asset_id"):
            active_asset_id = getattr(context, "active_asset_id", None) if context else None
            if active_asset_id:
                args["source_asset_id"] = active_asset_id
        return args

    async def _execute_tool_calls(
        self,
        tool_calls: List[Dict[str, Any]],
        context: Optional[AgentContext],
        state=None,
    ) -> List[ToolCall]:
        """Execute multiple tool calls sequentially."""
        results = []

        for tc in tool_calls:
            tool_name = tc.get("name", "")
            arguments = tc.get("arguments", {})
            if state is not None:
                arguments = self.normalize_tool_call(tool_name, arguments, state)
            call_id = tc.get("id", "")

            logger.info("Executing tool: %s with args: %s", tool_name, arguments)

            tool_call = ToolCall(
                tool=tool_name,
                arguments=arguments,
                status="pending",
            )

            try:
                result = await self.tool_executor.execute(tool_name, arguments, context)

                tool_call.status = "completed"
                tool_call.operation_id = self._extract_operation_id(result)
                tool_call.result_summary = self._summarize_result(result)

                logger.info("Tool %s completed: %s", tool_name, tool_call.operation_id)

            except ToolNotFoundError as exc:
                tool_call.status = "failed"
                tool_call.error = str(exc)
                logger.error("Tool not found: %s", exc)

            except ToolValidationError as exc:
                tool_call.status = "failed"
                tool_call.error = f"Validation error: {exc}"
                logger.error("Tool validation error: %s", exc)

            except ToolExecutionError as exc:
                tool_call.status = "failed"
                tool_call.error = str(exc)
                logger.error("Tool execution error: %s", exc)

            except Exception as exc:
                tool_call.status = "failed"
                tool_call.error = f"Unexpected error: {exc}"
                logger.exception("Unexpected tool error")

            results.append(tool_call)

        return results

    def _extract_operation_id(self, result: Any) -> Optional[str]:
        """Extract operation_id or job_id from tool result."""
        if isinstance(result, dict):
            return result.get("operation_id") or result.get("job_id") or result.get("id")
        return None

    def _summarize_result(self, result: Any) -> Optional[str]:
        """Build a short, human-readable summary from a real tool result."""
        if not isinstance(result, dict):
            return str(result)[:200] if result is not None else None
        parts: List[str] = []
        for key in ("status", "execution_status", "message"):
            if result.get(key):
                parts.append(str(result[key]))
                break
        if result.get("progress") is not None:
            parts.append(f"progress {float(result['progress']) * 100:.0f}%")
        for key in ("stage", "operation_id", "job_id", "asset_id", "error"):
            if result.get(key):
                parts.append(f"{key}={result[key]}")
        if not parts:
            return json.dumps(result, default=str)[:200]
        return " · ".join(parts)[:400]
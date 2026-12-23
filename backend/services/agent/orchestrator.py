"""Agent Orchestrator - coordinates the model/tool loop and response assembly."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from typing import Any, Dict, List, Optional

from core.scheduler.database_manager import DatabaseManager
from .hosted_config import resolve_hosted_config
from .inference_client import InferenceClient
from .conversation_manager import ConversationManager
from .tool_executor import ToolExecutor
from .prompt_manager import build_system_prompt, filter_relevant_tools
from .tool_registry import get_tool_registry
from .schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentContext,
    ToolCall,
    resolve_reasoning_effort,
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

_XML_TOOL_CALL_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL | re.IGNORECASE)
_XML_FUNC_RE = re.compile(r"<function\s*=\s*([a-zA-Z0-9_-]+)\s*>(.*?)</function>", re.DOTALL | re.IGNORECASE)
_XML_PARAM_RE = re.compile(r"<parameter\s*=\s*([a-zA-Z0-9_-]+)\s*>(.*?)</parameter>", re.DOTALL | re.IGNORECASE)


def strip_and_extract_xml_tool_calls(
    text: str,
    round_num: int = 0,
) -> tuple[str, List[Dict[str, Any]]]:
    """Strip raw <tool_call> XML blocks emitted in content and parse them as tool calls."""
    extracted: List[Dict[str, Any]] = []
    for idx, block in enumerate(_XML_TOOL_CALL_RE.findall(text or "")):
        fn_match = _XML_FUNC_RE.search(block)
        if not fn_match:
            continue
        name = fn_match.group(1).strip()
        args: Dict[str, Any] = {}
        for key, raw_val in _XML_PARAM_RE.findall(fn_match.group(2)):
            val = raw_val.strip()
            try:
                args[key.strip()] = json.loads(val)
            except (TypeError, ValueError):
                args[key.strip()] = val
        extracted.append({
            "id": f"call_xml_{round_num}_{idx}_{uuid.uuid4().hex[:8]}",
            "name": name,
            "arguments": args,
        })
    cleaned = _XML_TOOL_CALL_RE.sub("", text or "")
    open_idx = cleaned.lower().find("<tool_call")
    if open_idx != -1:
        cleaned = cleaned[:open_idx]
    return cleaned.strip(), extracted


class AgentOrchestrator:
    """Orchestrates the Agent chat flow: hosted model, tools, conversation."""

    def __init__(
        self,
        inference_client: InferenceClient,
        conversation_manager: ConversationManager,
        tool_executor: ToolExecutor,
        max_tool_rounds: int = 5,
    ):
        self.inference_client = inference_client
        self.conversation_manager = conversation_manager
        self.tool_executor = tool_executor
        self.max_tool_rounds = max_tool_rounds

    async def process_chat(self, request: AgentChatRequest) -> AgentChatResponse:
        """Process a single chat request through the full model/tool loop."""
        # Get or create conversation state and serialize turns per conversation.
        state = self.conversation_manager.get_or_create(request.conversation_id)
        request.conversation_id = state.conversation_id
        request.request_id = request.request_id or uuid.uuid4().hex
        await state.turn_lock.acquire()
        try:
            state.begin_turn()
        except Exception:
            state.turn_lock.release()
            raise

        # Update context from request
        if request.context:
            state.update_context(request.context, request.workspace_id)
        elif request.workspace_id:
            state.set_workspace(request.workspace_id)

        if request.resend:
            self.conversation_manager.resume_user_message(request.conversation_id, request.message)
        else:
            self.conversation_manager.add_user_message(request.conversation_id, request.message)

        tool_calls: List[ToolCall] = []
        executed_signatures: set[str] = set()
        final_message = ""
        turn_state = "completed"

        try:
            # Run the model/tool loop
            for round_num in range(self.max_tool_rounds):
                logger.debug("Agent turn %d/%d for conversation %s",
                           round_num + 1, self.max_tool_rounds, request.conversation_id)

                # Get response from model
                response = await self._call_model(request.conversation_id, state, request.context, original_message=request.message)

                # Check if model wants to call tools (structured or XML fallback)
                tool_calls_in_response = self._extract_tool_calls(response)
                if not tool_calls_in_response:
                    raw_text = self._extract_text(response)
                    clean_text, xml_calls = strip_and_extract_xml_tool_calls(raw_text, round_num)
                    if xml_calls:
                        allowed_names = {
                            t.get("function", {}).get("name")
                            for t in filter_relevant_tools(request.message, state.context)
                        }
                        tool_calls_in_response = [tc for tc in xml_calls if tc["name"] in allowed_names]
                    if not tool_calls_in_response:
                        if not clean_text:
                            # Reasoning-only replies can arrive with empty final content; ask once for the answer.
                            retry_response = await self._call_model(
                                request.conversation_id,
                                state,
                                request.context,
                                nudge_final_answer=True,
                                original_message=request.message,
                            )
                            tool_calls_in_response = self._extract_tool_calls(retry_response)
                            if not tool_calls_in_response:
                                clean_text = self._extract_text(retry_response)
                        if tool_calls_in_response:
                            pass
                        else:
                            final_message = clean_text or "I couldn't produce a reply for that request. Please try again."
                            break

                normalized_calls = [
                    {
                        **call,
                        "arguments": self.normalize_tool_call(
                            call.get("name", ""),
                            call.get("arguments", {}),
                            state,
                        ),
                    }
                    for call in tool_calls_in_response
                ]
                state.add_assistant_tool_calls(
                    normalized_calls,
                    self._extract_text(response) or None,
                )

                # Execute each call once, preserving model order and returning a result for duplicates.
                round_tool_calls: List[ToolCall] = []
                for call in normalized_calls:
                    tool_name = str(call.get("name") or "")
                    arguments = call.get("arguments", {})
                    signature = json.dumps(
                        {"tool": tool_name, "arguments": arguments},
                        sort_keys=True,
                        default=str,
                    )
                    call_id = str(call.get("id") or f"call_{uuid.uuid4().hex}")
                    duplicate_generation = (
                        tool_name == "generate_mesh"
                        and any(item.tool == "generate_mesh" for item in tool_calls + round_tool_calls)
                    )
                    if signature in executed_signatures or duplicate_generation:
                        round_tool_calls.append(ToolCall(
                            call_id=call_id,
                            tool=tool_name,
                            arguments=arguments,
                            status="failed",
                            error="Duplicate tool call blocked; the original request already ran in this turn.",
                        ))
                        continue
                    executed_signatures.add(signature)
                    round_tool_calls.extend(
                        await self._execute_tool_calls(
                            [call], state.context, state, request_id=request.request_id
                        )
                    )
                tool_calls.extend(round_tool_calls)

                # Add tool results to conversation
                for tc in round_tool_calls:
                    if tc.status == "completed":
                        self.conversation_manager.add_tool_result(
                            request.conversation_id,
                            tc.call_id,
                            tc.tool,
                            tc.result_summary or tc.operation_id or "Tool request accepted",
                        )
                    else:
                        self.conversation_manager.add_tool_result(
                            request.conversation_id,
                            tc.call_id,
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

        except asyncio.CancelledError:
            turn_state = "cancelled"
            raise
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
            # Persist the final assistant message before another turn can enter this conversation.
            try:
                if final_message:
                    self.conversation_manager.add_assistant_message(
                        request.conversation_id,
                        final_message,
                    )
            finally:
                terminal_status = (
                    "cancelled" if turn_state == "cancelled"
                    else "failed" if turn_state == "error"
                    else "completed"
                )
                state.finish_turn(terminal_status)
                state.turn_lock.release()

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
        context: Optional[AgentContext] = None,
        nudge_final_answer: bool = False,
        original_message: str = "",
    ) -> Dict[str, Any]:
        """Call the hosted model with current conversation state."""
        messages = state.get_messages_for_model()
        if nudge_final_answer:
            messages = messages + [{
                "role": "user",
                "content": "Please answer the user's last message now with a clear final response. Do not output hidden reasoning or tool-call markup.",
            }]

        # Get model options for context window enforcement
        db = DatabaseManager()
        try:
            settings_data = db.get_agent_settings()
        finally:
            db.close()
        hosted_config = resolve_hosted_config(settings_data)
        model_options = await self.inference_client.get_model_options(hosted_config)
        effort = resolve_reasoning_effort(settings_data, context, model_options)

        # Enforce context window if available
        context_size = model_options.contextSize
        if context_size and context_size > 0:
            messages = self._fit_messages_to_context(messages, context_size)

        # Use original user message for tool filtering (not tool results)
        filter_message = original_message
        if not filter_message and messages:
            # Fallback: find first user message
            for m in messages:
                if m.get("role") == "user":
                    filter_message = m.get("content", "")
                    break
        tools = filter_relevant_tools(filter_message, state.context)
        system_prompt = build_system_prompt(
            state.context,
            state.get_recent_history(6),
            available_tools=tools,
        )

        return await self.inference_client.chat_completion(
            messages=[{"role": "system", "content": system_prompt}] + messages,
            tools=tools,
            tool_choice="auto",
            reasoning_effort=effort,
            hosted_config=hosted_config,
        )

    def _fit_messages_to_context(
        self,
        messages: List[Dict[str, Any]],
        context_size: int,
    ) -> List[Dict[str, Any]]:
        """Truncate messages to fit within context window (rough 4 chars/token estimate)."""
        # Reserve tokens for system prompt, response, and tools
        reserved = 2048  # system + response + tools buffer
        available = max(512, context_size - reserved)

        total = 0
        kept = []
        for msg in reversed(messages):
            msg_tokens = len(str(msg.get("content", ""))) // 4
            if msg.get("tool_calls"):
                for tc in msg["tool_calls"]:
                    msg_tokens += len(json.dumps(tc.get("function", {}).get("arguments", {}))) // 4
            if total + msg_tokens > available:
                break
            kept.append(msg)
            total += msg_tokens

        kept.reverse()
        return kept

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
                    "id": tc.get("id") or f"call_{uuid.uuid4().hex}",
                    "name": func.get("name", ""),
                    "arguments": args if isinstance(args, dict) else {},
                })
            return result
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
            return str(message.get("content") or "").strip()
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
        tool_def = get_tool_registry().get(tool_name)
        props = (tool_def.parameters.get("properties") or {}) if tool_def else {}
        for key, prop_schema in props.items():
            val = args.get(key)
            expected_type = prop_schema.get("type") if isinstance(prop_schema, dict) else None
            if isinstance(val, str) and expected_type in ("object", "array"):
                cleaned = val.strip()
                if cleaned.startswith("```"):
                    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE).strip()
                parsed: Any = cleaned
                for _ in range(2):
                    if not isinstance(parsed, str):
                        break
                    try:
                        parsed = json.loads(parsed)
                    except (TypeError, ValueError):
                        break
                if (expected_type == "object" and isinstance(parsed, dict)) or (
                    expected_type == "array" and isinstance(parsed, list)
                ):
                    args[key] = parsed
                else:
                    logger.warning(
                        "Failed to coerce %s.%s (len=%d, head=%r) to %s",
                        tool_name,
                        key,
                        len(val),
                        val[:120],
                        expected_type,
                    )

        if tool_name in ("save_workflow", "validate_workflow") and not isinstance(args.get("definition"), dict):
            if isinstance(args.get("nodes"), list):
                args["definition"] = {
                    "nodes": args.pop("nodes"),
                    "edges": args.pop("edges", []) if isinstance(args.get("edges"), list) else [],
                }

        if workspace_id and "workspace_id" in props:
            # Workspace ownership is server context, never model-invented text.
            args["workspace_id"] = workspace_id

        if tool_name in ("save_workflow", "validate_workflow", "run_workflow") and isinstance(args.get("definition"), dict):
            image_file_id = getattr(context, "active_image_file_id", None) if context else None
            if image_file_id:
                for node in args["definition"].get("nodes") or []:
                    if isinstance(node, dict) and (node.get("type") == "image_input" or node.get("node_type") == "image_input"):
                        bindings = node.setdefault("input_bindings", {})
                        if isinstance(bindings, dict) and not bindings.get("file_id"):
                            bindings["file_id"] = image_file_id

        return args

    async def _execute_tool_calls(
        self,
        tool_calls: List[Dict[str, Any]],
        context: Optional[AgentContext],
        state=None,
        approval_id: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> List[ToolCall]:
        """Execute multiple tool calls sequentially."""
        results = []

        for tc in tool_calls:
            tool_name = tc.get("name", "")
            arguments = tc.get("arguments", {})
            call_id = tc.get("id", "")

            logger.info("Executing Agent tool: %s", tool_name)

            call_id = str(call_id or f"call_{uuid.uuid4().hex}")
            tool_call = ToolCall(
                call_id=call_id,
                tool=tool_name,
                arguments=arguments,
                status="pending",
            )

            try:
                result = await self.tool_executor.execute(
                    tool_name, arguments, context,
                    approval_id=approval_id,
                    conversation_id=getattr(state, "conversation_id", None),
                    request_id=request_id,
                )

                tool_call.status = "completed"
                tool_call.operation_id = self._extract_operation_id(result)
                self._extract_result_links(tool_call, result)
                if not tool_call.workspace_id and context and context.workspace_id:
                    tool_call.workspace_id = context.workspace_id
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
        """Extract only the canonical workspace operation ID from a tool result."""
        if isinstance(result, dict):
            operation_id = result.get("operation_id")
            return operation_id if isinstance(operation_id, str) and operation_id.strip() else None
        return None

    def _extract_result_links(self, tool_call: ToolCall, result: Any) -> None:
        """Capture canonical job/workspace/asset/route identity for rich UI output."""
        if not isinstance(result, dict):
            return
        for field in ("job_id", "workspace_id", "asset_id", "route_path", "thumbnail_url", "workflow_id", "run_id"):
            value = result.get(field)
            if isinstance(value, str) and value.strip():
                setattr(tool_call, field, value.strip())
        if isinstance(result.get("plan_steps"), list):
            tool_call.plan_steps = result["plan_steps"]
        if isinstance(result.get("workflow_definition"), dict):
            tool_call.workflow_definition = result["workflow_definition"]
        if isinstance(result.get("workflow_run"), dict):
            tool_call.workflow_run = result["workflow_run"]
        if not tool_call.workspace_id:
            workspace_id = tool_call.arguments.get("workspace_id")
            if isinstance(workspace_id, str) and workspace_id.strip():
                tool_call.workspace_id = workspace_id.strip()
        route_path = tool_call.route_path
        if route_path and not route_path.startswith("/workspace/"):
            tool_call.route_path = None
        thumbnail_url = tool_call.thumbnail_url
        if thumbnail_url and not thumbnail_url.startswith("/api/v1/"):
            tool_call.thumbnail_url = None

    def _summarize_result(self, result: Any) -> Optional[str]:
        """Build a short, human-readable summary from a real tool result."""
        if not isinstance(result, dict):
            return str(result)[:200] if result is not None else None
        if isinstance(result.get("excerpts"), str) and result["excerpts"].strip():
            # Preserve retrieved documentation excerpts while fitting model context budgets.
            return result["excerpts"][:1800]
        if isinstance(result.get("nodes"), list):
            compact_nodes = [
                {
                    "node_type": n.get("node_type"),
                    "inputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("inputs") or []) if isinstance(p, dict)],
                    "outputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("outputs") or []) if isinstance(p, dict)],
                    "models": [
                        {"id": m.get("id"), "ready": m.get("ready")}
                        for m in (n.get("models") or [])
                        if isinstance(m, dict)
                    ],
                }
                for n in result["nodes"]
                if isinstance(n, dict)
            ]
            return json.dumps({"nodes": compact_nodes}, separators=(",", ":"))
        if isinstance(result.get("files"), list):
            compact_files = [
                {"file_id": f.get("file_id"), "filename": f.get("filename"), "file_type": f.get("file_type")}
                for f in result["files"]
                if isinstance(f, dict)
            ]
            return json.dumps({"files": compact_files}, separators=(",", ":"))[:3000]
        if isinstance(result.get("assets"), list):
            compact_assets = [
                {
                    "asset_id": a.get("asset_id") or a.get("id"),
                    "name": a.get("name"),
                    "type": a.get("type") or a.get("operation_type"),
                }
                for a in result["assets"]
                if isinstance(a, dict)
            ]
            return json.dumps({"workspace_id": result.get("workspace_id"), "assets": compact_assets}, separators=(",", ":"))[:3000]
        if isinstance(result.get("workflows"), list):
            compact_wfs = [
                {
                    "workflow_id": w.get("workflow_id"),
                    "name": w.get("name"),
                    "description": w.get("description"),
                    "current_revision": w.get("current_revision"),
                }
                for w in result["workflows"]
                if isinstance(w, dict)
            ]
            return json.dumps({"workflows": compact_wfs}, separators=(",", ":"))[:3000]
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
            return json.dumps(result, default=str)[:1800]
        return " · ".join(parts)[:400]
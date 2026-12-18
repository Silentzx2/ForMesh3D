"""Agent Orchestrator - coordinates the model/tool loop and response assembly."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from typing import Any, Dict, List, Optional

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
    ConversationError,
)

logger = logging.getLogger(__name__)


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

        # Add user message to history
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
                result.append({
                    "id": tc.get("id", ""),
                    "name": func.get("name", ""),
                    "arguments": json.loads(func.get("arguments", "{}")),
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
            return message.get("content", "") or ""
        except Exception:
            return ""

    async def _execute_tool_calls(
        self,
        tool_calls: List[Dict[str, Any]],
        context: Optional[AgentContext],
    ) -> List[ToolCall]:
        """Execute multiple tool calls sequentially."""
        results = []

        for tc in tool_calls:
            tool_name = tc.get("name", "")
            arguments = tc.get("arguments", {})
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
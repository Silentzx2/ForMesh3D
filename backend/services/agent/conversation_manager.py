"""Conversation state management for the Agent."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections import deque
from typing import Any, Deque, Dict, List, Optional

from .schemas import AgentContext, AgentChatRequest, AgentChatResponse, ToolCall
from .prompt_manager import build_system_prompt, filter_relevant_tools, get_tool_definitions

logger = logging.getLogger(__name__)


class ConversationManager:
    """Manages conversation state, history, and context for Agent chat sessions."""

    def __init__(self, max_history_tokens: int = 4096, max_tool_result_bytes: int = 16384):
        self.max_history_tokens = max_history_tokens
        self.max_tool_result_bytes = max_tool_result_bytes
        self._conversations: Dict[str, ConversationState] = {}

    def get_or_create(self, conversation_id: Optional[str]) -> ConversationState:
        """Get existing conversation or create a new one."""
        if conversation_id and conversation_id in self._conversations:
            return self._conversations[conversation_id]

        new_id = conversation_id or str(uuid.uuid4())[:12]
        state = ConversationState(
            conversation_id=new_id,
            max_history_tokens=self.max_history_tokens,
            max_tool_result_bytes=self.max_tool_result_bytes,
        )
        self._conversations[new_id] = state
        return state

    def delete(self, conversation_id: str) -> bool:
        """Delete a conversation."""
        if conversation_id in self._conversations:
            del self._conversations[conversation_id]
            return True
        return False

    def prepare_request(
        self,
        request: AgentChatRequest,
    ) -> tuple[str, List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Prepare the model request: system prompt, messages, and tool definitions.

        Returns:
            Tuple of (system_prompt, messages, tools)
        """
        state = self.get_or_create(request.conversation_id)

        # Update context from request
        if request.context:
            state.update_context(request.context, request.workspace_id)
        elif request.workspace_id:
            state.set_workspace(request.workspace_id)

        # Build messages
        messages = state.get_messages_for_model()

        # Filter relevant tools
        tools = filter_relevant_tools(request.message, state.context)

        # Build system prompt
        system_prompt = build_system_prompt(
            state.context,
            state.get_recent_history(6),
            available_tools=tools,
        )

        return system_prompt, messages, tools

    def add_user_message(self, conversation_id: str, content: str) -> None:
        """Add a user message to history."""
        state = self.get_or_create(conversation_id)
        state.add_message("user", content)

    def resume_user_message(self, conversation_id: str, content: str) -> None:
        """Reuse an existing user message (dropping later replies) or append it."""
        state = self.get_or_create(conversation_id)
        messages = list(state.messages)
        for index in range(len(messages) - 1, -1, -1):
            if messages[index].get("role") == "user" and messages[index].get("content") == content:
                state.messages = deque(messages[: index + 1], maxlen=state.messages.maxlen)
                state._token_estimate = sum(len(str(m.get("content", ""))) // 4 for m in state.messages)
                return
        state.add_message("user", content)

    def add_assistant_message(
        self,
        conversation_id: str,
        content: str,
        tool_calls: Optional[List[ToolCall]] = None,
    ) -> None:
        """Add an assistant message to history."""
        state = self.get_or_create(conversation_id)
        state.add_message("assistant", content, tool_calls)

    def add_assistant_tool_calls(
        self,
        conversation_id: str,
        tool_calls: List[Dict[str, Any]],
        content: Optional[str] = None,
    ) -> None:
        """Append the model's assistant tool-call message using the OpenAI protocol."""
        self.get_or_create(conversation_id).add_assistant_tool_calls(tool_calls, content)

    def add_tool_result(
        self,
        conversation_id: str,
        tool_call_id: str,
        tool_name: str,
        result: Any,
    ) -> None:
        """Append a result linked to the exact assistant tool call."""
        self.get_or_create(conversation_id).add_tool_result(tool_call_id, tool_name, result)

    def compact(self, conversation_id: str) -> int:
        """Compact conversation history by summarizing older messages.

        Returns:
            Number of tokens saved (approximate).
        """
        state = self.get_or_create(conversation_id)
        return state.compact()


class ConversationState:
    """Internal state for a single conversation."""

    def __init__(
        self,
        conversation_id: str,
        max_history_tokens: int,
        max_tool_result_bytes: int,
    ):
        self.conversation_id = conversation_id
        self.max_history_tokens = max_history_tokens
        self.max_tool_result_bytes = max_tool_result_bytes
        self.turn_lock = asyncio.Lock()
        self.turn_status = "idle"
        self.active_turn_id: Optional[str] = None

        self.workspace_id: Optional[str] = None
        self.context: Optional[AgentContext] = None

        # Message history: list of dicts with role, content, tool_calls, tool_results
        self.messages: Deque[Dict[str, Any]] = deque(maxlen=50)

        # Track approximate token count
        self._token_estimate = 0

    def begin_turn(self) -> str:
        """Enter the running state. Call only while holding turn_lock."""
        if self.turn_status == "running":
            raise RuntimeError("Conversation already has an active turn")
        turn_id = uuid.uuid4().hex
        self.turn_status = "running"
        self.active_turn_id = turn_id
        return turn_id

    def finish_turn(self, status: str) -> None:
        """Move a running turn to one terminal state."""
        if status not in {"completed", "failed", "cancelled"}:
            raise ValueError(f"Invalid terminal turn state: {status}")
        if self.turn_status != "running":
            return
        self.turn_status = status
        self.active_turn_id = None

    def set_workspace(self, workspace_id: str) -> None:
        """Switch workspace and clear references that belong to the previous one."""
        if self.workspace_id and self.workspace_id != workspace_id and self.context:
            self.context.active_asset_id = None
            self.context.active_image_file_id = None
            self.context.active_image_name = None
        self.workspace_id = workspace_id
        if self.context:
            self.context.workspace_id = workspace_id
        else:
            self.context = AgentContext(workspace_id=workspace_id)

    def update_context(self, context: AgentContext, workspace_id: Optional[str] = None) -> None:
        """Merge omitted context fields only within the same workspace."""
        previous = self.context
        next_workspace_id = context.workspace_id or workspace_id or self.workspace_id
        previous_workspace_id = self.workspace_id or (previous.workspace_id if previous else None)
        workspace_changed = bool(
            previous_workspace_id and next_workspace_id
            and previous_workspace_id != next_workspace_id
        )
        provided = getattr(context, "model_fields_set", set())

        if previous and not workspace_changed:
            if "active_image_file_id" not in provided:
                context.active_image_file_id = previous.active_image_file_id
                if "active_image_name" not in provided:
                    context.active_image_name = previous.active_image_name
            elif context.active_image_file_id is None and "active_image_name" not in provided:
                context.active_image_name = None
            if "active_asset_id" not in provided:
                context.active_asset_id = previous.active_asset_id
        elif workspace_changed:
            if "active_image_file_id" not in provided:
                context.active_image_file_id = None
            if "active_image_name" not in provided:
                context.active_image_name = None
            if "active_asset_id" not in provided:
                context.active_asset_id = None

        context.workspace_id = next_workspace_id
        self.context = context
        if next_workspace_id:
            self.workspace_id = next_workspace_id

    def add_message(
        self,
        role: str,
        content: str,
        tool_calls: Optional[List[ToolCall]] = None,
    ) -> None:
        """Add a message to history."""
        msg = {"role": role, "content": content}
        if tool_calls:
            msg["tool_calls"] = [
                {"tool": tc.tool, "arguments": tc.arguments, "status": tc.status}
                for tc in tool_calls
            ]
        self.messages.append(msg)
        self._estimate_tokens(content)

    def add_assistant_tool_calls(
        self,
        tool_calls: List[Dict[str, Any]],
        content: Optional[str] = None,
    ) -> None:
        """Store a complete assistant tool-call message before executing any call."""
        formatted = []
        existing_ids = {
            str(call.get("id"))
            for message in self.messages
            for call in message.get("tool_calls", [])
            if call.get("id")
        }
        for index, call in enumerate(tool_calls):
            call_id = str(call.get("id") or call.get("call_id") or f"call_{uuid.uuid4().hex}_{index}")
            if call_id in existing_ids:
                call_id = f"{call_id}_{uuid.uuid4().hex[:8]}"
            call["id"] = call_id
            existing_ids.add(call_id)
            name = str(call.get("name") or call.get("tool") or "").strip()
            arguments = call.get("arguments")
            if not name or not isinstance(arguments, dict):
                raise ValueError("Tool calls require a name and object arguments")
            formatted.append({
                "id": call_id,
                "type": "function",
                "function": {
                    "name": name,
                    "arguments": json.dumps(arguments, ensure_ascii=False, separators=(",", ":")),
                },
            })
        if not formatted:
            return
        self.messages.append({"role": "assistant", "content": content, "tool_calls": formatted})
        self._estimate_tokens(content or "")

    def add_tool_result(self, tool_call_id: str, tool_name: str, result: Any) -> None:
        """Store a tool result linked to its exact assistant tool call ID."""
        if not tool_call_id or not tool_name:
            raise ValueError("Tool result requires tool_call_id and tool name")
        result_str = str(result)
        if len(result_str.encode("utf-8")) > self.max_tool_result_bytes:
            result_str = result_str[: self.max_tool_result_bytes // 2] + "\n...[truncated]..."
        known_call = any(
            message.get("role") == "assistant"
            and any(call.get("id") == tool_call_id for call in message.get("tool_calls", []))
            for message in self.messages
        )
        if not known_call:
            raise ValueError(f"Tool result has no matching assistant call: {tool_call_id}")
        if any(
            message.get("role") == "tool" and message.get("tool_call_id") == tool_call_id
            for message in self.messages
        ):
            raise ValueError(f"Duplicate tool result for call: {tool_call_id}")
        self.messages.append({
            "role": "tool",
            "tool_call_id": tool_call_id,
            "name": tool_name,
            "content": result_str,
        })
        self._estimate_tokens(result_str)

    def get_messages_for_model(self) -> List[Dict[str, Any]]:
        """Return a protocol-valid transcript without orphaned tool calls/results."""
        messages = list(self.messages)
        result_ids = {
            str(msg.get("tool_call_id"))
            for msg in messages
            if msg.get("role") == "tool" and msg.get("tool_call_id")
        }
        valid_call_ids = set()
        for msg in messages:
            if msg.get("role") != "assistant" or not msg.get("tool_calls"):
                continue
            call_ids = [str(call.get("id") or "") for call in msg["tool_calls"]]
            if call_ids and all(call_id and call_id in result_ids for call_id in call_ids):
                valid_call_ids.update(call_ids)

        result: List[Dict[str, Any]] = []
        for msg in messages:
            role = msg.get("role")
            if role == "tool":
                call_id = str(msg.get("tool_call_id") or "")
                if call_id in valid_call_ids:
                    result.append({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "name": msg.get("name", "tool"),
                        "content": msg.get("content", ""),
                    })
                continue
            if role not in ("user", "assistant"):
                continue
            if msg.get("tool_calls"):
                call_ids = [str(call.get("id") or "") for call in msg["tool_calls"]]
                if not call_ids or not all(call_id in valid_call_ids for call_id in call_ids):
                    continue
                result.append({
                    "role": "assistant",
                    "content": msg.get("content"),
                    "tool_calls": msg["tool_calls"],
                })
            else:
                result.append({"role": role, "content": msg.get("content", "")})
        return result

    def get_recent_history(self, limit: int = 6) -> List[Dict[str, str]]:
        """Get recent history for context."""
        result = []
        for msg in list(self.messages)[-limit:]:
            if msg["role"] in ("user", "assistant"):
                content = str(msg.get("content") or "")
                if content:
                    result.append({"role": msg["role"], "content": content[:200]})
        return result

    def _estimate_tokens(self, text: str) -> int:
        """Rough token estimate: ~4 chars per token."""
        tokens = len(text) // 4
        self._token_estimate += tokens
        return tokens

    def compact(self) -> int:
        """Compact history by keeping only the most recent messages.

        Strategy: Keep last 10 user/assistant pairs, drop older tool results.
        """
        if len(self.messages) <= 20:
            return 0

        # Keep system-relevant messages: last 10 exchanges + any pending tool calls
        kept = []
        tool_results_to_keep = 5

        for msg in reversed(self.messages):
            if msg["role"] == "tool" and tool_results_to_keep > 0:
                kept.append(msg)
                tool_results_to_keep -= 1
            elif msg["role"] in ("user", "assistant"):
                kept.append(msg)
            if len([m for m in kept if m["role"] in ("user", "assistant")]) >= 20:
                break

        kept.reverse()
        old_count = len(self.messages)
        self.messages = deque(kept, maxlen=50)

        # Re-estimate tokens
        self._token_estimate = sum(len(str(m.get("content") or "")) // 4 for m in self.messages)

        return (old_count - len(self.messages)) * 50  # Rough estimate
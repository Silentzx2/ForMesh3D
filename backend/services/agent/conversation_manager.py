"""Conversation state management for the Agent."""

from __future__ import annotations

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
            state.update_context(request.context)
        if request.workspace_id:
            state.workspace_id = request.workspace_id

        # Build messages
        messages = state.get_messages_for_model()

        # Filter relevant tools
        tools = filter_relevant_tools(request.message, state.context)

        # Build system prompt
        system_prompt = build_system_prompt(state.context, state.get_recent_history(6))

        return system_prompt, messages, tools

    def add_user_message(self, conversation_id: str, content: str) -> None:
        """Add a user message to history."""
        state = self.get_or_create(conversation_id)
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

    def add_tool_result(
        self,
        conversation_id: str,
        tool_name: str,
        result: Any,
    ) -> None:
        """Add a tool result to history."""
        state = self.get_or_create(conversation_id)
        state.add_tool_result(tool_name, result)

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

        self.workspace_id: Optional[str] = None
        self.context: Optional[AgentContext] = None

        # Message history: list of dicts with role, content, tool_calls, tool_results
        self.messages: Deque[Dict[str, Any]] = deque(maxlen=50)

        # Track approximate token count
        self._token_estimate = 0

    def update_context(self, context: AgentContext) -> None:
        self.context = context
        workspace_id = getattr(context, "workspace_id", None)
        if workspace_id:
            self.workspace_id = workspace_id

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

    def add_tool_result(self, tool_name: str, result: Any) -> None:
        """Add a tool result as a tool message."""
        # Truncate large results
        result_str = str(result)
        if len(result_str.encode("utf-8")) > self.max_tool_result_bytes:
            result_str = result_str[: self.max_tool_result_bytes // 2] + "\n...[truncated]..."

        self.messages.append(
            {
                "role": "tool",
                "content": result_str,
                "name": tool_name,
            }
        )
        self._estimate_tokens(result_str)

    def get_messages_for_model(self) -> List[Dict[str, str]]:
        """Get messages formatted for the model (user/assistant only)."""
        result = []
        for msg in self.messages:
            if msg["role"] in ("user", "assistant"):
                result.append({"role": msg["role"], "content": msg["content"]})
            elif msg["role"] == "tool":
                # Tool results go as tool messages
                result.append(
                    {
                        "role": "tool",
                        "content": msg["content"],
                        "tool_call_id": msg.get("tool_call_id", "unknown"),
                    }
                )
        return result

    def get_recent_history(self, limit: int = 6) -> List[Dict[str, str]]:
        """Get recent history for context."""
        result = []
        for msg in list(self.messages)[-limit:]:
            if msg["role"] in ("user", "assistant"):
                result.append({"role": msg["role"], "content": msg["content"][:200]})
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
        self._token_estimate = sum(len(m.get("content", "")) // 4 for m in self.messages)

        return (old_count - len(self.messages)) * 50  # Rough estimate
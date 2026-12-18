"""Agent chat API router (POST /api/v1/agent/chat)."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.dependencies import get_scheduler, sanitize_error_message, verify_api_key
from services.agent import (
    AgentChatRequest,
    AgentChatResponse,
    AgentConfig,
    AgentOrchestrator,
    ConversationManager,
    InferenceClient,
    RuntimeManager,
    ToolExecutor,
    load_agent_config,
)
from services.agent.exceptions import (
    AgentError,
    RuntimeNotReadyError,
    RuntimeUnavailableError,
)
from services.agent.prompt_manager import build_system_prompt, filter_relevant_tools

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agent", tags=["Agent"])


def _get_agent_config() -> AgentConfig:
    """Load agent configuration (cached)."""
    # Config is loaded once per process and cached in module
    if not hasattr(_get_agent_config, "_cached_config"):
        _get_agent_config._cached_config = load_agent_config()
    return _get_agent_config._cached_config


async def _get_orchestrator(request: Request) -> AgentOrchestrator:
    """Get or create the agent orchestrator with all dependencies.

    Stored in app.state to ensure one orchestrator per FastAPI process.
    This is critical for multi-worker mode to avoid spawning multiple
    llama.cpp servers per worker.
    """
    # Check app.state first (single source of truth per process)
    if request.app.state.agent_orchestrator is not None:
        return request.app.state.agent_orchestrator

    config = _get_agent_config()

    if not config.enabled:
        raise HTTPException(
            status_code=503,
            detail="Agent feature is disabled in configuration",
        )

    # Get scheduler for GPU admission
    scheduler = await get_scheduler(request)

    # Initialize runtime manager
    runtime_manager = RuntimeManager(config=config)
    runtime_manager.set_scheduler(scheduler)

    # Initialize inference client
    inference_client = InferenceClient(
        runtime_manager=runtime_manager,
        model_config=config.model,
        request_timeout=config.runtime.request_timeout_seconds,
    )

    # Initialize conversation manager
    conversation_manager = ConversationManager(
        max_history_tokens=config.conversation.max_history_tokens,
        max_tool_result_bytes=config.conversation.max_tool_result_bytes,
    )

    # Initialize tool executor
    tool_executor = ToolExecutor(
        api_base_url="http://127.0.0.1:7842",
        api_key=None,  # Uses same auth as frontend via verify_api_key
        timeout=config.runtime.request_timeout_seconds,
    )

    # Initialize orchestrator
    orchestrator = AgentOrchestrator(
        runtime_manager=runtime_manager,
        inference_client=inference_client,
        conversation_manager=conversation_manager,
        tool_executor=tool_executor,
        max_tool_rounds=config.lifecycle.max_tool_rounds,
    )

    # Store in app.state for reuse across requests
    request.app.state.agent_orchestrator = orchestrator
    return orchestrator


class HealthResponse(BaseModel):
    status: str
    runtime_loaded: bool
    model_loaded: bool
    uptime_seconds: Optional[float] = None
    idle_seconds: Optional[float] = None
    active_requests: int = 0


class ThinkingToggleRequest(BaseModel):
    thinking: str = Field(..., pattern="^(off|on|auto)$")

class ThinkingToggleResponse(BaseModel):
    thinking: str
    message: str


@router.post(
    "/chat",
    response_model=AgentChatResponse,
    summary="Chat with the ForMesh3D Agent",
    dependencies=[Depends(verify_api_key)],
)
async def agent_chat(
    request: AgentChatRequest,
    http_request: Request,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Process a chat message through the Agent.

    This is the single public Agent endpoint. It handles:
    - Lazy runtime startup
    - Model/tool loop with structured function calling
    - Workspace context and authorization
    - Conversation state management
    - Automatic idle unload after 300 seconds
    """
    try:
        # Generate conversation ID if not provided
        if not request.conversation_id:
            request.conversation_id = str(uuid.uuid4())[:12]

        # Process through orchestrator
        response = await orchestrator.process_chat(request)
        return response

    except RuntimeNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RuntimeUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except AgentError as exc:
        raise HTTPException(status_code=500, detail=sanitize_error_message(str(exc))) from exc
    except Exception as exc:
        logger.exception("Agent chat error")
        raise HTTPException(status_code=500, detail=sanitize_error_message(str(exc))) from exc


@router.post(
    "/chat/stream",
    summary="Stream chat response from the ForMesh3D Agent",
    dependencies=[Depends(verify_api_key)],
)
async def agent_chat_stream(
    request: AgentChatRequest,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Stream tokens over Server-Sent Events (SSE) for low-latency Agent chat."""
    if not request.conversation_id:
        request.conversation_id = str(uuid.uuid4())[:12]

    conv_id = request.conversation_id
    state = orchestrator.conversation_manager.get_or_create(conv_id)
    if request.context:
        state.update_context(request.context)
    if request.workspace_id:
        state.workspace_id = request.workspace_id
    orchestrator.conversation_manager.add_user_message(conv_id, request.message)

    epoch = orchestrator.runtime_manager.mark_activity()
    active_count = orchestrator.runtime_manager.increment_active_requests()

    async def event_stream():
        full_text_parts: list[str] = []
        full_thinking_parts: list[str] = []
        try:
            system_prompt = build_system_prompt(state.context, state.get_recent_history(6))
            messages = state.get_messages_for_model()
            tools = filter_relevant_tools(
                messages[-1].get("content", "") if messages else "",
                state.context,
            )
            async for chunk in orchestrator.inference_client.chat_completion_stream(
                messages=[{"role": "system", "content": system_prompt}] + messages,
                tools=tools,
                tool_choice="auto",
                temperature=0.7,
                top_p=0.95,
                max_tokens=1024,
            ):
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                reasoning = delta.get("reasoning_content") or delta.get("reasoning")
                if reasoning:
                    full_thinking_parts.append(reasoning)
                    yield f"data: {json.dumps({'type': 'thinking', 'delta': reasoning})}\n\n"
                content = delta.get("content")
                if content:
                    full_text_parts.append(content)
                    yield f"data: {json.dumps({'type': 'token', 'delta': content})}\n\n"

            final_text = "".join(full_text_parts).strip()
            final_thinking = "".join(full_thinking_parts).strip()
            orchestrator.conversation_manager.add_assistant_message(conv_id, final_text, [])
            yield f"data: {json.dumps({'type': 'done', 'conversation_id': conv_id, 'message': final_text, 'thinking': final_thinking, 'state': 'completed', 'tool_calls': []})}\n\n"
        except Exception as exc:
            logger.exception("Agent stream chat error")
            yield f"data: {json.dumps({'type': 'error', 'conversation_id': conv_id, 'detail': sanitize_error_message(str(exc))})}\n\n"
        finally:
            orchestrator.runtime_manager.decrement_active_requests()
            if active_count <= 1:
                orchestrator.runtime_manager.schedule_idle_unload(epoch)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Get Agent runtime health status",
    dependencies=[Depends(verify_api_key)],
)
async def agent_health(
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Get the current Agent runtime health and status."""
    health = await orchestrator.runtime_manager.get_health()
    return HealthResponse(**health)


@router.post(
    "/conversations/{conversation_id}/compact",
    summary="Compact conversation history",
    dependencies=[Depends(verify_api_key)],
)
async def compact_conversation(
    conversation_id: str,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Compact a conversation by summarizing older messages."""
    tokens_saved = orchestrator.conversation_manager.compact(conversation_id)
    return {"conversation_id": conversation_id, "tokens_saved": tokens_saved}


@router.delete(
    "/conversations/{conversation_id}",
    summary="Delete a conversation",
    dependencies=[Depends(verify_api_key)],
)
async def delete_conversation(
    conversation_id: str,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Delete a conversation and its history."""
    deleted = orchestrator.conversation_manager.delete(conversation_id)
    return {"conversation_id": conversation_id, "deleted": deleted}


@router.post(
    "/thinking",
    response_model=ThinkingToggleResponse,
    summary="Toggle thinking mode (off/on/auto)",
    dependencies=[Depends(verify_api_key)],
)
async def toggle_thinking(
    request: ThinkingToggleRequest,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Toggle the model's thinking mode.

    - "off": Disable thinking (default, faster responses)
    - "on": Enable thinking (step-by-step reasoning)
    - "auto": Let model decide based on prompt

    Note: Requires runtime restart to take effect if llama.cpp server is already running.
    """
    # Update the model config
    orchestrator.inference_client.model_config.thinking = request.thinking

    # If runtime is running, we need to restart it for the flag to take effect
    # (llama.cpp reads --reasoning at startup)
    if orchestrator.runtime_manager.state.value in ("ready", "busy"):
        logger.info("Thinking mode changed to %s; restarting runtime", request.thinking)
        await orchestrator.runtime_manager.stop()
        # Next request will lazily restart with new config

    return ThinkingToggleResponse(
        thinking=request.thinking,
        message=f"Thinking mode set to '{request.thinking}'. Runtime will restart on next request."
    )


@router.get(
    "/thinking",
    response_model=ThinkingToggleResponse,
    summary="Get current thinking mode",
    dependencies=[Depends(verify_api_key)],
)
async def get_thinking(
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Get the current thinking mode setting."""
    thinking = orchestrator.inference_client.model_config.thinking
    return ThinkingToggleResponse(
        thinking=thinking,
        message=f"Current thinking mode: {thinking}"
    )
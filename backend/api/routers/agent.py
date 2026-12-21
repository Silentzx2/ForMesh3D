"""Agent chat API router (POST /api/v1/agent/chat)."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.dependencies import get_scheduler, sanitize_error_message, verify_api_key
from core.config import get_settings
from core.scheduler.database_manager import DatabaseManager
from services.agent import (
    AgentChatRequest,
    AgentChatResponse,
    AgentConfig,
    AgentOrchestrator,
    ConversationManager,
    InferenceClient,
    RuntimeManager,
    ToolCall,
    ToolExecutor,
    load_agent_config,
)
from services.agent.exceptions import (
    AgentError,
    RuntimeNotReadyError,
    RuntimeUnavailableError,
)
from services.agent.schemas import AgentSettingsPayload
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

    # Initialize tool executor with the server-side credential so internal
    # backend calls satisfy the same auth gate as external clients.
    tool_executor = ToolExecutor(
        api_base_url="http://127.0.0.1:7842",
        api_key=get_settings().security.api_key,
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


class AgentConversationUpsert(BaseModel):
    title: str = Field("New chat", max_length=255)
    workspace_id: Optional[str] = Field(None, max_length=128)
    messages: List[Dict[str, Any]] = Field(default_factory=list, max_length=500)


def _ensure_valid_conversation_id(conversation_id: str) -> str:
    clean = str(conversation_id or "").strip()
    if not clean or len(clean) > 128 or not clean.isascii() or not all(
        c.isalnum() or c in "-_" for c in clean
    ):
        raise HTTPException(status_code=400, detail="Invalid conversation identifier")
    return clean


def _hydrate_conversation_state(state, db: DatabaseManager) -> None:
    if state.messages:
        return
    saved = db.get_agent_conversation(state.conversation_id)
    if not saved:
        return
    if not state.workspace_id and saved.get("workspace_id"):
        state.workspace_id = saved["workspace_id"]
    for msg in saved.get("messages") or []:
        role = msg.get("from")
        content = str(msg.get("text") or "").strip()
        if role in ("user", "assistant") and content:
            state.add_message(role, content)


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
    _hydrate_conversation_state(state, DatabaseManager())
    if request.context:
        state.update_context(request.context)
    if request.workspace_id:
        state.workspace_id = request.workspace_id
        if state.context:
            state.context.workspace_id = request.workspace_id
        else:
            from services.agent import AgentContext
            state.context = AgentContext(workspace_id=request.workspace_id)
    if request.resend:
        orchestrator.conversation_manager.resume_user_message(conv_id, request.message)
    else:
        orchestrator.conversation_manager.add_user_message(conv_id, request.message)

    orchestrator.runtime_manager.mark_activity()
    orchestrator.runtime_manager.increment_active_requests()

    def sse(payload: Dict[str, Any]) -> str:
        return f"data: {json.dumps(payload)}\n\n"

    async def event_stream():
        full_text_parts: list[str] = []
        full_thinking_parts: list[str] = []
        all_tool_calls: list[ToolCall] = []
        turn_state = "completed"
        max_rounds = max(1, int(orchestrator.max_tool_rounds))
        executed_signatures: set[str] = set()
        try:
            # Small local models frequently skip emitting tool_calls for doc/info questions.
            # Pre-run search_project_docs deterministically when the prompt matches docs keywords
            # so the model always answers from real indexed facts and shows the tool trace.
            initial_tools = filter_relevant_tools(request.message, state.context)
            preflight_docs_ran = any(
                t.get("function", {}).get("name") == "search_project_docs" for t in initial_tools
            )
            if preflight_docs_ran:
                doc_args = {"query": request.message}
                doc_sig = json.dumps({"tool": "search_project_docs", "arguments": doc_args}, sort_keys=True)
                executed_signatures.add(doc_sig)
                doc_call_id = "preflight_docs"
                yield sse({
                    "type": "tool_call",
                    "id": doc_call_id,
                    "tool": "search_project_docs",
                    "arguments": doc_args,
                    "status": "pending",
                })
                executed_docs = await orchestrator._execute_tool_calls(
                    [{"id": doc_call_id, "name": "search_project_docs", "arguments": doc_args}],
                    state.context,
                    state,
                )
                for result in executed_docs:
                    all_tool_calls.append(result)
                    result_text = (
                        result.result_summary
                        if result.status == "completed"
                        else f"ERROR: {result.error}"
                    ) or "completed"
                    orchestrator.conversation_manager.add_tool_result(
                        conv_id, result.tool, result_text
                    )
                    yield sse({
                        "type": "tool_result",
                        "id": doc_call_id,
                        "tool": result.tool,
                        "status": result.status,
                        "operation_id": result.operation_id,
                        "result_summary": result.result_summary,
                        "error": result.error,
                    })

            # Small local models can stall with "confirm?" text instead of calling generate_mesh
            # when the user explicitly attaches a reference image and asks to generate a mesh.
            msg_lower = request.message.lower()
            is_howto_question = any(kw in msg_lower for kw in ("how to", "how do", "kaise", "guide", "tutorial", "explain"))
            wants_generate_mesh = (
                bool(state.context and state.context.active_image_file_id)
                and not is_howto_question
                and any(kw in msg_lower for kw in (
                    "generate", "mesh gen", "create mesh", "make mesh", "3d mesh", "3d model",
                    "convert", "bana do", "banado", "banao", "bana de", "banade", "model bana", "gen kar",
                ))
            )
            if wants_generate_mesh:
                gen_args = orchestrator.normalize_tool_call("generate_mesh", {}, state)
                gen_call_id = "preflight_generate_mesh"
                yield sse({
                    "type": "tool_call",
                    "id": gen_call_id,
                    "tool": "generate_mesh",
                    "arguments": gen_args,
                    "status": "pending",
                })
                executed_gen = await orchestrator._execute_tool_calls(
                    [{"id": gen_call_id, "name": "generate_mesh", "arguments": gen_args}],
                    state.context,
                    state,
                )
                for result in executed_gen:
                    all_tool_calls.append(result)
                    result_text = (
                        result.result_summary
                        if result.status == "completed"
                        else f"ERROR: {result.error}"
                    ) or result.operation_id or "queued"
                    orchestrator.conversation_manager.add_tool_result(
                        conv_id, result.tool, result_text
                    )
                    yield sse({
                        "type": "tool_result",
                        "id": gen_call_id,
                        "tool": result.tool,
                        "status": result.status,
                        "operation_id": result.operation_id,
                        "result_summary": result.result_summary,
                        "error": result.error,
                    })
                initial_tools = [t for t in initial_tools if t.get("function", {}).get("name") != "generate_mesh"]

            for round_num in range(max_rounds):
                if round_num > 0:
                    yield sse({
                        "type": "activity",
                        "label": "Reviewing tool results…",
                    })
                system_prompt = build_system_prompt(state.context, state.get_recent_history(6))
                messages = state.get_messages_for_model()
                tools = (
                    [t for t in initial_tools if t.get("function", {}).get("name") != "search_project_docs"]
                    if preflight_docs_ran
                    else initial_tools
                )

                streamed_content: list[str] = []
                streamed_live = False
                structured_calls: Dict[int, Dict[str, Any]] = {}
                req_temp = (
                    state.context.temperature
                    if state.context and state.context.temperature is not None
                    else 0.7
                )
                req_max_tokens = (
                    state.context.max_tokens
                    if state.context and state.context.max_tokens is not None
                    else 512
                )
                stream = orchestrator.inference_client.chat_completion_stream(
                    messages=[{"role": "system", "content": system_prompt}] + messages,
                    tools=tools,
                    tool_choice="auto",
                    temperature=req_temp,
                    top_p=0.95,
                    max_tokens=req_max_tokens,
                )
                try:
                    async for chunk in stream:
                        choices = chunk.get("choices") or []
                        if not choices:
                            continue
                        delta = choices[0].get("delta") or {}
                        reasoning = delta.get("reasoning_content") or delta.get("reasoning")
                        if reasoning:
                            full_thinking_parts.append(reasoning)
                            yield sse({"type": "thinking", "delta": reasoning})
                        content = delta.get("content")
                        if content:
                            streamed_content.append(content)
                            if not structured_calls:
                                streamed_live = True
                                yield sse({"type": "token", "delta": content})
                        for tc in delta.get("tool_calls") or []:
                            idx = int(tc.get("index", 0))
                            entry = structured_calls.setdefault(
                                idx, {"id": tc.get("id") or f"call_{idx}", "name": "", "arguments": ""}
                            )
                            func = tc.get("function") or {}
                            if tc.get("id"):
                                entry["id"] = tc["id"]
                            if func.get("name"):
                                entry["name"] += func["name"]
                            if func.get("arguments"):
                                entry["arguments"] += func["arguments"]
                finally:
                    await stream.aclose()

                raw_content = "".join(streamed_content)
                clean_text = raw_content.strip()
                tool_calls = []
                for idx in sorted(structured_calls):
                    entry = structured_calls[idx]
                    try:
                        args = json.loads(entry["arguments"] or "{}")
                    except (TypeError, ValueError):
                        args = {}
                    tool_calls.append({
                        "id": entry["id"],
                        "name": entry["name"],
                        "arguments": args if isinstance(args, dict) else {},
                    })
                if not tool_calls:
                    if clean_text:
                        full_text_parts.append(clean_text)
                        if not streamed_live:
                            yield sse({"type": "token", "delta": clean_text})
                    break

                stop_loop = False
                for idx, tc in enumerate(tool_calls):
                    tool_name = tc.get("name", "")
                    args = orchestrator.normalize_tool_call(tool_name, tc.get("arguments", {}), state)
                    tc = {**tc, "arguments": args}
                    if tool_name == "generate_mesh" and any(
                        prev.tool == "generate_mesh" and prev.status == "completed"
                        for prev in all_tool_calls
                    ):
                        stop_loop = True
                        break
                    signature = json.dumps(
                        {"tool": tool_name, "arguments": args}, sort_keys=True, default=str
                    )
                    if signature in executed_signatures:
                        stop_loop = True
                        break
                    executed_signatures.add(signature)
                    call_id = tc.get("id") or f"r{round_num}_{idx}"
                    yield sse({
                        "type": "tool_call",
                        "id": call_id,
                        "tool": tool_name,
                        "arguments": args,
                        "status": "pending",
                    })
                    executed = await orchestrator._execute_tool_calls([tc], state.context, state)
                    for result in executed:
                        all_tool_calls.append(result)
                        result_text = (
                            result.result_summary
                            if result.status == "completed"
                            else f"ERROR: {result.error}"
                        ) or result.operation_id or "completed"
                        orchestrator.conversation_manager.add_tool_result(
                            conv_id, result.tool, result_text
                        )
                        yield sse({
                            "type": "tool_result",
                            "id": call_id,
                            "tool": result.tool,
                            "status": result.status,
                            "operation_id": result.operation_id,
                            "result_summary": result.result_summary,
                            "error": result.error,
                        })
                        if (
                            result.tool == "generate_mesh"
                            and result.status == "completed"
                            and idx == len(tool_calls) - 1
                        ):
                            stop_loop = True
                if stop_loop:
                    break

            if not full_text_parts:
                if all_tool_calls and all(tc.status == "completed" for tc in all_tool_calls):
                    summary_text = "Done. " + "; ".join(
                        f"{tc.tool}" + (f": {tc.result_summary}" if tc.result_summary else "")
                        for tc in all_tool_calls
                    )
                elif all_tool_calls:
                    failures = [tc.error or "failed" for tc in all_tool_calls if tc.status != "completed"]
                    summary_text = "I couldn't complete that action: " + "; ".join(failures or ["no result"]) + "."
                else:
                    summary_text = "I couldn't complete that request."
                full_text_parts.append(summary_text)
                yield sse({"type": "token", "delta": summary_text})

            final_text = "".join(full_text_parts).strip()
            final_thinking = "".join(full_thinking_parts).strip()
            orchestrator.conversation_manager.add_assistant_message(conv_id, final_text, all_tool_calls)
            yield sse({
                "type": "done",
                "conversation_id": conv_id,
                "message": final_text,
                "thinking": final_thinking,
                "state": turn_state,
                "tool_calls": [tc.model_dump() for tc in all_tool_calls],
            })
        except Exception as exc:
            logger.exception("Agent stream chat error")
            yield sse({
                "type": "error",
                "conversation_id": conv_id,
                "detail": sanitize_error_message(str(exc)),
            })
        finally:
            orchestrator.runtime_manager.decrement_active_requests()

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


@router.get(
    "/conversations",
    summary="List persisted Agent conversations",
    dependencies=[Depends(verify_api_key)],
)
async def list_agent_conversations():
    """List saved Agent chat threads from SQLite."""
    return {"conversations": DatabaseManager().list_agent_conversations()}


@router.get(
    "/conversations/{conversation_id}",
    summary="Get a persisted Agent conversation",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_conversation(conversation_id: str):
    conv_id = _ensure_valid_conversation_id(conversation_id)
    saved = DatabaseManager().get_agent_conversation(conv_id)
    if not saved:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return saved


@router.put(
    "/conversations/{conversation_id}",
    summary="Create or update a persisted Agent conversation",
    dependencies=[Depends(verify_api_key)],
)
async def upsert_agent_conversation(conversation_id: str, payload: AgentConversationUpsert):
    conv_id = _ensure_valid_conversation_id(conversation_id)
    return DatabaseManager().upsert_agent_conversation(
        conv_id,
        payload.title,
        payload.messages,
        payload.workspace_id,
    )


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
    conv_id = _ensure_valid_conversation_id(conversation_id)
    state = orchestrator.conversation_manager.get_or_create(conv_id)
    _hydrate_conversation_state(state, DatabaseManager())
    tokens_saved = orchestrator.conversation_manager.compact(conv_id)
    return {"conversation_id": conv_id, "tokens_saved": tokens_saved}


@router.delete(
    "/conversations/{conversation_id}",
    summary="Delete a conversation",
    dependencies=[Depends(verify_api_key)],
)
async def delete_conversation(
    conversation_id: str,
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Delete a conversation and its persisted history."""
    conv_id = _ensure_valid_conversation_id(conversation_id)
    deleted_memory = orchestrator.conversation_manager.delete(conv_id)
    deleted_db = DatabaseManager().delete_agent_conversation(conv_id)
    return {"conversation_id": conv_id, "deleted": bool(deleted_memory or deleted_db)}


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


@router.get(
    "/settings",
    response_model=AgentSettingsPayload,
    summary="Get persisted Agent persona & sampling settings",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_settings():
    data = DatabaseManager().get_agent_settings()
    return AgentSettingsPayload(**data) if data else AgentSettingsPayload()


@router.put(
    "/settings",
    response_model=AgentSettingsPayload,
    summary="Save Agent persona & sampling settings",
    dependencies=[Depends(verify_api_key)],
)
async def save_agent_settings_route(payload: AgentSettingsPayload):
    saved = DatabaseManager().upsert_agent_settings(payload.model_dump())
    return AgentSettingsPayload(**saved)
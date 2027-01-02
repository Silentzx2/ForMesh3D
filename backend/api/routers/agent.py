"""Agent chat API router (POST /api/v1/agent/chat)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
import hashlib
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.dependencies import sanitize_error_message, verify_api_key
from core.config import get_settings
from core.scheduler.database_manager import DatabaseManager
from services.agent import (
    AgentChatRequest,
    AgentChatResponse,
    AgentConfig,
    AgentContext,
    AgnoAgentRuntime,
    ConversationManager,
    ModelMetadataClient,
    ToolCall,
    ToolExecutor,
    load_agent_config,
)
from services.agent.exceptions import AgentError, RuntimeUnavailableError
from services.agent.hosted_config import (
    get_agent_api_key,
    get_default_base_url,
    get_default_model,
    resolve_hosted_config,
    sync_agent_api_key_to_env,
)
from services.agent.model_metadata import build_model_options, redact_secret
from services.agent.schemas import (
    AgentModelOptions,
    AgentModelsListRequest,
    AgentModelsListResponse,
    AgentSettingsPayload,
    AgentSettingsUpdatePayload,
    resolve_reasoning_effort,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agent", tags=["Agent"])


def _get_agent_config() -> AgentConfig:
    """Load agent configuration (cached)."""
    if not hasattr(_get_agent_config, "_cached_config"):
        _get_agent_config._cached_config = load_agent_config()
    return _get_agent_config._cached_config


async def _get_orchestrator(request: Request) -> AgnoAgentRuntime:
    """Get or create the per-process Agno Agent runtime."""
    if request.app.state.agent_orchestrator is not None:
        return request.app.state.agent_orchestrator

    config = _get_agent_config()
    if not config.enabled:
        raise HTTPException(status_code=503, detail="Agent feature is disabled in configuration")

    metadata_client = ModelMetadataClient(request_timeout=config.request_timeout_seconds)
    conversation_manager = ConversationManager(
        max_history_tokens=config.conversation.max_history_tokens,
        max_tool_result_bytes=config.conversation.max_tool_result_bytes,
    )
    internal_base_url = (
        os.getenv("BACKEND_URL")
        or os.getenv("P3D_API_URL")
        or "http://127.0.0.1:7842"
    ).strip().rstrip("/")
    tool_executor = ToolExecutor(
        api_base_url=internal_base_url,
        api_key=get_settings().security.api_key,
        timeout=config.request_timeout_seconds,
    )
    runtime = AgnoAgentRuntime(
        metadata_client=metadata_client,
        conversation_manager=conversation_manager,
        tool_executor=tool_executor,
        max_tool_rounds=config.lifecycle.max_tool_rounds,
        max_wall_clock_seconds=config.lifecycle.max_wall_clock_seconds,
    )
    request.app.state.agent_orchestrator = runtime
    return runtime


class HealthResponse(BaseModel):
    status: str
    runtime_loaded: bool
    model_loaded: bool
    uptime_seconds: Optional[float] = None
    idle_seconds: Optional[float] = None
    active_requests: int = 0


class AgentConversationUpsert(BaseModel):
    title: str = Field("New chat", max_length=255)
    workspace_id: Optional[str] = Field(None, max_length=128)
    expected_version: Optional[int] = Field(None, ge=0)
    messages: List[Dict[str, Any]] = Field(default_factory=list, max_length=500)


def _load_agent_settings() -> Dict[str, Any]:
    db = DatabaseManager()
    try:
        return db.get_agent_settings()
    finally:
        db.close()


def _serialize_agent_settings(data: Optional[Dict[str, Any]]) -> AgentSettingsPayload:
    normalized = dict(data or {})
    for legacy_key in ("temperature", "maxTokens", "provider"):
        normalized.pop(legacy_key, None)
    raw_effort = str(normalized.get("reasoningEffort") or "").strip().lower()
    normalized["reasoningEffort"] = (
        raw_effort if re.match(r"^[a-z0-9_-]{1,24}$", raw_effort) else "auto"
    )
    normalized["apiBaseUrl"] = normalized.get("apiBaseUrl") or get_default_base_url()
    normalized["apiModel"] = normalized.get("apiModel") or get_default_model() or None
    normalized["apiKeyConfigured"] = bool(get_agent_api_key())
    return AgentSettingsPayload(**normalized)


@router.get(
    "/model-options",
    response_model=AgentModelOptions,
    summary="Get dynamic hosted-model options for the Agent",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_model_options(
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Return context/capability metadata and reasoning controls from the hosted model."""
    settings_data = _load_agent_settings()
    hosted_config = resolve_hosted_config(settings_data)
    return await orchestrator.metadata_client.get_model_options(hosted_config)


@router.post(
    "/models",
    response_model=AgentModelsListResponse,
    summary="List available hosted models from the provider /models endpoint",
    dependencies=[Depends(verify_api_key)],
)
async def list_agent_models(
    payload: Optional[AgentModelsListRequest] = None,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Discover available model IDs using saved or previewed endpoint/API key."""
    settings_data = _load_agent_settings()
    hosted_config = resolve_hosted_config(settings_data)
    saved_base = str(hosted_config.get("apiBaseUrl") or "").strip().rstrip("/")
    if payload is not None:
        if payload.apiBaseUrl:
            req_base = payload.apiBaseUrl.strip().rstrip("/")
            if req_base != saved_base and not payload.apiKey:
                # Never send a saved key to a different, unsaved endpoint URL.
                hosted_config["apiKey"] = ""
            hosted_config["apiBaseUrl"] = payload.apiBaseUrl
        if payload.apiKey:
            hosted_config["apiKey"] = payload.apiKey
    return await orchestrator.metadata_client.list_models(hosted_config)


def _ensure_valid_conversation_id(conversation_id: str) -> str:
    clean = str(conversation_id or "").strip()
    if not clean or len(clean) > 128 or not clean.isascii() or not all(
        c.isalnum() or c in "-_" for c in clean
    ):
        raise HTTPException(status_code=400, detail="Invalid conversation identifier")
    return clean


def _hydrate_conversation_state(
    state,
    db: DatabaseManager,
    pending_user_message_id: Optional[str] = None,
) -> None:
    """Reload the latest SQLite transcript before every turn, including across workers."""
    state.messages.clear()
    state._token_estimate = 0
    state.workspace_id = None
    state.context = None
    saved = db.get_agent_conversation(state.conversation_id)
    if not saved:
        return
    workspace_id = state.workspace_id or saved.get("workspace_id")
    context_data: Dict[str, Any] = {"workspace_id": workspace_id}
    saved_messages = list(saved.get("messages") or [])
    if (
        pending_user_message_id
        and saved_messages
        and isinstance(saved_messages[-1], dict)
        and saved_messages[-1].get("id") == pending_user_message_id
    ):
        saved_messages.pop()
    for index, msg in enumerate(saved_messages):
        if not isinstance(msg, dict):
            continue
        role = msg.get("from")
        content = str(msg.get("text") or "").strip()
        attachments = msg.get("attachments")
        if not isinstance(attachments, list):
            legacy_attachment = msg.get("attachment")
            attachments = [legacy_attachment] if isinstance(legacy_attachment, dict) else []
        if role == "user":
            for attachment in attachments:
                if not isinstance(attachment, dict):
                    continue
                attachment_workspace = attachment.get("workspaceId")
                if attachment_workspace and workspace_id and attachment_workspace != workspace_id:
                    continue
                if attachment_workspace and not workspace_id:
                    workspace_id = attachment_workspace
                    context_data["workspace_id"] = attachment_workspace
                if attachment.get("kind") == "image" and attachment.get("fileId"):
                    context_data["active_image_file_id"] = attachment["fileId"]
                    context_data["active_image_name"] = attachment.get("name")
                elif attachment.get("kind") == "mesh" and attachment.get("assetId"):
                    context_data["active_asset_id"] = attachment["assetId"]

        if role == "assistant":
            stored_calls = msg.get("toolCalls")
            replayable = []
            if isinstance(stored_calls, list):
                for call_index, item in enumerate(stored_calls):
                    if not isinstance(item, dict) or item.get("status") not in ("completed", "failed", "cancelled"):
                        continue
                    tool_name = str(item.get("tool") or "").strip()
                    arguments = item.get("arguments")
                    if not tool_name or not isinstance(arguments, dict):
                        continue
                    call_id = str(item.get("call_id") or f"stored_{msg.get('id', index)}_{call_index}")
                    replayable.append({
                        "id": call_id,
                        "name": tool_name,
                        "arguments": arguments,
                        "status": item["status"],
                        "operation_id": item.get("operation_id"),
                        "job_id": item.get("job_id"),
                        "workspace_id": item.get("workspace_id"),
                        "asset_id": item.get("asset_id"),
                        "route_path": item.get("route_path"),
                        "thumbnail_url": item.get("thumbnail_url"),
                        "result_summary": item.get("result_summary"),
                        "error": item.get("error"),
                    })
            if replayable:
                state.add_assistant_tool_calls(replayable)
                for item in replayable:
                    result_payload = {
                        "status": item["status"],
                        "operation_id": item.get("operation_id"),
                        "job_id": item.get("job_id"),
                        "workspace_id": item.get("workspace_id"),
                        "asset_id": item.get("asset_id"),
                        "route_path": item.get("route_path"),
                        "thumbnail_url": item.get("thumbnail_url"),
                        "result_summary": item.get("result_summary"),
                        "error": item.get("error"),
                    }
                    state.add_tool_result(
                        item["id"],
                        item["name"],
                        json.dumps(result_payload, ensure_ascii=False),
                    )
        if role in ("user", "assistant") and content:
            state.add_message(role, content)

    if workspace_id or context_data.get("active_image_file_id") or context_data.get("active_asset_id"):
        state.workspace_id = workspace_id
        state.context = AgentContext(**context_data)



@router.post(
    "/chat",
    response_model=AgentChatResponse,
    summary="Chat with the ForMesh3D Agent",
    dependencies=[Depends(verify_api_key)],
)
async def agent_chat(
    request: AgentChatRequest,
    http_request: Request,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Process a chat message through the Agno Agent runtime."""
    try:
        if not request.conversation_id:
            request.conversation_id = str(uuid.uuid4())[:12]
        if not request.request_id:
            request.request_id = uuid.uuid4().hex

        state = orchestrator.conversation_manager.get_or_create(request.conversation_id)
        lease_owner = uuid.uuid4().hex
        db = DatabaseManager()
        lease_acquired = False
        try:
            lease_acquired = db.acquire_agent_conversation_lease(
                request.conversation_id, lease_owner, ttl_seconds=1800
            )
            if not lease_acquired:
                raise HTTPException(status_code=409, detail="This conversation already has an active turn")
            _hydrate_conversation_state(state, db, request.request_id)
            return await orchestrator.process_chat(request)
        finally:
            if lease_acquired:
                db.release_agent_conversation_lease(request.conversation_id, lease_owner)
            db.close()

    except HTTPException:
        raise
    except RuntimeUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except AgentError as exc:
        raise HTTPException(
            status_code=500,
            detail=redact_secret(sanitize_error_message(str(exc)), get_agent_api_key()),
        ) from exc
    except Exception as exc:
        logger.exception("Agent chat error")
        raise HTTPException(
            status_code=500,
            detail=redact_secret(sanitize_error_message(str(exc)), get_agent_api_key()),
        ) from exc


@router.post(
    "/chat/stream",
    summary="Stream chat response from the ForMesh3D Agent",
    dependencies=[Depends(verify_api_key)],
)
async def agent_chat_stream(
    request: AgentChatRequest,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Stream Agno Agent events over Server-Sent Events (SSE)."""
    if not request.conversation_id:
        request.conversation_id = str(uuid.uuid4())[:12]
    if not request.request_id:
        request.request_id = uuid.uuid4().hex

    conv_id = request.conversation_id
    state = orchestrator.conversation_manager.get_or_create(conv_id)
    lease_db = DatabaseManager()
    await state.turn_lock.acquire()
    lease_owner = uuid.uuid4().hex
    try:
        lease_acquired = lease_db.acquire_agent_conversation_lease(
            conv_id, lease_owner, ttl_seconds=1800
        )
    except Exception:
        lease_db.close()
        state.turn_lock.release()
        raise
    if not lease_acquired:
        lease_db.close()
        state.turn_lock.release()
        raise HTTPException(status_code=409, detail="This conversation already has an active turn")
    try:
        state.begin_turn()
        _hydrate_conversation_state(state, lease_db, request.request_id)
        settings_data = lease_db.get_agent_settings()
        if request.context:
            state.update_context(request.context, request.workspace_id)
        elif request.workspace_id:
            state.set_workspace(request.workspace_id)
        hosted_config = resolve_hosted_config(settings_data)
        if orchestrator._model_factory is None and not hosted_config.get("configured"):
            raise HTTPException(
                status_code=503,
                detail="Agent hosted API is not configured. Open Agent settings and set AGENT_API_KEY in server .env.",
            )
        model_options = (
            await orchestrator.metadata_client.get_model_options(hosted_config)
            if orchestrator._model_factory is None
            else build_model_options(hosted_config, {})
        )
        effort = resolve_reasoning_effort(settings_data, state.context, model_options)
        thinking_enabled = effort != "off"
        if request.resend:
            orchestrator.conversation_manager.resume_user_message(conv_id, request.message)
        else:
            orchestrator.conversation_manager.add_user_message(conv_id, request.message)
    except Exception:
        state.finish_turn("failed")
        if state.turn_lock.locked():
            state.turn_lock.release()
        if lease_acquired:
            lease_db.release_agent_conversation_lease(conv_id, lease_owner)
        lease_db.close()
        raise

    def sse(payload: Dict[str, Any]) -> str:
        return f"data: {json.dumps(payload)}\n\n"

    async def event_stream():
        terminal_state = "completed"
        api_key = str(hosted_config.get("apiKey") or "")
        try:
            async for evt in orchestrator.stream_chat(
                request=request,
                state=state,
                hosted_config=hosted_config,
                effort=effort,
                thinking_enabled=thinking_enabled,
                context_size=model_options.contextSize if model_options else None,
            ):
                yield sse(evt)
        except asyncio.CancelledError:
            terminal_state = "cancelled"
            raise
        except Exception as exc:
            terminal_state = "failed"
            logger.exception("Agent stream chat error")
            yield sse({
                "type": "error",
                "conversation_id": conv_id,
                "detail": redact_secret(sanitize_error_message(str(exc)), api_key),
            })
        finally:
            state.finish_turn(terminal_state)
            if state.turn_lock.locked():
                state.turn_lock.release()
            if lease_acquired:
                lease_db.release_agent_conversation_lease(conv_id, lease_owner)
            lease_db.close()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/tool-approvals/{approval_id}",
    summary="Reconcile the authoritative state of a one-time Agent tool approval",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_tool_approval_status(approval_id: str):
    if not re.fullmatch(r"ap_[a-f0-9]{32}", approval_id or ""):
        raise HTTPException(status_code=400, detail="Invalid approval identifier")
    db = DatabaseManager()
    try:
        approval = db.get_agent_tool_approval(approval_id)
        if not approval:
            raise HTTPException(status_code=404, detail="Approval not found")
        status = str(approval.get("status") or "unknown")
        expires_at = approval.get("expires_at")
        if status == "pending" and expires_at:
            try:
                if datetime.fromisoformat(expires_at) <= datetime.utcnow():
                    status = "expired"
            except (TypeError, ValueError):
                logger.warning("Invalid expiry timestamp for Agent approval %s", approval_id)
                status = "unknown"
        invocation = None
        if status == "consumed":
            encoded = json.dumps(
                approval.get("arguments") or {},
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=False,
            )
            invocation = db.get_agent_tool_invocation(
                conversation_id=approval["conversation_id"],
                request_id=approval["request_id"],
                tool_name=approval["tool_name"],
                arguments_hash=hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
            )
            if invocation:
                status = invocation.get("status", "unknown")
                if status == "running":
                    try:
                        updated_at = datetime.fromisoformat(invocation["updated_at"])
                        if datetime.utcnow() - updated_at > timedelta(seconds=60):
                            status = "unknown"
                    except (KeyError, TypeError, ValueError):
                        status = "unknown"
            else:
                consumed_at = approval.get("consumed_at")
                try:
                    age = datetime.utcnow() - datetime.fromisoformat(consumed_at) if consumed_at else timedelta.max
                    status = "unknown" if age > timedelta(seconds=30) else "running"
                except (TypeError, ValueError):
                    status = "unknown"
        return {
            "approval_id": approval_id,
            "conversation_id": approval["conversation_id"],
            "call_id": approval["call_id"],
            "workspace_id": approval.get("workspace_id"),
            "tool": approval["tool_name"],
            "status": status,
            "result": invocation.get("result") if invocation else None,
            "error": invocation.get("error") if invocation else None,
            "expires_at": expires_at,
        }
    finally:
        db.close()



@router.post(
    "/tool-approvals/{approval_id}/execute",
    response_model=ToolCall,
    summary="Execute one destructive Agent tool call after explicit approval",
    dependencies=[Depends(verify_api_key)],
)
async def execute_agent_tool_approval(
    approval_id: str,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Atomically consume an exact pending approval and execute its stored arguments."""
    if not re.fullmatch(r"ap_[a-f0-9]{32}", approval_id or ""):
        raise HTTPException(status_code=400, detail="Invalid approval identifier")
    db = DatabaseManager()
    try:
        approval = db.get_agent_tool_approval(approval_id)
    finally:
        db.close()
    if not approval:
        raise HTTPException(status_code=404, detail="Approval not found")
    if approval["status"] != "pending":
        raise HTTPException(status_code=409, detail="Approval is no longer pending")
    conversation_id = approval["conversation_id"]
    lease_owner = uuid.uuid4().hex
    lease_db = DatabaseManager()
    try:
        if not lease_db.acquire_agent_conversation_lease(
            conversation_id, lease_owner, ttl_seconds=1800
        ):
            raise HTTPException(status_code=409, detail="This conversation already has an active turn")
        state = orchestrator.conversation_manager.get_or_create(conversation_id)
        context = AgentContext(workspace_id=approval.get("workspace_id"))
        results = await orchestrator.execute_tool_calls(
            [{
                "id": approval["call_id"],
                "name": approval["tool_name"],
                "arguments": approval["arguments"],
            }],
            context,
            state,
            approval_id=approval_id,
            request_id=approval["request_id"],
        )
        return results[0]
    finally:
        lease_db.release_agent_conversation_lease(conversation_id, lease_owner)
        lease_db.close()


@router.post(
    "/tool-approvals/{approval_id}/deny",
    summary="Deny one pending destructive Agent tool call",
    dependencies=[Depends(verify_api_key)],
)
async def deny_agent_tool_approval(approval_id: str):
    if not re.fullmatch(r"ap_[a-f0-9]{32}", approval_id or ""):
        raise HTTPException(status_code=400, detail="Invalid approval identifier")
    db = DatabaseManager()
    try:
        approval = db.get_agent_tool_approval(approval_id)
        if not approval:
            raise HTTPException(status_code=404, detail="Approval not found")
        denied = db.deny_agent_tool_approval(approval_id, approval["conversation_id"])
    finally:
        db.close()
    if not denied:
        raise HTTPException(status_code=409, detail="Approval expired or already handled")
    return {"approval_id": approval_id, "status": "denied"}


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Get Agent hosted provider health status",
    dependencies=[Depends(verify_api_key)],
)
async def agent_health():
    """Get the current Agent hosted-provider configuration status."""
    hosted_config = resolve_hosted_config(_load_agent_settings())
    ready = bool(hosted_config.get("configured"))
    return HealthResponse(
        status="ready" if ready else "unconfigured",
        runtime_loaded=ready,
        model_loaded=ready,
    )


@router.get(
    "/conversations",
    summary="List persisted Agent conversations",
    dependencies=[Depends(verify_api_key)],
)
async def list_agent_conversations():
    """List saved Agent chat threads from SQLite."""
    db = DatabaseManager()
    try:
        return {"conversations": db.list_agent_conversations()}
    finally:
        db.close()


@router.get(
    "/conversations/{conversation_id}",
    summary="Get a persisted Agent conversation",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_conversation(conversation_id: str):
    conv_id = _ensure_valid_conversation_id(conversation_id)
    db = DatabaseManager()
    try:
        saved = db.get_agent_conversation(conv_id)
    finally:
        db.close()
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
    db = DatabaseManager()
    lease_owner = uuid.uuid4().hex
    lease_acquired = False
    try:
        lease_acquired = db.acquire_agent_conversation_lease(conv_id, lease_owner, ttl_seconds=1800)
        if not lease_acquired:
            raise HTTPException(status_code=409, detail="This conversation has an active turn")
        return db.upsert_agent_conversation(
            conv_id,
            payload.title,
            payload.messages,
            payload.workspace_id,
            payload.expected_version,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    finally:
        if lease_acquired:
            db.release_agent_conversation_lease(conv_id, lease_owner)
        db.close()


@router.post(
    "/conversations/{conversation_id}/compact",
    summary="Compact conversation history",
    dependencies=[Depends(verify_api_key)],
)
async def compact_conversation(
    conversation_id: str,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Compact a conversation by summarizing older messages."""
    conv_id = _ensure_valid_conversation_id(conversation_id)
    state = orchestrator.conversation_manager.get_or_create(conv_id)
    await state.turn_lock.acquire()
    db = DatabaseManager()
    lease_owner = uuid.uuid4().hex
    lease_acquired = False
    try:
        lease_acquired = db.acquire_agent_conversation_lease(conv_id, lease_owner, ttl_seconds=1800)
        if not lease_acquired:
            raise HTTPException(status_code=409, detail="This conversation already has an active turn")
        _hydrate_conversation_state(state, db)
        tokens_saved = orchestrator.conversation_manager.compact(conv_id)
    finally:
        if lease_acquired:
            db.release_agent_conversation_lease(conv_id, lease_owner)
        db.close()
        state.turn_lock.release()
    return {"conversation_id": conv_id, "tokens_saved": tokens_saved}


@router.delete(
    "/conversations/{conversation_id}",
    summary="Delete a conversation",
    dependencies=[Depends(verify_api_key)],
)
async def delete_conversation(
    conversation_id: str,
    orchestrator: AgnoAgentRuntime = Depends(_get_orchestrator),
):
    """Delete a conversation and its persisted history."""
    conv_id = _ensure_valid_conversation_id(conversation_id)
    state = orchestrator.conversation_manager.get_or_create(conv_id)
    await state.turn_lock.acquire()
    db = DatabaseManager()
    lease_owner = uuid.uuid4().hex
    lease_acquired = False
    try:
        lease_acquired = db.acquire_agent_conversation_lease(conv_id, lease_owner, ttl_seconds=1800)
        if not lease_acquired:
            raise HTTPException(status_code=409, detail="This conversation has an active turn")
        deleted_memory = orchestrator.conversation_manager.delete(conv_id)
        deleted_db = db.delete_agent_conversation(conv_id)
        return {"conversation_id": conv_id, "deleted": bool(deleted_memory or deleted_db)}
    finally:
        if lease_acquired:
            db.release_agent_conversation_lease(conv_id, lease_owner)
        db.close()
        if state.turn_lock.locked():
            state.turn_lock.release()


@router.get(
    "/settings",
    response_model=AgentSettingsPayload,
    summary="Get persisted Agent persona & hosted provider settings",
    dependencies=[Depends(verify_api_key)],
)
async def get_agent_settings():
    return _serialize_agent_settings(_load_agent_settings())


@router.put(
    "/settings",
    response_model=AgentSettingsPayload,
    summary="Save Agent persona & hosted provider settings",
    dependencies=[Depends(verify_api_key)],
)
async def save_agent_settings_route(payload: AgentSettingsUpdatePayload):
    db = DatabaseManager()
    try:
        prev_settings = db.get_agent_settings()
        prev_base = str(prev_settings.get("apiBaseUrl") or get_default_base_url() or "").strip().rstrip("/")
        next_base = str(payload.apiBaseUrl or get_default_base_url() or "").strip().rstrip("/")
        endpoint_changed = bool(prev_base) and next_base != prev_base

        if payload.clearApiKey or (endpoint_changed and payload.apiKey is None):
            sync_agent_api_key_to_env(None, clear=True)
        elif payload.apiKey is not None:
            sync_agent_api_key_to_env(payload.apiKey, clear=False)

        saved = db.upsert_agent_settings(
            payload.model_dump(exclude={"apiKeyConfigured", "apiKey", "clearApiKey"})
        )
    finally:
        db.close()
    return _serialize_agent_settings(saved)

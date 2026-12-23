"""Agent chat API router (POST /api/v1/agent/chat)."""

from __future__ import annotations

import asyncio
import json
import logging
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
    AgentOrchestrator,
    ConversationManager,
    InferenceClient,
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
)
from services.agent.schemas import (
    AgentModelOptions,
    AgentSettingsPayload,
    resolve_reasoning_effort,
)
from services.agent.orchestrator import strip_and_extract_xml_tool_calls
from services.agent.tool_registry import get_tool_registry
from services.agent.prompt_manager import (
    build_system_prompt,
    filter_relevant_tools,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agent", tags=["Agent"])


def _get_agent_config() -> AgentConfig:
    """Load agent configuration (cached)."""
    # Config is loaded once per process and cached in module
    if not hasattr(_get_agent_config, "_cached_config"):
        _get_agent_config._cached_config = load_agent_config()
    return _get_agent_config._cached_config


async def _get_orchestrator(request: Request) -> AgentOrchestrator:
    """Get or create the per-process Agent orchestrator."""
    if request.app.state.agent_orchestrator is not None:
        return request.app.state.agent_orchestrator

    config = _get_agent_config()
    if not config.enabled:
        raise HTTPException(status_code=503, detail="Agent feature is disabled in configuration")

    inference_client = InferenceClient(request_timeout=config.request_timeout_seconds)
    conversation_manager = ConversationManager(
        max_history_tokens=config.conversation.max_history_tokens,
        max_tool_result_bytes=config.conversation.max_tool_result_bytes,
    )
    tool_executor = ToolExecutor(
        api_base_url="http://127.0.0.1:7842",
        api_key=get_settings().security.api_key,
        timeout=config.request_timeout_seconds,
    )
    orchestrator = AgentOrchestrator(
        inference_client=inference_client,
        conversation_manager=conversation_manager,
        tool_executor=tool_executor,
        max_tool_rounds=config.lifecycle.max_tool_rounds,
    )
    request.app.state.agent_orchestrator = orchestrator
    return orchestrator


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
    normalized["reasoningEffort"] = (
        normalized.get("reasoningEffort")
        if normalized.get("reasoningEffort") in ("off", "auto", "low", "medium", "high")
        else "auto"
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
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
):
    """Return context/capability metadata and reasoning controls from the hosted model."""
    settings_data = _load_agent_settings()
    hosted_config = resolve_hosted_config(settings_data)
    return await orchestrator.inference_client.get_model_options(hosted_config)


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
        if not hosted_config.get("configured"):
            raise HTTPException(
                status_code=503,
                detail="Agent hosted API is not configured. Open Agent settings and set AGENT_API_KEY in server .env.",
            )
        model_options = await orchestrator.inference_client.get_model_options(hosted_config)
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
        full_text_parts: list[str] = []
        full_thinking_parts: list[str] = []
        all_tool_calls: list[ToolCall] = []
        turn_state = "completed"
        max_rounds = max(1, int(orchestrator.max_tool_rounds))
        executed_signatures: set[str] = set()
        terminal_state = "completed"
        try:
            for round_num in range(max_rounds):
                if round_num > 0:
                    yield sse({
                        "type": "activity",
                        "label": "Reviewing tool results…",
                    })
                # Use original user message for tool filtering (not tool results)
                tools = filter_relevant_tools(request.message, state.context)
                system_prompt = build_system_prompt(
                    state.context,
                    state.get_recent_history(6),
                    available_tools=tools,
                )
                messages = state.get_messages_for_model()

                streamed_content: list[str] = []
                streamed_live = False
                suppress_xml = False
                xml_prefix_buf = ""
                structured_calls: Dict[int, Dict[str, Any]] = {}
                need_token_sep = bool(full_text_parts)
                need_thinking_sep = bool(full_thinking_parts)

                def take_token_prefix() -> str:
                    nonlocal need_token_sep
                    if need_token_sep:
                        need_token_sep = False
                        full_text_parts.append("\n\n")
                        return "\n\n"
                    return ""
                stream = orchestrator.inference_client.chat_completion_stream(
                    messages=[{"role": "system", "content": system_prompt}] + messages,
                    tools=tools,
                    tool_choice="auto",
                    reasoning_effort=effort,
                    hosted_config=hosted_config,
                )
                try:
                    async for chunk in stream:
                        choices = chunk.get("choices") or []
                        if not choices:
                            continue
                        delta = choices[0].get("delta") or {}
                        reasoning = delta.get("reasoning_content") or delta.get("reasoning")
                        if reasoning and thinking_enabled:
                            if need_thinking_sep:
                                need_thinking_sep = False
                                full_thinking_parts.append("\n")
                                yield sse({"type": "thinking", "delta": "\n"})
                            full_thinking_parts.append(reasoning)
                            yield sse({"type": "thinking", "delta": reasoning})
                        content = delta.get("content")
                        if content:
                            streamed_content.append(content)
                            if not structured_calls and not suppress_xml:
                                xml_prefix_buf += content
                                lower_buf = xml_prefix_buf.lower()
                                open_idx = lower_buf.find("<tool_call")
                                if open_idx != -1:
                                    safe_head = xml_prefix_buf[:open_idx]
                                    if safe_head:
                                        streamed_live = True
                                        yield sse({"type": "token", "delta": take_token_prefix() + safe_head})
                                    suppress_xml = True
                                    xml_prefix_buf = ""
                                elif "<" in xml_prefix_buf and len(xml_prefix_buf) - xml_prefix_buf.rfind("<") < 10:
                                    cut = xml_prefix_buf.rfind("<")
                                    safe_head = xml_prefix_buf[:cut]
                                    if safe_head:
                                        streamed_live = True
                                        yield sse({"type": "token", "delta": take_token_prefix() + safe_head})
                                    xml_prefix_buf = xml_prefix_buf[cut:]
                                else:
                                    streamed_live = True
                                    yield sse({"type": "token", "delta": take_token_prefix() + xml_prefix_buf})
                                    xml_prefix_buf = ""
                        for tc in delta.get("tool_calls") or []:
                            idx = int(tc.get("index", 0))
                            entry = structured_calls.setdefault(
                                idx, {
                                    "id": tc.get("id") or f"call_{round_num}_{idx}_{uuid.uuid4().hex[:8]}",
                                    "name": "",
                                    "arguments": "",
                                }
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
                clean_text, xml_calls = strip_and_extract_xml_tool_calls(raw_content, round_num)
                if xml_prefix_buf and not suppress_xml and not structured_calls and not xml_calls:
                    streamed_live = True
                    yield sse({"type": "token", "delta": take_token_prefix() + xml_prefix_buf})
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
                if not tool_calls and xml_calls:
                    allowed_names = {t.get("function", {}).get("name") for t in tools}
                    tool_calls = [tc for tc in xml_calls if tc["name"] in allowed_names]
                if not tool_calls:
                    if clean_text:
                        prefix = take_token_prefix() if not streamed_live else ""
                        full_text_parts.append(clean_text)
                        if not streamed_live:
                            yield sse({"type": "token", "delta": prefix + clean_text})
                    break

                if clean_text:
                    full_text_parts.append(clean_text)
                orchestrator.conversation_manager.add_assistant_tool_calls(
                    conv_id, tool_calls, clean_text or None
                )
                stop_loop = False
                for idx, tc in enumerate(tool_calls):
                    tool_name = tc.get("name", "")
                    args = orchestrator.normalize_tool_call(tool_name, tc.get("arguments", {}), state)
                    tc = {**tc, "arguments": args}
                    signature = json.dumps(
                        {"tool": tool_name, "arguments": args}, sort_keys=True, default=str
                    )
                    call_id = tc.get("id") or f"r{round_num}_{idx}_{uuid.uuid4().hex[:8]}"
                    duplicate_generation = (
                        tool_name == "generate_mesh"
                        and any(prev.tool == "generate_mesh" for prev in all_tool_calls)
                    )
                    if signature in executed_signatures or duplicate_generation:
                        duplicate = ToolCall(
                            call_id=call_id,
                            tool=tool_name,
                            arguments=args,
                            status="failed",
                            error="Duplicate tool call blocked; the original request already ran in this turn.",
                        )
                        all_tool_calls.append(duplicate)
                        orchestrator.conversation_manager.add_tool_result(
                            conv_id, call_id, tool_name, f"ERROR: {duplicate.error}"
                        )
                        yield sse({
                            "type": "tool_result",
                            "id": call_id,
                            "tool": tool_name,
                            "status": "failed",
                            "error": duplicate.error,
                        })
                        stop_loop = True
                        break
                    executed_signatures.add(signature)
                    yield sse({
                        "type": "tool_call",
                        "id": call_id,
                        "tool": tool_name,
                        "arguments": args,
                        "status": "pending",
                    })
                    definition = get_tool_registry().get(tool_name)
                    if definition and definition.destructive:
                        valid, _ = get_tool_registry().validate_tool_call(tool_name, args)
                        if valid:
                            db = DatabaseManager()
                            try:
                                approval = db.create_agent_tool_approval(
                                    conversation_id=conv_id,
                                    request_id=request.request_id,
                                    call_id=call_id,
                                    workspace_id=args.get("workspace_id") or state.workspace_id,
                                    tool_name=tool_name,
                                    arguments=args,
                                )
                            finally:
                                db.close()
                            all_tool_calls.append(ToolCall(
                                call_id=call_id,
                                tool=tool_name,
                                arguments=args,
                                status="pending",
                                approval_id=approval["approval_id"],
                            ))
                            turn_state = "tool_calling"
                            yield sse({
                                "type": "approval_required",
                                "id": call_id,
                                "approval_id": approval["approval_id"],
                                "conversation_id": conv_id,
                                "workspace_id": approval["workspace_id"],
                                "tool": tool_name,
                                "arguments": args,
                                "expires_at": approval["expires_at"],
                            })
                            stop_loop = True
                            break
                    executed = await orchestrator._execute_tool_calls(
                        [tc], state.context, state, request_id=request.request_id
                    )
                    for result in executed:
                        all_tool_calls.append(result)
                        result_text = (
                            result.result_summary
                            if result.status == "completed"
                            else f"ERROR: {result.error}"
                        ) or result.operation_id or "completed"
                        orchestrator.conversation_manager.add_tool_result(
                            conv_id, result.call_id, result.tool, result_text
                        )
                        yield sse({
                            "type": "tool_result",
                            "id": call_id,
                            "tool": result.tool,
                            "status": result.status,
                            "operation_id": result.operation_id,
                            "job_id": result.job_id,
                            "workspace_id": result.workspace_id,
                            "asset_id": result.asset_id,
                            "route_path": result.route_path,
                            "thumbnail_url": result.thumbnail_url,
                            "result_summary": result.result_summary,
                            "error": result.error,
                            "plan_steps": result.plan_steps,
                            "workflow_id": result.workflow_id,
                            "run_id": result.run_id,
                            "workflow_definition": result.workflow_definition,
                            "workflow_run": result.workflow_run,
                        })
                if stop_loop:
                    break

            if not full_text_parts:
                action_calls = [tc for tc in all_tool_calls if tc.tool != "update_plan"]
                pending_approvals = [tc for tc in action_calls if tc.status == "pending"]
                if pending_approvals:
                    summary_text = "Review the requested action and approve it once to continue."
                    turn_state = "tool_calling"
                elif action_calls and all(tc.status == "completed" for tc in action_calls):
                    summary_text = "Done:\n" + "\n".join(
                        f"- **{tc.tool}**" + (f": {tc.result_summary}" if tc.result_summary else "")
                        for tc in action_calls
                    )
                elif action_calls:
                    failures = [tc.error or "failed" for tc in action_calls if tc.status != "completed"]
                    summary_text = "I couldn't complete that action:\n" + "\n".join(f"- {err}" for err in (failures or ["no result"]))
                else:
                    retry_system = build_system_prompt(state.context, state.get_recent_history(6), has_tools=False)
                    retry_messages = state.get_messages_for_model() + [{
                        "role": "user",
                        "content": "Please answer the user's last message now with a clear final response. Do not output hidden reasoning or tool-call markup.",
                    }]
                    retry_response = await orchestrator.inference_client.chat_completion(
                        messages=[{"role": "system", "content": retry_system}] + retry_messages,
                        tools=None,
                        reasoning_effort=effort,
                        hosted_config=hosted_config,
                    )
                    retry_choices = retry_response.get("choices") or []
                    retry_message = (retry_choices[0].get("message") or {}) if retry_choices else {}
                    retry_thinking = retry_message.get("reasoning_content") or retry_message.get("reasoning")
                    if retry_thinking and thinking_enabled:
                        full_thinking_parts.append(str(retry_thinking))
                    retry_text, _ = strip_and_extract_xml_tool_calls(
                        str(retry_message.get("content") or ""), 0
                    )
                    summary_text = retry_text or "I couldn't produce a reply for that request. Please try again."
                full_text_parts.append(summary_text)
                yield sse({"type": "token", "delta": summary_text})

            final_text = "".join(full_text_parts).strip()
            final_thinking = "".join(full_thinking_parts).strip() if thinking_enabled else ""
            orchestrator.conversation_manager.add_assistant_message(conv_id, final_text)
            yield sse({
                "type": "done",
                "conversation_id": conv_id,
                "message": final_text,
                "thinking": final_thinking,
                "state": turn_state,
                "tool_calls": [tc.model_dump() for tc in all_tool_calls],
            })
        except asyncio.CancelledError:
            terminal_state = "cancelled"
            raise
        except Exception as exc:
            terminal_state = "failed"
            turn_state = "error"
            logger.exception("Agent stream chat error")
            yield sse({
                "type": "error",
                "conversation_id": conv_id,
                "detail": sanitize_error_message(str(exc)),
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
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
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
        results = await orchestrator._execute_tool_calls(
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
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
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
    orchestrator: AgentOrchestrator = Depends(_get_orchestrator),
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
async def save_agent_settings_route(payload: AgentSettingsPayload):
    db = DatabaseManager()
    try:
        saved = db.upsert_agent_settings(payload.model_dump(exclude={"apiKeyConfigured"}))
    finally:
        db.close()
    return _serialize_agent_settings(saved)

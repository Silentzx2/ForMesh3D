"""Agno-powered runtime replacing manual orchestration loops for ForMesh3D Agent."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from typing import Any, AsyncIterator, Callable, Dict, List, Optional

import httpx
from agno.models.base import Model
from agno.models.message import Message
from agno.models.openai import OpenAIChat
from agno.run.agent import (
    ReasoningContentDeltaEvent as AgentReasoningDeltaEvent,
    RunContentEvent as AgentRunContentEvent,
    RunErrorEvent as AgentRunErrorEvent,
    RunPausedEvent as AgentRunPausedEvent,
    ToolCallCompletedEvent as AgentToolCompletedEvent,
    ToolCallErrorEvent as AgentToolErrorEvent,
    ToolCallStartedEvent as AgentToolStartedEvent,
)
from agno.run.team import (
    ReasoningContentDeltaEvent as TeamReasoningDeltaEvent,
    RunContentEvent as TeamRunContentEvent,
    RunErrorEvent as TeamRunErrorEvent,
    RunPausedEvent as TeamRunPausedEvent,
    TeamRunOutput,
    ToolCallCompletedEvent as TeamToolCompletedEvent,
    ToolCallErrorEvent as TeamToolErrorEvent,
    ToolCallStartedEvent as TeamToolStartedEvent,
)

from core.scheduler.database_manager import DatabaseManager
from .agno_tools import (
    TurnToolTracker,
    extract_operation_id,
    normalize_tool_arguments,
    populate_result_links,
    summarize_tool_result,
)
from .conversation_manager import ConversationManager, ConversationState
from .exceptions import ModelResponseError, RuntimeUnavailableError
from .hosted_config import resolve_hosted_config
from .model_metadata import ModelMetadataClient, redact_secret
from .schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentContext,
    ToolCall,
    normalize_effort,
    resolve_reasoning_effort,
)
from .team_factory import build_agent_team
from .tool_executor import ToolExecutor
from .tool_registry import get_tool_registry

logger = logging.getLogger(__name__)

_DELEGATION_TOOLS = frozenset({"delegate_task_to_member", "delegate_task_to_members"})


class AgnoAgentRuntime:
    """Coordinates Agno Team execution, streaming adaptation, SQLite history, and approvals."""

    def __init__(
        self,
        metadata_client: ModelMetadataClient,
        conversation_manager: ConversationManager,
        tool_executor: ToolExecutor,
        max_tool_rounds: int = 10,
        max_wall_clock_seconds: int = 300,
        model_factory: Optional[Callable[[Dict[str, Any], Optional[str], httpx.AsyncClient], Model]] = None,
    ):
        self.metadata_client = metadata_client
        # Keep attribute alias so existing router checks on model-options/health remain clean.
        self.inference_client = metadata_client
        self.conversation_manager = conversation_manager
        self.tool_executor = tool_executor
        self.max_tool_rounds = max(1, int(max_tool_rounds))
        self.max_wall_clock_seconds = max(30, int(max_wall_clock_seconds))
        self._model_factory = model_factory

    async def aclose(self) -> None:
        await self.tool_executor.close()

    def _build_model(
        self,
        hosted_config: Dict[str, Any],
        reasoning_effort: Optional[str],
        http_client: httpx.AsyncClient,
    ) -> Model:
        if self._model_factory is not None:
            return self._model_factory(hosted_config, reasoning_effort, http_client)

        base_url, model_id, api_key = self.metadata_client.require_config(hosted_config)
        kwargs: Dict[str, Any] = {
            "id": model_id,
            "api_key": api_key,
            "base_url": base_url,
            "timeout": float(self.metadata_client.request_timeout),
            "max_retries": 1,
            "http_client": http_client,
        }
        if reasoning_effort:
            kwargs["reasoning_effort"] = reasoning_effort
        return OpenAIChat(**kwargs)

    @staticmethod
    def _effort_rejected_error(exc: Exception, hosted_config: Dict[str, Any]) -> bool:
        msg = redact_secret(str(exc), str(hosted_config.get("apiKey") or "")).lower()
        return "reasoning_effort" in msg or ("reasoning" in msg and "unsupported" in msg)

    def _fit_messages_to_context(
        self,
        raw_messages: List[Dict[str, Any]],
        context_size: Optional[int],
    ) -> List[Dict[str, Any]]:
        if not context_size or context_size <= 0:
            return raw_messages
        reserved = 2048
        available = max(512, context_size - reserved)
        total = 0
        kept: List[Dict[str, Any]] = []
        for msg in reversed(raw_messages):
            msg_tokens = len(str(msg.get("content") or "")) // 4
            if msg.get("tool_calls"):
                for tc in msg["tool_calls"]:
                    msg_tokens += len(json.dumps(tc.get("function", {}).get("arguments", {}))) // 4
            if total + msg_tokens > available:
                break
            kept.append(msg)
            total += msg_tokens
        kept.reverse()
        return kept

    def _to_agno_messages(
        self,
        state: ConversationState,
        context_size: Optional[int] = None,
    ) -> List[Message]:
        raw = self._fit_messages_to_context(state.get_messages_for_model(), context_size)
        messages: List[Message] = []
        for item in raw:
            role = item.get("role")
            if role == "tool":
                messages.append(
                    Message(
                        role="tool",
                        tool_call_id=item.get("tool_call_id"),
                        tool_name=item.get("name"),
                        content=str(item.get("content") or ""),
                    )
                )
            elif role == "assistant" and item.get("tool_calls"):
                messages.append(
                    Message(
                        role="assistant",
                        content=item.get("content"),
                        tool_calls=item.get("tool_calls"),
                    )
                )
            elif role in ("user", "assistant"):
                messages.append(Message(role=role, content=str(item.get("content") or "")))
        return messages

    def _resolve_model_effort(
        self,
        hosted_config: Dict[str, Any],
        effort: str,
        metadata: Dict[str, Any],
    ) -> Optional[str]:
        if not self.metadata_client.should_send_effort(hosted_config, effort, metadata):
            return None
        norm = normalize_effort(effort)
        return "none" if norm == "off" else norm

    @staticmethod
    def _build_approval_from_requirement(
        req: Any,
        *,
        conversation_id: str,
        request_id: str,
        state: ConversationState,
    ) -> Optional[tuple[ToolCall, Dict[str, Any]]]:
        te = getattr(req, "tool_execution", None)
        if te is None:
            return None
        tool_name = str(getattr(te, "tool_name", "") or "").strip()
        if not tool_name:
            return None
        raw_args = getattr(te, "tool_args", None)
        args = normalize_tool_arguments(
            tool_name,
            raw_args if isinstance(raw_args, dict) else {},
            state.context,
            state.workspace_id,
        )
        definition = get_tool_registry().get(tool_name)
        if definition:
            valid, err = get_tool_registry().validate_tool_call(tool_name, args)
            if not valid:
                call_id = str(getattr(te, "tool_call_id", "") or f"call_{uuid.uuid4().hex[:8]}")
                return (
                    ToolCall(
                        call_id=call_id,
                        tool=tool_name,
                        arguments=args,
                        status="failed",
                        error=f"Validation error: {err}",
                    ),
                    {},
                )
        call_id = str(getattr(te, "tool_call_id", "") or f"call_{uuid.uuid4().hex[:8]}")
        db = DatabaseManager()
        try:
            approval = db.create_agent_tool_approval(
                conversation_id=conversation_id,
                request_id=request_id,
                call_id=call_id,
                workspace_id=args.get("workspace_id") or state.workspace_id,
                tool_name=tool_name,
                arguments=args,
            )
        finally:
            db.close()
        tc = ToolCall(
            call_id=call_id,
            tool=tool_name,
            arguments=args,
            status="pending",
            approval_id=approval["approval_id"],
        )
        event_payload = {
            "type": "approval_required",
            "id": call_id,
            "approval_id": approval["approval_id"],
            "conversation_id": conversation_id,
            "workspace_id": approval.get("workspace_id"),
            "tool": tool_name,
            "arguments": args,
            "expires_at": approval.get("expires_at"),
        }
        return tc, event_payload

    @staticmethod
    def _fallback_summary(all_tool_calls: List[ToolCall], is_paused: bool) -> str:
        action_calls = [tc for tc in all_tool_calls if tc.tool != "update_plan"]
        pending_approvals = [tc for tc in action_calls if tc.status == "pending"]
        if is_paused or pending_approvals:
            return "Review the requested action and approve it once to continue."
        if action_calls and all(tc.status == "completed" for tc in action_calls):
            return "Done:\n" + "\n".join(
                f"- **{tc.tool}**" + (f": {tc.result_summary}" if tc.result_summary else "")
                for tc in action_calls
            )
        if action_calls:
            failures = [tc.error or "failed" for tc in action_calls if tc.status != "completed"]
            return "I couldn't complete that action:\n" + "\n".join(f"- {err}" for err in (failures or ["no result"]))
        return "I couldn't produce a reply for that request. Please try again."

    async def process_chat(self, request: AgentChatRequest) -> AgentChatResponse:
        """Synchronous chat endpoint backed by Agno Team execution."""
        state = self.conversation_manager.get_or_create(request.conversation_id)
        request.conversation_id = state.conversation_id
        request.request_id = request.request_id or uuid.uuid4().hex
        await state.turn_lock.acquire()
        try:
            state.begin_turn()
        except Exception:
            state.turn_lock.release()
            raise

        if request.context:
            state.update_context(request.context, request.workspace_id)
        elif request.workspace_id:
            state.set_workspace(request.workspace_id)

        if request.resend:
            self.conversation_manager.resume_user_message(request.conversation_id, request.message)
        else:
            self.conversation_manager.add_user_message(request.conversation_id, request.message)

        tool_calls: List[ToolCall] = []
        final_message = ""
        turn_state = "completed"
        api_key = ""

        try:
            db = DatabaseManager()
            try:
                settings_data = db.get_agent_settings()
            finally:
                db.close()

            hosted_config = resolve_hosted_config(settings_data)
            api_key = str(hosted_config.get("apiKey") or "")
            if self._model_factory is None:
                self.metadata_client.require_config(hosted_config)
            from agno.run.base import RunStatus
            from .model_metadata import build_model_options
            metadata = await self.metadata_client.get_model_metadata(hosted_config) if self._model_factory is None else {}
            model_options = (
                await self.metadata_client.get_model_options(hosted_config)
                if self._model_factory is None
                else build_model_options(hosted_config, metadata)
            )
            effort = resolve_reasoning_effort(settings_data, state.context, model_options)
            agno_effort = self._resolve_model_effort(hosted_config, effort, metadata)

            agno_messages = self._to_agno_messages(state, metadata.get("contextSize"))
            tracker = TurnToolTracker()

            async with httpx.AsyncClient(
                timeout=httpx.Timeout(self.metadata_client.request_timeout),
                follow_redirects=False,
            ) as http_client:
                for attempt in range(2):
                    model = self._build_model(hosted_config, agno_effort, http_client)
                    team = build_agent_team(
                        model=model,
                        tracker=tracker,
                        tool_executor=self.tool_executor,
                        context=state.context,
                        workspace_id=state.workspace_id,
                        conversation_id=state.conversation_id,
                        request_id=request.request_id,
                        user_message=request.message,
                        max_tool_rounds=self.max_tool_rounds,
                        max_tool_result_bytes=self.conversation_manager.max_tool_result_bytes,
                    )
                    try:
                        run_output = await asyncio.wait_for(
                            team.arun(agno_messages, stream=False),
                            timeout=self.max_wall_clock_seconds,
                        )
                        if getattr(run_output, "status", None) == RunStatus.error:
                            err_text = redact_secret(
                                str(getattr(run_output, "content", None) or "Model request failed"),
                                api_key,
                            )
                            raise ModelResponseError(err_text)
                        break
                    except Exception as exc:
                        if attempt == 0 and agno_effort is not None and self._effort_rejected_error(exc, hosted_config):
                            self.metadata_client.mark_effort_unsupported(hosted_config)
                            agno_effort = None
                            tracker = TurnToolTracker()
                            continue
                        raise

            tool_calls.extend(tracker.records)
            if getattr(run_output, "is_paused", False):
                turn_state = "tool_calling"
                for req in getattr(run_output, "requirements", None) or []:
                    built = self._build_approval_from_requirement(
                        req,
                        conversation_id=state.conversation_id,
                        request_id=request.request_id,
                        state=state,
                    )
                    if built:
                        tc, _ = built
                        tool_calls.append(tc)

            raw_content = str(getattr(run_output, "content", None) or "").strip()
            final_message = raw_content or self._fallback_summary(tool_calls, turn_state == "tool_calling")

        except asyncio.CancelledError:
            turn_state = "cancelled"
            raise
        except RuntimeUnavailableError:
            raise
        except ModelResponseError:
            raise
        except asyncio.TimeoutError as exc:
            turn_state = "error"
            final_message = f"Agent turn timed out after {self.max_wall_clock_seconds}s."
            logger.error("Agno turn timeout for conversation %s: %s", state.conversation_id, exc)
        except Exception as exc:
            turn_state = "error"
            final_message = f"Agent error: {redact_secret(str(exc), api_key)}"
            logger.exception("Agno runtime chat error")
        finally:
            try:
                if final_message:
                    self.conversation_manager.add_assistant_message(state.conversation_id, final_message)
            finally:
                terminal = (
                    "cancelled" if turn_state == "cancelled"
                    else "failed" if turn_state == "error"
                    else "completed"
                )
                state.finish_turn(terminal)
                state.turn_lock.release()

        return AgentChatResponse(
            conversation_id=state.conversation_id,
            message=final_message,
            state=turn_state,
            tool_calls=tool_calls,
        )

    async def stream_chat(
        self,
        request: AgentChatRequest,
        state: ConversationState,
        hosted_config: Dict[str, Any],
        effort: str,
        thinking_enabled: bool,
        context_size: Optional[int] = None,
    ) -> AsyncIterator[Dict[str, Any]]:
        """Stream Agno Team & Specialist Agent events translated to the frontend SSE contract."""
        conv_id = state.conversation_id
        request_id = request.request_id or uuid.uuid4().hex
        full_text_parts: List[str] = []
        full_thinking_parts: List[str] = []
        all_tool_calls: List[ToolCall] = []
        emitted_tool_results: set[str] = set()
        emitted_approvals: set[str] = set()
        turn_state = "completed"
        active_team_run_id: Optional[str] = None
        team_ref = None

        metadata = await self.metadata_client.get_model_metadata(hosted_config) if self._model_factory is None else {}
        agno_effort = self._resolve_model_effort(hosted_config, effort, metadata)
        agno_messages = self._to_agno_messages(state, context_size or metadata.get("contextSize"))
        api_key = str(hosted_config.get("apiKey") or "")

        deadline = time.monotonic() + self.max_wall_clock_seconds

        async with httpx.AsyncClient(
            timeout=httpx.Timeout(self.metadata_client.request_timeout),
            follow_redirects=False,
        ) as http_client:
            for attempt in range(2):
                tracker = TurnToolTracker()
                model = self._build_model(hosted_config, agno_effort, http_client)
                team = build_agent_team(
                    model=model,
                    tracker=tracker,
                    tool_executor=self.tool_executor,
                    context=state.context,
                    workspace_id=state.workspace_id,
                    conversation_id=conv_id,
                    request_id=request_id,
                    user_message=request.message,
                    max_tool_rounds=self.max_tool_rounds,
                    max_tool_result_bytes=self.conversation_manager.max_tool_result_bytes,
                )
                team_ref = team
                started_emitted = False

                try:
                    stream_iter = team.arun(
                        agno_messages,
                        stream=True,
                        stream_events=True,
                        yield_run_output=True,
                    ).__aiter__()
                    while True:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            if active_team_run_id and hasattr(team, "acancel_run"):
                                await team.acancel_run(active_team_run_id)
                            raise asyncio.TimeoutError(
                                f"Agent turn exceeded wall-clock limit ({self.max_wall_clock_seconds}s)."
                            )
                        try:
                            ev = await asyncio.wait_for(stream_iter.__anext__(), timeout=remaining)
                        except StopAsyncIteration:
                            break
                        except asyncio.TimeoutError as exc:
                            if active_team_run_id and hasattr(team, "acancel_run"):
                                try:
                                    await team.acancel_run(active_team_run_id)
                                except Exception:
                                    logger.warning(
                                        "Failed to cancel timed-out Agno run %s",
                                        active_team_run_id,
                                        exc_info=True,
                                    )
                            raise asyncio.TimeoutError(
                                f"Agent turn exceeded wall-clock limit ({self.max_wall_clock_seconds}s)."
                            ) from exc

                        run_id = getattr(ev, "run_id", None)
                        event_name = str(getattr(ev, "event", "") or type(ev).__name__).rsplit(".", 1)[-1]
                        event_key = event_name.lower().replace("_", "")
                        member_id = str(getattr(ev, "agent_id", None) or "").strip()
                        member_name = str(getattr(ev, "agent_name", None) or "").strip()

                        if isinstance(ev, TeamRunOutput) or event_name == "TeamRunStarted":
                            if run_id:
                                active_team_run_id = run_id
                        if event_name == "TeamRunStarted":
                            yield {"type": "agent_activity", "agent_id": "formesh3d_orchestrator", "agent_name": "Coordinator", "status": "running", "task": "Coordinating the request"}

                        # Agno forwards member lifecycle/tool events when stream_member_events=True.
                        # Emit safe status summaries only; never expose member reasoning content.
                        if member_id:
                            member_status = None
                            member_task = None
                            if "runstarted" in event_key:
                                member_status, member_task = "running", "Working on delegated task"
                            elif "runcompleted" in event_key:
                                member_status, member_task = "completed", "Specialist task completed"
                            elif "runerror" in event_key:
                                member_status, member_task = "failed", "Specialist task failed"
                            elif "runcancelled" in event_key:
                                member_status, member_task = "cancelled", "Specialist task cancelled"
                            elif "toolcallstarted" in event_key:
                                tool_exec = getattr(ev, "tool", None)
                                tool_name = str(getattr(tool_exec, "tool_name", "") or "tool")
                                member_status, member_task = "running", f"Using {tool_name}"
                            elif "toolcallcompleted" in event_key:
                                tool_exec = getattr(ev, "tool", None)
                                tool_name = str(getattr(tool_exec, "tool_name", "") or "tool")
                                member_status, member_task = "running", f"Finished {tool_name}"
                            if member_status:
                                yield {
                                    "type": "agent_activity",
                                    "agent_id": member_id,
                                    "agent_name": member_name or member_id.replace("_", " ").title(),
                                    "status": member_status,
                                    "task": member_task,
                                    "tool": str(getattr(getattr(ev, "tool", None), "tool_name", "") or "") or None,
                                }

                        # 1. Tool started events
                        if isinstance(ev, (TeamToolStartedEvent, AgentToolStartedEvent)):
                            tool_exec = getattr(ev, "tool", None)
                            if not tool_exec:
                                continue
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "")
                            raw_args = getattr(tool_exec, "tool_args", None)
                            raw_args = raw_args if isinstance(raw_args, dict) else {}
                            if tool_name in _DELEGATION_TOOLS:
                                target = str(raw_args.get("member_id") or "specialist")
                                task = str(raw_args.get("task") or raw_args.get("description") or "Delegated task").strip()
                                yield {
                                    "type": "agent_activity",
                                    "agent_id": target,
                                    "agent_name": target.replace("_", " ").title(),
                                    "status": "running",
                                    "task": task[:180],
                                }
                                yield {"type": "activity", "label": f"Delegating to {target.replace('_', ' ')}…"}
                                continue
                            started_emitted = True
                            call_id = str(getattr(tool_exec, "tool_call_id", "") or f"call_{uuid.uuid4().hex[:8]}")
                            norm_args = normalize_tool_arguments(tool_name, raw_args, state.context, state.workspace_id)
                            yield {
                                "type": "tool_call",
                                "id": call_id,
                                "tool": tool_name,
                                "arguments": norm_args,
                                "status": "pending",
                            }
                            continue

                        # 2. Tool completed events
                        if isinstance(ev, (TeamToolCompletedEvent, AgentToolCompletedEvent)):
                            tool_exec = getattr(ev, "tool", None)
                            if not tool_exec:
                                continue
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "")
                            if tool_name in _DELEGATION_TOOLS:
                                yield {"type": "activity", "label": "Reviewing specialist results…"}
                                continue
                            call_id = str(getattr(tool_exec, "tool_call_id", "") or "")
                            raw_args = getattr(tool_exec, "tool_args", None)
                            norm_args = normalize_tool_arguments(
                                tool_name,
                                raw_args if isinstance(raw_args, dict) else {},
                                state.context,
                                state.workspace_id,
                            )
                            record = tracker.pop_matching(tool_name, norm_args)
                            if record is None:
                                record = ToolCall(
                                    call_id=call_id or f"call_{uuid.uuid4().hex[:8]}",
                                    tool=tool_name,
                                    arguments=norm_args,
                                    status="failed" if getattr(tool_exec, "tool_call_error", False) else "completed",
                                    result_summary=str(getattr(tool_exec, "result", "") or "")[:400] or None,
                                )
                            elif call_id:
                                record.call_id = call_id
                            all_tool_calls.append(record)
                            emitted_tool_results.add(record.call_id)
                            yield {
                                "type": "tool_result",
                                "id": record.call_id,
                                "tool": record.tool,
                                "status": record.status,
                                "operation_id": record.operation_id,
                                "job_id": record.job_id,
                                "workspace_id": record.workspace_id,
                                "asset_id": record.asset_id,
                                "route_path": record.route_path,
                                "thumbnail_url": record.thumbnail_url,
                                "result_summary": record.result_summary,
                                "error": record.error,
                                "plan_steps": record.plan_steps,
                                "workflow_id": record.workflow_id,
                                "run_id": record.run_id,
                                "workflow_definition": record.workflow_definition,
                                "workflow_run": record.workflow_run,
                            }
                            continue

                        # 3. Tool error events
                        if isinstance(ev, (TeamToolErrorEvent, AgentToolErrorEvent)):
                            tool_exec = getattr(ev, "tool", None)
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "") if tool_exec else ""
                            if tool_name in _DELEGATION_TOOLS:
                                continue
                            call_id = str(getattr(tool_exec, "tool_call_id", "") or f"err_{uuid.uuid4().hex[:8]}") if tool_exec else f"err_{uuid.uuid4().hex[:8]}"
                            raw_args = getattr(tool_exec, "tool_args", None) if tool_exec else None
                            norm_args = normalize_tool_arguments(
                                tool_name,
                                raw_args if isinstance(raw_args, dict) else {},
                                state.context,
                                state.workspace_id,
                            )
                            record = tracker.pop_matching(tool_name, norm_args)
                            if record is None:
                                record = ToolCall(
                                    call_id=call_id,
                                    tool=tool_name or "tool",
                                    arguments=norm_args,
                                    status="failed",
                                    error=redact_secret(str(getattr(ev, "error", None) or "Tool execution failed"), api_key),
                                )
                            elif call_id:
                                record.call_id = call_id
                            all_tool_calls.append(record)
                            emitted_tool_results.add(record.call_id)
                            yield {
                                "type": "tool_result",
                                "id": record.call_id,
                                "tool": record.tool,
                                "status": "failed",
                                "error": record.error,
                            }
                            continue

                        # 4. Reasoning deltas
                        if isinstance(ev, (TeamReasoningDeltaEvent, AgentReasoningDeltaEvent)):
                            rc = getattr(ev, "reasoning_content", None)
                            if rc and thinking_enabled:
                                full_thinking_parts.append(str(rc))
                                yield {"type": "thinking", "delta": str(rc)}
                            continue

                        # 5. Pause / confirmation events for destructive tools
                        if isinstance(ev, (TeamRunPausedEvent, AgentRunPausedEvent)):
                            for req in getattr(ev, "requirements", None) or []:
                                te = getattr(req, "tool_execution", None)
                                req_call_id = str(getattr(te, "tool_call_id", "") or "") if te else ""
                                if req_call_id and req_call_id in emitted_approvals:
                                    continue
                                built = self._build_approval_from_requirement(
                                    req,
                                    conversation_id=conv_id,
                                    request_id=request_id,
                                    state=state,
                                )
                                if not built:
                                    continue
                                tc, approval_evt = built
                                emitted_approvals.add(tc.call_id)
                                all_tool_calls.append(tc)
                                if not approval_evt:
                                    yield {
                                        "type": "tool_result",
                                        "id": tc.call_id,
                                        "tool": tc.tool,
                                        "status": "failed",
                                        "error": tc.error,
                                    }
                                    continue
                                turn_state = "tool_calling"
                                yield {
                                    "type": "tool_call",
                                    "id": tc.call_id,
                                    "tool": tc.tool,
                                    "arguments": tc.arguments,
                                    "status": "pending",
                                }
                                yield approval_evt
                            continue

                        # 6. Error events
                        if isinstance(ev, (TeamRunErrorEvent, AgentRunErrorEvent)):
                            err_text = redact_secret(str(getattr(ev, "content", None) or "Model request failed"), api_key)
                            raise ModelResponseError(err_text)

                        # 7. Leader content stream tokens (keep member AgentRunContent internal)
                        if isinstance(ev, TeamRunContentEvent):
                            rc = getattr(ev, "reasoning_content", None)
                            if rc and thinking_enabled:
                                r_delta = str(rc)
                                full_thinking_parts.append(r_delta)
                                yield {"type": "thinking", "delta": r_delta}
                            delta = getattr(ev, "content", None)
                            if delta:
                                started_emitted = True
                                text_delta = str(delta)
                                full_text_parts.append(text_delta)
                                yield {"type": "token", "delta": text_delta}
                            continue

                        if isinstance(ev, AgentRunContentEvent):
                            rc = getattr(ev, "reasoning_content", None)
                            if rc and thinking_enabled:
                                r_delta = str(rc)
                                full_thinking_parts.append(r_delta)
                                yield {"type": "thinking", "delta": r_delta}
                            # Member content can arrive in many chunks; lifecycle events above
                            # provide stable status. Do not synthesize progress from content tokens.
                            continue

                        # 8. Final TeamRunOutput snapshot
                        if isinstance(ev, TeamRunOutput):
                            from agno.run.base import RunStatus
                            if getattr(ev, "status", None) == RunStatus.error:
                                err_text = redact_secret(
                                    str(getattr(ev, "content", None) or "Model request failed"),
                                    api_key,
                                )
                                raise ModelResponseError(err_text)
                            if getattr(ev, "is_paused", False):
                                turn_state = "tool_calling"
                            if not full_text_parts and getattr(ev, "content", None):
                                text_out = str(ev.content)
                                full_text_parts.append(text_out)
                                yield {"type": "token", "delta": text_out}
                            if not full_thinking_parts and thinking_enabled and getattr(ev, "reasoning_content", None):
                                r_out = str(ev.reasoning_content)
                                full_thinking_parts.append(r_out)
                                yield {"type": "thinking", "delta": r_out}
                            continue

                    # Any tracker records that were not emitted via events (defensive completeness)
                    for rec in tracker.records:
                        if rec.call_id not in emitted_tool_results:
                            all_tool_calls.append(rec)
                            emitted_tool_results.add(rec.call_id)
                            yield {
                                "type": "tool_result",
                                "id": rec.call_id,
                                "tool": rec.tool,
                                "status": rec.status,
                                "operation_id": rec.operation_id,
                                "job_id": rec.job_id,
                                "workspace_id": rec.workspace_id,
                                "asset_id": rec.asset_id,
                                "route_path": rec.route_path,
                                "thumbnail_url": rec.thumbnail_url,
                                "result_summary": rec.result_summary,
                                "error": rec.error,
                                "plan_steps": rec.plan_steps,
                                "workflow_id": rec.workflow_id,
                                "run_id": rec.run_id,
                                "workflow_definition": rec.workflow_definition,
                                "workflow_run": rec.workflow_run,
                            }
                    break
                except asyncio.CancelledError:
                    if active_team_run_id and team_ref is not None and hasattr(team_ref, "acancel_run"):
                        try:
                            await team_ref.acancel_run(active_team_run_id)
                        except Exception:
                            logger.warning(
                                "Failed to cancel interrupted Agno run %s",
                                active_team_run_id,
                                exc_info=True,
                            )
                    raise
                except Exception as exc:
                    if (
                        attempt == 0
                        and not started_emitted
                        and not full_text_parts
                        and agno_effort is not None
                        and self._effort_rejected_error(exc, hosted_config)
                    ):
                        self.metadata_client.mark_effort_unsupported(hosted_config)
                        agno_effort = None
                        continue
                    raise

        if not full_text_parts:
            fallback = self._fallback_summary(all_tool_calls, turn_state == "tool_calling")
            full_text_parts.append(fallback)
            yield {"type": "token", "delta": fallback}

        final_text = "".join(full_text_parts).strip()
        final_thinking = "".join(full_thinking_parts).strip() if thinking_enabled else ""
        self.conversation_manager.add_assistant_message(conv_id, final_text)

        coordinator_status = (
            "failed" if turn_state == "error"
            else "running" if turn_state == "tool_calling"
            else "completed"
        )
        yield {
            "type": "agent_activity",
            "agent_id": "formesh3d_orchestrator",
            "agent_name": "Coordinator",
            "status": coordinator_status,
            "task": (
                "Waiting for approval" if turn_state == "tool_calling"
                else "Final response prepared" if coordinator_status == "completed"
                else "Coordination failed"
            ),
        }

        yield {
            "type": "done",
            "conversation_id": conv_id,
            "message": final_text,
            "thinking": final_thinking,
            "state": turn_state,
            "tool_calls": [tc.model_dump() for tc in all_tool_calls],
        }

    async def execute_tool_calls(
        self,
        tool_calls: List[Dict[str, Any]],
        context: Optional[AgentContext],
        state: Optional[ConversationState] = None,
        approval_id: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> List[ToolCall]:
        """Direct approved-tool execution entrypoint used by /tool-approvals/{id}/execute."""
        results: List[ToolCall] = []
        for tc in tool_calls:
            tool_name = str(tc.get("name") or "")
            raw_args = tc.get("arguments") if isinstance(tc.get("arguments"), dict) else {}
            call_id = str(tc.get("id") or f"call_{uuid.uuid4().hex}")
            tool_call = ToolCall(
                call_id=call_id,
                tool=tool_name,
                arguments=raw_args,
                status="pending",
            )
            try:
                result = await self.tool_executor.execute(
                    tool_name,
                    raw_args,
                    context,
                    approval_id=approval_id,
                    conversation_id=getattr(state, "conversation_id", None),
                    request_id=request_id,
                )
                tool_call.status = "completed"
                tool_call.operation_id = extract_operation_id(result)
                populate_result_links(tool_call, result)
                if not tool_call.workspace_id and context and context.workspace_id:
                    tool_call.workspace_id = context.workspace_id
                tool_call.result_summary = summarize_tool_result(result)
            except Exception as exc:
                tool_call.status = "failed"
                tool_call.error = redact_secret(str(exc))
            results.append(tool_call)
        return results

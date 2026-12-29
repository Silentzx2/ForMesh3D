# Execution, Streaming, Approval & Recovery Flows

## 1. Streaming Chat Flow (`POST /api/v1/agent/chat/stream`)

```mermaid
sequenceDiagram
    participant UI as Frontend (useAgent)
    participant API as FastAPI /chat/stream
    participant DB as SQLite DB
    participant RT as AgnoAgentRuntime
    participant TEAM as Agno Team + Specialists
    participant TOOL as ToolExecutor -> Backend APIs

    UI->>API: POST /chat/stream {message, conversation_id, request_id, context, resend}
    API->>DB: acquire_agent_conversation_lease(conv_id, ttl=1800)
    API->>DB: load conversation + settings -> hydrate messages & workspace context
    API->>RT: stream_turn(request, state, hosted_config, effort)
    RT->>TEAM: team.arun(messages, stream=True, stream_events=True, yield_run_output=True)

    loop Agno Events
        TEAM-->>RT: TeamToolCallStarted (delegate_task_to_member)
        RT-->>UI: SSE {type: "activity", label: "Coordinating <Specialist>…"}
        TEAM-->>RT: ReasoningContentDeltaEvent
        RT-->>UI: SSE {type: "thinking", delta}
        TEAM-->>RT: ToolCallStartedEvent (domain tool)
        RT-->>UI: SSE {type: "tool_call", id, tool, arguments, status: "pending"}
        TEAM->>TOOL: execute validated Function(args)
        TOOL-->>TEAM: structured bounded JSON result
        TEAM-->>RT: ToolCallCompletedEvent / ToolCallErrorEvent
        RT-->>UI: SSE {type: "tool_result", id, tool, status, ...links}
        TEAM-->>RT: TeamRunContentEvent
        RT-->>UI: SSE {type: "token", delta}
    end

    RT-->>UI: SSE {type: "done", conversation_id, message, thinking, state, tool_calls}
    API->>DB: release_agent_conversation_lease(conv_id)
```

## 2. Destructive Approval Flow

1. A specialist or leader attempts `cancel_workflow_run(run_id=...)` where `Function.requires_confirmation=True`.
2. Agno pauses execution without invoking `entrypoint`, emitting `RunPausedEvent` / `TeamRunPausedEvent` with `requirements[i].tool_execution`.
3. `AgnoAgentRuntime` normalizes args, calls `db.create_agent_tool_approval(...)` (`ap_<32hex>`, 180s TTL), records a `ToolCall(status="pending", approval_id=...)`, and emits:
   `{"type": "approval_required", "id": call_id, "approval_id": ..., "conversation_id": ..., "workspace_id": ..., "tool": ..., "arguments": ..., "expires_at": ...}`
4. Stream completes with `state: "tool_calling"` and prompt guidance.
5. Frontend calls `POST /api/v1/agent/tool-approvals/{approval_id}/execute` or `/deny`.
6. `/execute` atomically consumes the SQLite approval and calls `ToolExecutor.execute(...)` directly.

## 3. Cancellation, Timeout & Error Recovery

- **Client Abort / Disconnect:** FastAPI cancels the SSE generator (`asyncio.CancelledError`), runtime cancels active run (`Agent.acancel_run` / task cancellation), `ToolExecutor` marks any in-flight `agent_tool_invocations` row as `failed`, and `finally` releases both `state.turn_lock` and the SQLite lease.
- **Wall-Clock & Iteration Bounds:** `Team(max_iterations=config.lifecycle.max_tool_rounds, tool_call_limit=max(12, max_tool_rounds * 3))` plus an overall `asyncio.wait_for` / deadline guard (`config.request_timeout_seconds * max(2, min(max_tool_rounds, 5))`).
- **Reasoning Parameter Compatibility:** If a provider rejects `reasoning_effort` (HTTP 400/404/422 mentioning `reasoning_effort` / `reasoning`), runtime caches `(base_url, model)` in `_reasoning_unsupported` and retries once without `reasoning_effort`.
- **Empty Final Response:** If the model produces no final leader text after tools or reasoning, runtime synthesizes a grounded factual summary from completed/failed `ToolCall` records or performs one bounded no-tools final-answer retry; never fabricates success.

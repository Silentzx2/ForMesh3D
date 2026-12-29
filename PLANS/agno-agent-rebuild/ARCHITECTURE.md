# System Architecture — Agno Agent Runtime in ForMesh3D

## Boundary Diagram

```mermaid
flowchart TD
    FE["Frontend (AgentPanel.tsx / useAgent.ts)"] -->|POST /api/v1/agent/chat/stream| API["FastAPI Router (backend/api/routers/agent.py)"]
    API -->|Lease + Hydrate History| DB["SQLite (DatabaseManager)"]
    API -->|Run Turn| RT["AgnoAgentRuntime (backend/services/agent/runtime.py)"]
    RT -->|Coordinates| TEAM["Agno Team (TeamMode.coordinate, OpenAIChat)"]
    TEAM -->|Delegates| GEN["Workflow & 3D Generation Agent"]
    TEAM -->|Delegates| OPT["Mesh Processing & Export Agent"]
    TEAM -->|Delegates| ANIM["Rigging & Animation Agent"]
    TEAM -->|Delegates| QA["QA & Inspection Agent"]
    GEN & OPT & ANIM & QA -->|Typed Function + Server Guard| EXEC["ToolExecutor (httpx -> 127.0.0.1:7842)"]
    EXEC -->|Workflows / LOD / Collision / Bake / Motion / System| SVC["ForMesh3D Routers & Scheduler"]
    GEN -.->|requires_confirmation=True| PAUSE["Agno RunPausedEvent -> SQLite Approval"]
    RT -->|Adapts Agno Events| SSE["SSE Stream (activity, thinking, token, tool_call, approval_required, tool_result, done)"]
    SSE --> FE
```

## Component Responsibilities

| Component | Module | Responsibility |
|---|---|---|
| FastAPI Router | `backend/api/routers/agent.py` | Auth (`verify_api_key`), input validation, SQLite conversation lease, DB hydration, SSE stream framing, approval endpoints, CRUD endpoints |
| Agno Runtime | `backend/services/agent/runtime.py` | Constructs `OpenAIChat` + `Team`, enforces turn timeouts/bounds, streams/collects `TeamRunOutput` / `RunOutputEvent`s, maps to `AgentChatResponse` and SSE events |
| Team & Specialists | `backend/services/agent/team_factory.py` | Builds Orchestrator `Team` and scoped specialist `Agent`s with prompt-injection-resistant instructions |
| Agno Tool Adapter | `backend/services/agent/agno_tools.py` | Builds per-turn `agno.tools.Function` wrappers with server-enforced `workspace_id`, idempotency, schema checks, and `requires_confirmation` |
| Tool Executor & Registry | `backend/services/agent/tool_registry.py`, `tool_executor.py` | Canonical schemas, normalization (`_normalize_definition`), durable `agent_tool_invocations` idempotency, SQLite approval consumption, local API calls |
| Model Metadata | `backend/services/agent/model_metadata.py` | SSRF-safe `/models` capability lookup (`contextSize`, `maxOutputTokens`, `supportsReasoning`) and secret redaction |
| Persistence | `backend/core/scheduler/database_manager.py` | Authoritative SQLite store for threads, revisions, leases, approvals, tool invocations, and settings |

## Persistence & Multi-Worker Safety

- Agno's in-memory `AgentSession` is **ephemeral per turn**; we hydrate `List[agno.models.message.Message]` directly from SQLite (`agent_conversations`) at the start of every turn (`_hydrate_conversation_messages`), preserving cross-worker consistency behind `agent_conversation_leases`.
- Tool idempotency (`agent_tool_invocations`) and one-time destructive approvals (`agent_tool_approvals`) stay in SQLite and execute inside `ToolExecutor.execute()`.
- `telemetry=False` is explicitly passed on every Agno `Agent` and `Team` so no external telemetry leaves the host.

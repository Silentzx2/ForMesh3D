# ForMesh3D Agno Agent Rebuild — Plan Overview

**Status:** Planning Complete — Ready for Implementation  
**Target Branch:** `feature/agno-agent-rebuild` (branched from `dev` at `6e279f8`)  
**Runtime Framework:** `agno==3.3.6` + `openai==3.76.1` (Python 3.10+ compatible)

## Scope

Replace ForMesh3D's hand-rolled Agent orchestration loop (`backend/services/agent/orchestrator.py`), custom chat-completions HTTP loop (`inference_client.py`), and manual SSE round loop (`backend/api/routers/agent.py`) with a production-ready **Agno `Team` (`TeamMode.coordinate`) + Specialist `Agent`s** architecture, while preserving:

1. All 13 FastAPI endpoints under `/api/v1/agent/*` and existing Pydantic contracts.
2. Exact frontend SSE wire protocol (`activity`, `thinking`, `token`, `tool_call`, `approval_required`, `tool_result`, `done`, `error`) consumed by `features/workspace/Agent/useAgent.ts` and `AgentPanel.tsx`.
3. Authoritative SQLite persistence in `backend/core/scheduler/database_manager.py` (`agent_conversations`, `agent_conversation_revisions`, `agent_conversation_leases`, `agent_tool_approvals`, `agent_tool_invocations`, `agent_settings`).
4. Existing ForMesh3D domain services (`workflows`, `mesh_lod`, `mesh_collision`, `mesh_bake`, `motion_generation`, `system`, `file_upload`, `agent_knowledge.db`).

## Document Index

| Document | Purpose |
|---|---|
| [PLAN.md](./PLAN.md) | Phased implementation plan, dependencies, rollout, rollback, and acceptance criteria |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | System boundaries, Agno runtime integration, SQLite persistence, and lifecycle |
| [AGENTS.md](./AGENTS.md) | Orchestrator `Team` and specialist `Agent` definitions and coordination rules |
| [TOOLS.md](./TOOLS.md) | Typed toolkits, domain service adapters, validation, approval, and security boundaries |
| [FLOWS.md](./FLOWS.md) | End-to-end chat, streaming, delegation, approval, cancellation, and recovery flows |
| [TESTING.md](./TESTING.md) | Unit, integration, security, and regression test strategy |
| [MIGRATION.md](./MIGRATION.md) | Old-to-new module mapping and safe removal checklist |

## Key Audit Findings from `dev` (`6e279f8`)

1. **Manual Orchestration & XML Parsing:** `orchestrator.py` (619 lines) and `agent.py` (`POST /chat/stream`, lines 388–666) duplicated a manual `for round_num in range(max_rounds)` loop, raw XML `<tool_call>` parsing, and duplicate SSE emission logic.
2. **Missing Specialist Separation & Domain Capabilities:** Only 10 workflow/discovery tools existed (`tool_registry.py`), leaving existing verified ForMesh3D capabilities (`LOD` at `/api/v1/lod`, `Collision` at `/api/v1/collision`, `Bake` at `/api/v1/bake`, `Motion` at `/api/v1/motion`, `Engine Export Inventory/Profiles` at `/api/v1/system/export/*`, `Job/Operation` inspection, and `agent_knowledge.db` FTS5 search) unreachable by the Agent.
3. **Lifespan Shutdown Gap:** `main_singleworker.py` and `main_multiworker.py` lazily initialized `app.state.agent_orchestrator` without closing its `httpx.AsyncClient` on shutdown.
4. **Transport Security:** `InferenceClient` checked SSRF before HTTP calls (`follow_redirects=False`); moving to Agno `OpenAIChat` must retain `follow_redirects=False` and SSRF-validated `base_url` via a custom `httpx.AsyncClient` factory, plus secret redaction on all errors.

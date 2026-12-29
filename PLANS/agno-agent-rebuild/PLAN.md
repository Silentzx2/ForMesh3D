# Implementation Plan — ForMesh3D Agno Agent Rebuild

## Dependencies & Pinning

Add to `requirements.txt`:
- `agno==3.3.6` (verified Apache-2.0, Python >=3.9, pydantic>=2, httpx>=0.28.1)
- `openai>=1.50.0` (required by `agno.models.openai.OpenAIChat`; installed `3.76.1`)

All existing pins in `requirements.txt` (`fastapi==0.162.5`, `pydantic>=2.11.7,<3.0.0`, `httpx==0.28.1`, `sqlalchemy==2.0.23`) remain compatible. Note: `agno==3.3.6` requests `httpx[http2]>=0.28.1` and `pydantic-settings>=2.1.0`, matching existing pins.

## Phased Execution

### Phase 1 — Core Agno Runtime, Model Factory & Security Guardrails
- Create `backend/services/agent/runtime.py` (`AgnoAgentRuntime`):
  - Builds SSRF-safe `OpenAIChat` model instances (`telemetry=False`, `follow_redirects=False` `httpx.AsyncClient`, bounded `timeout`, `max_retries=1`, `reasoning_effort` auto-fallback when unsupported by provider).
  - Builds context-window bounded `agno.models.message.Message` history from hydrated `ConversationState`.
  - Runs `Team.arun(..., stream=False)` for `POST /chat` and `Team.arun(..., stream=True, stream_events=True, yield_run_output=True)` for `POST /chat/stream`.
  - Maps Agno `RunOutputEvent` / `TeamRunOutputEvent` to the exact frontend SSE wire format (`activity`, `thinking`, `token`, `tool_call`, `approval_required`, `tool_result`, `done`, `error`).
  - Integrates `Agent.acancel_run` / task cancellation and wall-clock turn timeout (`max_wall_clock_seconds` from `agent.yaml` / bounded default).

### Phase 2 — Typed Tools, Domain Adapters & Authorization Boundary
- Refactor `backend/services/agent/tool_registry.py` and `backend/services/agent/tool_executor.py` + add `backend/services/agent/agno_tools.py`:
  - Wrap server-authorized tools as `agno.tools.Function` objects bound to an execution context (`conversation_id`, `request_id`, `AgentContext`, `ToolExecutor`, `pending_approvals`, `emitted_results`).
  - Enforce server-side `workspace_id` injection/verification, JSON-schema argument validation, idempotency (`agent_tool_invocations`), and size-bounded outputs (`max_tool_result_bytes`).
  - Mark destructive tools (`cancel_workflow_run`) with `requires_confirmation=True` so Agno pauses via `RunPausedEvent` before creating the SQLite `AgentToolApprovalModel` (`ap_<32hex>`).
  - Expose verified ForMesh3D service tools:
    - Planning & Knowledge: `update_plan`, `search_knowledge_docs` (`backend/data/agent_knowledge.db`).
    - Workspace & Jobs: `list_uploads`, `list_assets`, `get_workspace_state`, `get_job_status`, `get_operation_status`.
    - Workflows: `get_workflow_catalog`, `list_workflows`, `save_workflow`, `validate_workflow`, `run_workflow`, `get_workflow_run`, `cancel_workflow_run`.
    - Mesh Processing & Export: `check_lod_capability`, `generate_lods`, `check_collision_capability`, `generate_collision`, `check_bake_capability`, `bake_textures`, `get_export_profiles`, `check_export_inventory`.
    - Animation / Motion: `list_motion_checkpoints`, `list_motion_presets`, `generate_motion`.

### Phase 3 — Orchestrator Team & Specialist Agents
- Create `backend/services/agent/team_factory.py`:
  - Defines `Team(mode=TeamMode.coordinate, stream_member_events=True, telemetry=False, max_iterations=..., tool_call_limit=...)` with focused specialist `Agent` members:
    1. `workflow_generation_agent` (3D Generation & Workflow DAGs)
    2. `mesh_processing_agent` (LOD, Collision, Bake, Game Engine Export Readiness)
    3. `animation_agent` (Rigging & Motion Generation)
    4. `qa_inspection_agent` (Artifact Verification, Workspace Inspection & Docs Knowledge)
  - Team Leader owns `update_plan`, workspace discovery (`list_uploads`, `list_assets`, `get_workspace_state`), and cross-specialist coordination.
  - Tool sets are strictly scoped per specialist so no agent sees irrelevant tools.

### Phase 4 — Router Integration, Lifespan Cleanup & Legacy Removal
- Update `backend/api/routers/agent.py` to delegate `/chat`, `/chat/stream`, `/tool-approvals/{id}/execute`, and `/model-options` to `AgnoAgentRuntime`.
- Update `backend/api/main_singleworker.py` and `backend/api/main_multiworker.py` lifespan shutdown to close `app.state.agent_orchestrator`.
- Remove obsolete manual orchestration loop, XML `<tool_call>` parser, and duplicate `chat_completion` / `chat_completion_stream` methods from `orchestrator.py` and `inference_client.py` (retaining clean `ModelMetadataClient` for `/models` capability lookup).

### Phase 5 — Verification, Security & Regression Tests + Docs Sync
- Add unit, integration, security, and regression tests in `backend/tests/test_agno_agent_*.py` using deterministic mock Agno `Model` / `httpx` transports and isolated temporary SQLite databases.
- Run `pytest`, `python -m compileall`, `flake8`/`mypy` (where applicable), and `bun run tsc --noEmit`.
- Update `Docs/ARCHITECTURE.md`, `Docs/MEMORY.md`, `Docs/CHANGELOG.md`, and `Docs/api-documentation.md` (if needed).

## Rollout & Rollback Plan

- **Rollout:** Isolated on `feature/agno-agent-rebuild`. Zero DB schema migrations required (`agent_conversations`, `agent_tool_approvals`, `agent_tool_invocations`, `agent_settings` remain identical).
- **Rollback:** Reverting the branch or switching `agent.router` back restores prior behavior without DB downgrade because SQLite table schemas are unchanged.

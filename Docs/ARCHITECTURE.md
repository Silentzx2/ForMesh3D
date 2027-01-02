# Architecture

> This document describes the checked-in implementation. The code, model manifest, and live OpenAPI schema remain authoritative.

## 1. System map

| Layer | Canonical source | Responsibility |
|---|---|---|
| Studio UI | `app/`, `features/workspace/`, `components/` | Next.js application, workspace panels, viewport, and user interaction. |
| Frontend API | `services/apiClient.ts`, `features/workspace/lib/api.ts` | Typed requests to the same-origin FastAPI proxy. |
| API | `backend/api/main_singleworker.py`, `main_multiworker.py`, `backend/api/routers/` | Request validation, authentication dependencies, route handling, and serialization. |
| Model catalog | `backend/config/models.yaml`, `backend/config/models/*.yaml` | Model registration, capabilities, resource metadata, and parameter schemas. |
| Scheduler | `backend/core/scheduler/` | Job and operation lifecycle, resource planning, worker dispatch, and persistence coordination. |
| Model adapters | `backend/adapters/` | Model-specific input preparation, upstream calls, and output handling. |
| LOD service | `backend/services/lod_service.py`, `backend/services/lod_engine.mjs` | CPU static-mesh LOD generation (`meshoptimizer` + `@gltf-transform` / `pymeshlab`) and deviation QA. |
| Collision service | `backend/services/collision_service.py`, `backend/adapters/collision/` | CPU static-mesh collision generation (`coacd==1.0.14`, single hull, enclosing primitive proxies), subprocess cancel isolation, and structural/approximation QA. |
| Bake service | `backend/services/bake_service.py`, `backend/services/blender_scripts/bake_cycles.py`, `backend/adapters/bake/` | CPU high-to-low Blender Cycles texture baking, ORM packing, GLB material binding, and retained bake artifacts. |
| Engine export | `backend/services/engine_export_service.py`, `backend/services/engine_gltf_package.mjs`, `backend/services/blender_scripts/export_engine_fbx.py` | Packages visual meshes, LODs, collision geometry, and baked maps for Unreal 5, Unity, Godot 4, and Generic glTF using temporary export copies. |
| Upstream loader | `backend/core/utils/upstream.py` | Resolve pinned third-party source and local checkpoints. |
| Model patches | `patcher/` | GPU diagnostics and model-scoped compatibility patches. |
| Persistence | `backend/core/scheduler/database_manager.py`, `database_models.py`, `backend/storage/` | SQLite state and workspace files. |
| Motion | `backend/services/motion_clips.py`, `backend/motion_presets/` | Motion clip validation, normalization, bundled presets, and user clip storage. |
| Workflows | `backend/services/workflows.py`, `features/workspace/Workflows/` | Workflow schema, DAG validation, revisions, and scheduler-backed runs. |
| Agent UI | `features/workspace/Agent/AgentPanel.tsx`, `AgentSettingsModal.tsx`, `useAgent.ts`, `components/agents/` | `/workspace/agent` and `/c/<conversation_id>` chat pages: SQLite threads, SSE streaming, reasoning control, paired image+mesh attachments, upload picker, dynamic options, approval reconciliation, context meter, execution timeline, and status-linked workflow canvas. Resource management stays outside the Agent Workspace canvas; no memory inspector is provided. |
| Agent service | `backend/api/routers/agent.py`, `backend/services/agent/`, `backend/config/agent.yaml` | Agno (`agno==3.3.6`) `TeamMode.coordinate` orchestrator (`AgnoAgentRuntime`) + 4 specialists using hosted `OpenAIChat` (`AGENT_API_KEY` server-side), SQLite `agent_settings`, `ModelMetadataClient`, 25 verified `Function` tools, idempotency, `RunPausedEvent` destructive approvals, cross-worker leases, and SSE streaming. |
| Agent knowledge retrieval | `backend/data/build_knowledge.py`, `backend/services/agent/tool_executor.py` | Read-only SQLite FTS5 (`?mode=ro`) index + Markdown fallback (`search_knowledge_docs`) over `README.md`, `Docs/ARCHITECTURE.md`, and `Docs/api-documentation.md` chunks ranked with BM25. |

## 2. Installation and runtime

`bash scripts/setup.sh` selects the base dependency mode. Use `--cpu` for CPU PyTorch or `--cuda` for the model stack. Installation mode is explicit and is not inferred from `nvidia-smi`.

The CUDA path targets Python 3.10, PyTorch 2.6.0, and CUDA 12.4. A physical GPU is not required to install CUDA packages. A compatible host driver and GPU are required for inference. Docker's CUDA development image provides `nvcc` during image construction.

The setup script pins Node.js 24.21.0, npm 11.19.0, and Bun 1.4.2. The frontend uses Next.js 16.3.8 and React 19.3.0.

### Service topology

| Service | Default address | Ownership |
|---|---|---|
| Next.js Studio | `127.0.0.1:3000` in native startup | Browser UI and same-origin API proxy. |
| FastAPI | `127.0.0.1:7842` in native startup | API, model catalog, upload routes, and job/workflow APIs. |
| Redis | `127.0.0.1:6379` | Queue and shared coordination in multi-worker mode. |
| MCP internal listener | `127.0.0.1:8765` by default | Private MCP transport; Next.js exposes the Studio `/mcp` route; personal Bearer token required. |

The Docker Compose file maps only the Studio to host loopback on port 3000. MCP listens on container loopback port 8765 and is reverse-proxied by Next.js; FastAPI port 7842 is also unpublished. Point Cloudflare Tunnel or another reverse proxy only at the Studio. The container sets `NEXT_HOST=0.0.0.0` so the host mapping can reach Next.js.

### Runtime modes

| Mode | Entrypoint | Queue and worker topology |
|---|---|---|
| Single-worker | `backend/api/main_singleworker.py` | API process owns the scheduler lifecycle. |
| Multi-worker | `backend/api/main_multiworker.py` | API workers use Redis-backed queue coordination with a separate scheduler/worker service. |

Both FastAPI entrypoints mount the system router under `/api/v1/system` and keep direct `/api/v1` system aliases for compatibility. Feature routers are mounted below `/api/v1`.

## 3. Request and execution flow

~~~mermaid
flowchart TD
    UI["Workspace UI"] --> API["FastAPI router"]
    API --> VALIDATE["Validate request and resolve input asset"]
    VALIDATE --> DB["Create SQLite operation or job"]
    DB --> QUEUE["Queue and scheduler"]
    QUEUE --> PLAN["Resource plan and worker selection"]
    PLAN --> FACTORY["Model factory"]
    FACTORY --> ADAPTER["Model adapter"]
    ADAPTER --> PATCH["Optional model-scoped patch"]
    PATCH --> PIPELINE["Upstream pipeline and checkpoint"]
    PIPELINE --> RESULT["Output artifact"]
    RESULT --> FILES["Workspace storage"]
    FILES --> DB
    DB --> POLL["Status API"]
    POLL --> UI
    FILES --> DOWNLOAD["Verified download route"]
    DOWNLOAD --> UI
~~~

The frontend may track a local task identifier for presentation, but backend job and operation identifiers own execution state. A UI route or browser cache is not proof that an asset exists.

## 4. Model registration and parameters

`backend/config/models.yaml` is the sole model registry. Each model entry references one parameter schema in `backend/config/models/<model_id>.yaml`. The manifest owns model IDs, adapter import targets, feature grouping, enablement, supported formats, capabilities, resource requirements, weight-readiness metadata, and optional feature defaults.

Each model parameter YAML owns a single `parameters` mapping. An entry defines its type, default, bounds/options, ownership, adapter path, and UI widget/visibility metadata. The backend derives runtime defaults and UI metadata from that schema. Do not maintain parallel parameter registries in Python or TypeScript.

Feature routers, workflow validation, and scheduler workers validate explicit parameters against the selected model schema. Invalid types, unknown keys, null values, out-of-range values, and invalid options fail before inference. Omitted parameters use YAML defaults; adapter fallbacks are last in precedence.

Model enablement does not prove runtime readiness. Checkpoint presence, CUDA/runtime compatibility, and inference validation remain separate conditions. Models marked unstable must be treated as unstable even when registered.

## 5. Scheduler and adapter boundaries

The scheduler owns device placement, VRAM admission, multi-GPU planning, CPU offload, and worker lifecycle. An adapter must not override a valid resource plan.

Adapters under `backend/adapters/` should remain thin. They resolve checkpoints, enter the pinned upstream source context, call the upstream pipeline, and publish results through the workspace lifecycle. Model-specific compatibility patches live under `patcher/<model-name>/` and run only in that model's worker.

Modern GPUs with `sm >= 80` retain their native upstream path. Hardware-specific fallbacks must be capability-gated and must not leak into sibling adapters.

## 6. Workspace identity and persistence

SQLite is authoritative for workspace, asset, operation, and job state.

- `WorkspaceModel` owns workspace identity and active/source asset references.
- `AssetModel` records workspace ownership, source and operation lineage, relative path, size, SHA-256, and optional thumbnail.
- `OperationModel` records operation type, execution and persistence status, progress, input/parent lineage, settings, result, and error.
- `JobModel` records scheduler job inputs, state, and result.
- Workflow models persist definitions, immutable revisions, runs, and node attempts.

Workspace files live beneath backend-managed storage roots. Metadata JSON files are projections and never supersede database records. API responses expose stable IDs and verified download/thumbnail routes, not client-selected filesystem paths.

Execution and persistence are separate states. A completed inference can still have a persistence failure. Successful outputs are retained under the workspace. There is no user-controlled Keep/Discard mesh preview lifecycle.

### Uploads, archives, and deletion

Image and mesh upload routes validate file types and byte limits. The direct-upload ticket flow issues a short-lived, single-use token; the actual upload handler verifies the received byte count and SHA-256 digest.

Workspace archives are generated from selected persisted categories. The export path verifies the SQLite workspace record, enforces category and size/file-count limits, rejects hardlinks, skips symlinks, and uses no-follow file access.

Workspace and derived-asset deletion is permanent. Deletes serialize with workspace writes and active-operation checks. The file/DB operation uses staging and rollback so a failed database commit can restore files. There is no trash, restore, or purge subsystem.

The ZIP/NPZ and TAR extraction helpers in `backend/core/utils/archive_utils.py` validate paths and member types and apply file-count and uncompressed-size limits. Motion clip NPZ import is the current consumer; workspace archive import is not a product route.

### Operation state

~~~mermaid
stateDiagram-v2
    [*] --> queued
    queued --> processing
    queued --> failed
    queued --> cancelled
    processing --> completed
    processing --> failed
    processing --> interrupted
    processing --> cancelled
    completed --> [*]
    failed --> [*]
    interrupted --> [*]
    cancelled --> [*]
~~~

Terminal execution states do not transition back to processing. A retry creates a new operation with its own identity and lineage.

## 7. Workspace UI and viewport

Workspace state is divided into focused contexts in `features/workspace/store/workspaceSlices.ts`, provided by `WorkspaceContext.tsx`. The seven slices cover viewport, tool, assets, system, execution, generation settings, and generation actions. The legacy `useWorkspace()` selector remains for compatibility.

The viewport is browser-side Three.js. It loads canonical mesh assets and does not persist a viewer-only compressed preview as the canonical output. Draco decoder assets are served locally from `public/draco/`. Rig Mode owns browser-side bones, roles, binding, and retargeting; its state is separate from workspace file persistence.

`WorkspaceShell.tsx` keeps one `MeshViewer` mounted across workspace routes and passes `paused` while another full-page view covers the stage; pausing cancels pending render frames and hiding uses `inert`/`visibility` rather than unmounting WebGL resources. The active tool panel, right inspector, and Agent view are kept mounted when hidden; dynamic route/panel chunks are preloaded after first paint.

### Agent backend and knowledge index

`backend/api/routers/agent.py` and `backend/services/agent/` run on **Agno** (`agno==3.3.6`) with `Team(mode=TeamMode.coordinate)` and 4 specialist `Agent`s (`workflow_generation`, `mesh_optimization`, `animation_specialist`, `qa_inspector`) calling only a hosted OpenAI-compatible HTTPS API via `OpenAIChat` (no local runtime). `AGENT_API_KEY` is synced write-only into server `.env` (`0o600`, read authoritatively across workers and cleared automatically if `apiBaseUrl` changes without a new key), while endpoint URL, model ID, persona, custom instructions, and reasoning effort persist in SQLite `agent_settings` via explicit Save.

- **Model metadata & context:** `POST /api/v1/agent/models` and `GET /api/v1/agent/model-options` (`ModelMetadataClient`) discover available models and resolve/cache context window, output limits, reasoning support, and model-specific effort choices from provider `/models` metadata (no model-name heuristics or sampling parameters; saved keys are never sent to an unsaved endpoint). History is truncated per turn to fit the context window, and rejected `reasoning_effort` falls back automatically without retry leaks.
- **Streaming & multi-agent orchestration:** `POST /api/v1/agent/chat/stream` translates Agno team/specialist/tool/pause events into SSE (`activity`, `agent_activity`, `thinking`, `token`, `tool_call`, `tool_result`, `approval_required`, `done`, `error`). Member lifecycle and member-tool events are normalized into safe agent status/task summaries for the workspace activity view; member reasoning is not exposed. The stream executes up to 25 server-authorized `Function` tools via `ToolExecutor`, isolates member reasoning from final leader tokens, enforces `max_wall_clock_seconds` cancellation cleanup, closes pooled `httpx` clients in lifespan `aclose()`, and reconstructs tool/attachment history from SQLite.
- **Workflow tool contract:** Agent `save_workflow`, `validate_workflow`, and `run_workflow` normalize model-emitted definitions into the same `WorkflowDefinitionV1` shape used by `backend/services/workflows.py`: `format`, `schema_version`, `metadata`, typed `nodes` (`id`, `type`, `node_version`, `position`, `parameters`, `input_bindings`), and `edges` with nested `source`/`target` endpoints. The normalizer accepts legacy node/edge aliases, moves `model_id`/`model_parameters` into `parameters`, maps legacy `inputs` to `input_bindings`, binds active workspace image (`file_id`) or mesh (`asset_id`) context onto unbound input nodes, compacts `get_workflow_catalog` under the 16 KiB tool-output budget, and parses top-level `attempts` from `/api/v1/workflows/runs/{run_id}`. The Agent Workflow canvas reads canonical node types and nested edge endpoints; backend workflow validation remains authoritative.
- **Concurrency & safety:** Turns, compaction, deletion, approvals, and saves use SQLite cross-worker leases with transcript reload and optimistic revisions. Each streamed chunk runs under `asyncio.wait_for` using the remaining `max_wall_clock_seconds` budget, mutating tools use per-message request IDs for durable at-most-once execution, and destructive actions (`cancel_workflow_run`) pause via Agno `RunPausedEvent` for a short-lived, exact-argument approval consumed atomically once.
- **Threads & docs:** `/conversations` CRUD persists threads in `agent_conversations`. Setup builds `backend/data/agent_knowledge.db` (read-only SQLite FTS5 `?mode=ro` + BM25, with Markdown fallback) from maintained documentation (`README.md`, `Docs/ARCHITECTURE.md`, `Docs/api-documentation.md`, `Docs/PRD.md`, `Docs/DESIGN.md`, `Docs/DECISIONS.md`, `Docs/MEMORY.md`) for `search_knowledge_docs`.

#### Agno multi-agent architecture flowchart

```mermaid
flowchart TD
    UI["Studio Agent UI (AgentPanel / useAgent)"] -->|"POST /api/v1/agent/chat/stream (SSE)"| Router["Agent Router (backend/api/routers/agent.py)"]
    Router -->|"Acquire lease & hydrate history"| SQLite[("SQLite DB (conversations, leases, approvals, invocations, settings)")]
    Router -->|"Resolved hosted config & effort"| Runtime["AgnoAgentRuntime (runtime.py)"]
    Runtime -->|"OpenAIChat (AGENT_API_KEY + SSRF check)"| Leader["Team Leader (TeamMode.coordinate, team_factory.py)"]

    Leader -->|"leader tools"| LT["update_plan / list_uploads / list_assets / get_workspace_state / search_knowledge_docs"]
    Leader -->|"delegate_task_to_member"| WF["Workflow & 3D Gen Specialist"]
    Leader -->|"delegate_task_to_member"| MO["Mesh Optimization & Export Specialist"]
    Leader -->|"delegate_task_to_member"| AN["Rigging & Animation Specialist"]
    Leader -->|"delegate_task_to_member"| QA["QA & Workspace Inspection Specialist"]

    WF & MO & AN & QA -->|"25 scoped Functions (agno_tools.py)"| Exec["ToolExecutor (tool_executor.py)"]
    Exec -->|"Requires workspace + schema match"| API["Internal FastAPI Routers (/workflows, /lod, /collision, /bake, /motion, /system, /file-upload)"]
    Exec -->|"Read-only FTS5 ?mode=ro"| FTS[("agent_knowledge.db / Docs fallback")]
    API -->|"JobRequest / Operation"| Sched["Scheduler / Multiprocess GPU Workers"]

    Exec -.->|"requires_confirmation=True (cancel_workflow_run)"| Pause["RunPausedEvent -> agent_tool_approvals"]
    Pause -->|"SSE approval_required"| UI
```

#### 3D generation and destructive approval flow

```mermaid
sequenceDiagram
    actor User
    participant UI as "AgentPanel / useAgent"
    participant API as "agent.py + AgnoAgentRuntime"
    participant Team as "Agno Team + Specialists"
    participant Exec as "ToolExecutor + Backend Routers"
    participant DB as "SQLite + Scheduler"

    User->>UI: "Generate 3D mesh from uploaded image"
    UI->>API: "POST /api/v1/agent/chat/stream"
    API->>DB: "Acquire lease + hydrate transcript"
    API->>Team: "team.arun(stream=True, wait_for wall-clock deadline)"
    Team->>Exec: "list_uploads(workspace_id) + get_workflow_catalog()"
    Exec-->>Team: "Scoped workspace files + ready models"
    Team->>Exec: "validate_workflow + save_workflow + run_workflow"
    Exec->>DB: "Validate DAG, enqueue operation & scheduler job"
    Exec-->>Team: "run_id + attempts (queued/running)"
    Team-->>API: "TeamRunContentEvent tokens (member reasoning isolated)"
    API-->>UI: "SSE activity / tool_call / tool_result / token / done"
    API->>DB: "Release conversation lease"

    Note over User,DB: "Destructive action (example: cancel_workflow_run)"
    Team-->>API: "RunPausedEvent (requirements)"
    API->>DB: "Create pending one-time approval (ap_...)"
    API-->>UI: "SSE approval_required + done (state=tool_calling)"
    User->>UI: "Click Approve"
    UI->>API: "POST /api/v1/agent/tool-approvals/{id}/execute"
    API->>DB: "Consume exact-arg approval atomically"
    API->>Exec: "POST /api/v1/workflows/runs/{run_id}/cancel"
```

The Node Workflow Editor uses React Flow and `formesh3d.workflow` v1 JSON. It validates DAGs before submission, persists saved definitions, revisions, and runs in SQLite, and dispatches nodes sequentially through the existing scheduler. The UI supports draft recovery, adaptive polling, connection validation, layout, cancellation, and run inspection.

## 8. MCP integration

The MCP implementation lives in `mcp/formesh-mcp/src/`. It uses FastMCP Streamable HTTP and one personal Bearer token. Token generation and rotation are managed from the Studio header Connect control; the verifier reloads the managed environment file on each authentication attempt. The MCP token is separate from the optional backend `P3D_API_KEY`.

Both FastAPI entrypoints build and mount the MCP app at `/mcp` when `FORMESH_MCP_ENABLED=true`. In addition, `scripts/start.sh` launches a separately supervised MCP process bound to `127.0.0.1:FORMESH_MCP_PORT` (default 8765). Next.js proxies public `/mcp` requests and the `/mcp/*` transfer routes to that internal listener; do not expose the internal port.

The registered tools are an allowlisted interface to existing backend routes. They do not own inference, GPU placement, SQLite, or workspace files. Seven mesh composite tools submit validated asynchronous workflow runs; motion, LOD, collision, and texture bake submissions return a scheduler job ID and operation ID. Profile/capability, persisted history, bake candidate, and engine export inventory tools map to existing discovery routes; baked map and engine package tools return authenticated relative streaming routes rather than binary payloads.

Asset upload tools can read a path visible to the MCP process. Public Studio transfer routes are `POST /mcp/upload`, `GET /mcp/api/v1/file-upload/download/{file_id}`, `GET /mcp/api/v1/bake/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}`, and `GET /mcp/api/v1/system/workspaces/{workspace_id}/export-package`. Next.js strips the `/mcp` prefix before forwarding to the internal MCP service. All paths use the same token validation. A compatible client bridge can save downloads to disk; chunking is client-side behavior. Thumbnail results remain small Base64 payloads, capped at 5 MiB. Format conversion is not part of the MCP download tool.

Host/Origin wildcard mode is not authentication. The personal Bearer token remains required for every MCP protocol request. Public use requires TLS through a trusted reverse proxy.

## 9. Non-goals and source precedence

The following are not current product contracts:

- Server-side WebSocket or WebRTC mesh streaming.
- A separate Admin dashboard for database, queue, or cache management.
- Script-engine fallback for AI tools.
- Browser-owned authority for workspace, asset, job, or operation persistence.

When a document disagrees with the code, verify the relevant router, manifest, adapter, startup path, and tests. Use the live OpenAPI schema for exact HTTP request and response contracts.


## Agent interaction surfaces

The Agent chat renders an execution timeline from recorded reasoning presence, plan steps, tool-call states, background operation/job identifiers, and the assistant message lifecycle. It does not fabricate QA phases or progress: background execution remains authoritative through the operation/job status endpoints.

The Agent Workspace is a workflow canvas. Live node states are derived from workflow run records, with a compact completion/running/queued/failed summary. It is not a resource-management surface. Generated operation and job results distinguish execution state from output persistence and display returned artifact IDs and warnings. Tool details remain expandable and keyboard accessible.

No memory inspector, memory-management controls, or memory feature is part of this UX change.


Workflow execution visualization highlights the incoming edge of each backend-reported running node with an animated directional dash, pulses the active node card, marks completed/failed nodes and edges distinctly, and labels the current running node. State is derived from the latest per-node attempt number returned by the workflow run API; the UI does not simulate node transitions. SVG edge motion and node pulse respect reduced-motion preferences.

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
| Collision service | `backend/services/collision_service.py`, `backend/adapters/collision/` | CPU static-mesh collision generation (`coacd==1.0.14`, single hull, enclosing primitive proxies), subprocess cancel isolation, and structural/approximation QA. |\n| Bake service | `backend/services/bake_service.py`, `backend/services/blender_scripts/bake_cycles.py`, `backend/adapters/bake/` | CPU high-to-low Blender Cycles texture baking, ORM packing, GLB material binding, and retained bake artifacts. |\n| Engine export | `backend/services/engine_export_service.py`, `backend/services/engine_gltf_package.mjs`, `backend/services/blender_scripts/export_engine_fbx.py` | Packages visual meshes, LODs, collision geometry, and baked maps for Unreal 5, Unity, Godot 4, and Generic glTF using temporary export copies. |
| Upstream loader | `backend/core/utils/upstream.py` | Resolve pinned third-party source and local checkpoints. |
| Model patches | `patcher/` | GPU diagnostics and model-scoped compatibility patches. |
| Persistence | `backend/core/scheduler/database_manager.py`, `database_models.py`, `backend/storage/` | SQLite state and workspace files. |
| Motion | `backend/services/motion_clips.py`, `backend/motion_presets/` | Motion clip validation, normalization, bundled presets, and user clip storage. |
| Workflows | `backend/services/workflows.py`, `features/workspace/Workflows/` | Workflow schema, DAG validation, revisions, and scheduler-backed runs. |
| Agent UI | `features/workspace/Agent/AgentPanel.tsx`, `AgentSettingsModal.tsx`, `useAgent.ts`, `components/agents/` | `/workspace/agent` and `/c/<conversation_id>` chat pages: SQLite-backed thread history, explicit load/stream states, SSE streaming chat, reasoning output/effort control, one image plus one mesh per turn, existing workspace upload picker with same-workspace validation, recoverable dynamic options, one-time destructive approval reconciliation, truthful failed/cancelled activity, persisted operation/job terminal states, dynamic context meter, and explicit-Save Agent Settings. |
| Agent service | `backend/api/routers/agent.py`, `backend/services/agent/`, `backend/config/agent.yaml` | Hosted OpenAI-compatible HTTPS chat client with server-side `AGENT_API_KEY`, SQLite `agent_settings`, cached provider model metadata, bounded tool loop, durable per-message mutating-tool idempotency, server-enforced one-time destructive approvals plus `GET /tool-approvals/{approval_id}` reconciliation, cross-worker conversation leases, optimistic revisions, and SSE streaming. Conversation, approval, invocation, lease, and revision state persist in SQLite. |
| Agent knowledge retrieval | `backend/data/build_knowledge.py`, `backend/services/agent/tool_executor.py` | Setup-generated SQLite FTS5 index of exactly `README.md`, `Docs/ARCHITECTURE.md`, and `Docs/api-documentation.md`; complete source text is retained and searched through heading-aware chunks ranked with BM25. |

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

The Agent page (`/workspace/agent`) and chat URL (`/c/<conversation_id>`) are backed by `backend/api/routers/agent.py` and `backend/services/agent/`, which call a hosted OpenAI-compatible HTTPS chat-completions API only (no local inference runtime). The API key comes from server `.env` (`AGENT_API_KEY`) and is never sent to the browser; endpoint URL, model ID, persona, custom instructions, and reasoning effort persist in SQLite `agent_settings` and are updated only through explicit Save. `GET /api/v1/agent/model-options` resolves context window, max output tokens, reasoning support, and effort choices from the provider `/models` metadata and caches successful lookups; no model-name heuristics or sampling parameters are used. `POST /api/v1/agent/chat/stream` emits Server-Sent Events (`activity`/`thinking`/`token`/`tool_call`/`tool_result`/`approval_required`/`done`/`error`), preserves OpenAI-compatible assistant tool-call messages and matching `tool_call_id` results, executes tools in a bounded multi-round loop with per-round tool filtering, enforces the hosted model's context window by truncating history, retries once with a final-answer nudge when a response contains only reasoning/no content, and restores persisted text, attachment context, and completed tool history from SQLite. Conversation turns, compaction, deletion, approval execution, and conversation saves use SQLite-backed cross-worker leases; every new turn reloads the latest SQLite transcript, and optimistic revision checks reject stale snapshots. Mutating tool invocations use a stable per-user-message request ID and durable at-most-once records; accepted workspace operations retain their existing SQLite active-operation deduplication. Destructive actions require a short-lived, exact-argument approval record consumed atomically once. `/conversations` CRUD routes persist thread summaries and UI messages in `agent_conversations` (delete removes both the DB row and the worker-local conversation). `/chat`, `/health`, `/settings`, `/model-options`, and `/conversations/{id}/compact` share the same orchestrator/client. Setup builds `backend/data/agent_knowledge.db` from the three canonical Markdown sources. The database is a generated local artifact; search reads it without rescanning files on each request. `search_project_docs` uses FTS5 prefix matching, all-term matching with an any-term fallback, and BM25 ranking. It does not index source code, notes, images, or other documentation.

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

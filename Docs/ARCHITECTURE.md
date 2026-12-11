# Architecture

> **Scope:** Current `security-fix` branch and the S1–S3 security baseline. This document describes implemented ownership and runtime flow, not proposed architecture.

## 1. System map

The canonical workspace directory is derived from the workspace ID in job inputs; only legacy jobs without a workspace ID fall back to their job ID.


| Layer | Source | Responsibility |
|---|---|---|
| Studio UI | app/, features/workspace/, components/ | Next.js/React application, workspace navigation, panels, viewport, and user interaction. |
| Frontend API | services/apiClient.ts, features/workspace/lib/api.ts | Typed HTTP requests to FastAPI. |
| API | backend/api/main_singleworker.py, main_multiworker.py, backend/api/routers/ | Request validation, authentication hooks, route handling, and response serialization. |
| Model manifest | backend/config/models.yaml, backend/config/models/*.yaml | Model IDs, enablement, resource requirements, input/output formats, capabilities, and per-model parameter schemas. |
| Model factory | backend/core/scheduler/model_factory.py | Resolves model IDs to adapter classes (no parameter defaults or schema policy). |
| Scheduler and queue | backend/core/scheduler/ | Operation/job lifecycle, resource planning, worker dispatch, and persistence. |
| Adapters | backend/adapters/ | Model-specific input preparation, upstream invocation, and output handling. |
| Upstream loader | backend/core/utils/upstream.py | Resolve pinned third-party source and local checkpoints; load upstream code in the intended environment. |
| Model patches | patcher/ | GPU Doctor and model-scoped compatibility patches. |
| Persistence | backend/core/scheduler/database_manager.py, database_models.py, backend/storage/ | SQLite workspace/asset/operation/job state and workspace files. |
| Motion service | backend/services/motion_clips.py, backend/motion_presets/ | Safe motion archive parsing, normalized clips, bundled presets, and user preset persistence. |
| Workflow service | backend/services/workflows.py, features/workspace/Workflows/ | `formesh3d.workflow` v1 schemas, `models.yaml`-backed node catalog with synthesized capability parameters & terminal `output_mesh` sink, `graphlib.TopologicalSorter` DAG validation, and sequential scheduler-backed run orchestration. |

## 2. Installation and runtime boundary

Installation mode is explicit and deterministic: `bash scripts/setup.sh` selects `base` (core application dependencies, no PyTorch), `--cpu` selects CPU PyTorch, and `--cuda` selects the pinned PyTorch 2.6.0/cu124 model stack. Setup mode never derives from `nvidia-smi`; GPU detection remains a runtime concern in `scripts/start.sh` and worker/runtime code. CUDA installation requires the CUDA 12.4 development toolkit (`nvcc`) but does not require a physical GPU. Docker's CUDA devel image provides the toolkit during build; the host NVIDIA driver and Docker GPU passthrough are required only when the container runs inference.

The CUDA installer downloads the repository's `Wheels` release and installs the selected local wheels for the pinned PyTorch 2.6.0/cu124 runtime. The selected release wheels cover `flash-attn`, `diso`, `nvdiffrast`, `nvdiffrec-render`, `cumesh`, `o-voxel`, `custom-rasterizer`, `diff-gaussian-rasterization`, `pytorch3d`, `torch-scatter`, `spconv-cu124`, `torchsparse`, `texture_baker`, `uv_unwrapper`, and `pyfqmr-triflow`; `torchmcubes`, `udf_ext`, `ardy`, and Hunyuan's mesh-painter wheel are optional. Setup verifies `texture_baker` CUDA dispatch registrations and `uv_unwrapper` import. If prebuilt wheels fail to match a host's CUDA/PyTorch environment, `scripts/build.sh` provides a manual (never auto-invoked) source-build fallback. `utils3d` is pure Python and installed from its pinned Git commit. `flex_gemm` uses the application's existing fallback; `natten` remains optional and is not fetched from an unverified binary URL. The release also contains `cubvh` and `fpsample`, but the root installer does not select them because their consumers cannot be verified without the omitted third-party submodule. A full audit of third-party package consumers requires the populated `backend/thirdparty` submodule; source ZIPs that omit it cannot establish unused-wheel consumers or validate their model imports.

## 3. High-level request flow

~~~mermaid
flowchart TD
    BROWSER["Workspace UI"] --> HTTP["API client"]
    HTTP --> ROUTER["FastAPI router"]
    ROUTER --> VALIDATE["Validate request and resolve workspace"]
    VALIDATE --> DB["Create or update SQLite operation/job"]
    DB --> QUEUE["Queue and scheduler"]
    QUEUE --> PLAN["Resource plan and worker selection"]
    PLAN --> FACTORY["ModelFactory"]
    FACTORY --> ADAPTER["Selected adapter"]
    ADAPTER --> PATCH["Optional model-scoped patch"]
    PATCH --> PIPELINE["Upstream pipeline + checkpoint"]
    PIPELINE --> RESULT["Output artifact"]
    RESULT --> FILES["Workspace storage"]
    FILES --> DB
    DB --> POLL["Status endpoint"]
    FILES --> DOWNLOAD["Verified asset/download route"]
    POLL --> BROWSER
    DOWNLOAD --> BROWSER
~~~

The frontend submits a request and tracks its backend identity. The backend owns execution state and persistent asset records. A browser route or local UI state is not the source of truth for whether an operation completed or an asset exists.

## 4. Runtime modes

| Mode | Entrypoint | Queue / worker topology |
|---|---|---|
| Single-worker | backend/api/main_singleworker.py | API process owns the single-worker scheduler lifecycle. |
| Multi-worker | backend/api/main_multiworker.py | API processes use Redis-backed queue coordination; a separate scheduler/worker service consumes jobs. |

Both entrypoints mount the system router under /api/v1/system and retain direct /api/v1 system aliases. Feature routers are mounted under /api/v1.

## 5. Model registration and execution

`backend/config/models.yaml` is the sole model catalog, referencing one isolated schema file per model (`backend/config/models/<model_id>.yaml`). Each model entry in `models.yaml` owns:

- `parameter_file` (validated inside `backend/config/models/`, rejecting traversal/symlinks/duplicate keys), enabled state, display metadata, model path, downloadable-weight flag, VRAM and worker limits, and optional `required_weight_paths`.
- supported inputs/outputs, non-parameter capabilities, `adapter.module` / `adapter.class`, and optional `default_for_feature` / `native_target` / `adapter_owned_inference_profile`.

Each per-model YAML owns one unified `parameters` mapping containing runtime contract (`type`, `default`, `min`, `max`, `step`, `options`, `owner`, `adapter_path`) and UI metadata (`widget`, `visibility`, `description`) together. `backend/core/config.py` and `backend/core/model_parameters.py` validate schemas at load time and derive `default_parameters` and `capabilities.parameter_ui` strictly as runtime projections. `ModelFactory` only resolves and instantiates the adapter; `backend/adapters/__init__.py` is a package marker only.

Historical aliases in database migrations and API compatibility handlers are intentionally retained to translate old persisted/request IDs to canonical IDs; they are not model registrations.

The frontend receives `parameters`, `default_parameters`, and `capabilities` from `GET /api/v1/system/models` and `GET /api/v1/workflows/catalog`. Feature routers (`api.dependencies.validate_router_model_parameters`), `validate_workflow_definition`, and `_process_job_in_worker` validate explicit parameter inputs against the same YAML schema before execution (failing fast with HTTP 422 on invalid values/unknown keys). Effective precedence is:

~~~text
request/UI value → per-model YAML default → adapter fallback
~~~

Adapters should stay thin: resolve required local weights, enter the pinned upstream source context, apply only their own worker-scoped patch when required, call the upstream pipeline, and persist the result through the existing workspace lifecycle.

## 6. Workspace identity and persistence

The workspace persistence model is SQLite-backed and workspace-centric:

- WorkspaceModel identifies a workspace and its active/source asset IDs.
- AssetModel records a retained or derived asset, its workspace, source/operation lineage, relative file path, byte size, SHA-256, and optional thumbnail.
- OperationModel records operation type, execution status, persistence status, progress, input asset, parent operation, settings snapshot, result, and error.
- JobModel preserves the job-queue request and result lifecycle.
- WorkflowDefinitionModel, WorkflowRevisionModel, WorkflowRunModel, and WorkflowNodeAttemptModel persist saved workflow graphs, immutable revisions, sequential runs, and per-node attempts linked to `operation_id`, `job_id`, and `output_asset_id`.

SQLite is authoritative for workspace, asset, operation, and job state. Files are resolved through backend-owned storage/path helpers. API responses should expose stable IDs and verified download/thumbnail URLs—not arbitrary client-selected filesystem paths. metadata.json, where present, is a filesystem projection and must not supersede the database.

Execution and persistence are separate state dimensions. Successful mesh outputs are retained automatically under their workspace; persistence failures remain distinct from inference completion. There is no user-controlled mesh Preview/Keep/Discard lifecycle. Adapter output is written directly to the workspace subdir (e.g. `<workspace_id>/mesh/`, `<workspace_id>/texture/pbr/`); no `.operations/` staging directory is used. Artifact download resolves files dynamically via versioned naming (`<workspace_id>.<ext>`, `<workspace_id>_v002.<ext>`, …) — no hardcoded filenames like `mesh.glb`.

**Archive/export:** `GET /workspaces/{workspace_id}/archive` requires the configured bearer API key when API-key enforcement is enabled, verifies the workspace record in SQLite before accessing its storage directory, and builds a `.tar.gz` of selected persisted categories (mesh, texture, segmentation, retopology, uv, rigging, animation, thumbnails, metadata; API default is mesh + texture). It excludes `game_ready`/`master`/`source`, validates the workspace ID and category allowlist, caps exports at 10,000 files and 10 GiB uncompressed, skips symlinks, rejects hard-linked files, and opens each archive member relative to the workspace directory with no-follow file descriptors to close symlink-swap races. The archive is created in a temporary directory and removed after the response completes. The only mesh-export entry point is the Mesh Viewer bottom-dock Export button; its modal separates active-viewport Single Mesh GLB from the selected-category workspace archive. Animation clip exports remain in the Animation workflow.

**Archive extraction (S5):** `backend/core/utils/archive_utils.py` provides two hardened helpers for any future import paths:

- `safe_extract_zip(src, dest, ...)` — validates ZIP/NPZ archives in memory. Enforces: max entries (1,000), per-entry size (50 MB), total uncompressed size (200 MB), max path length (255), max depth (16). Rejects absolute paths, traversal (`../`), backslashes, Windows drive letters, symlinks, directories, encrypted entries, unsupported compression, duplicate names, and case-folding/Unicode NFC collisions. Streams each entry in 64 KB chunks to verify actual size vs header size (decompression bomb protection). Returns `{name: bytes}` for in-memory NPZ parsing.

- `safe_extract_tar(src, dest, ...)` — extracts tar.gz to disk using descriptor-anchored `O_NOFOLLOW` writes (same pattern as S3 archive export). Validates same path rules; rejects non-regular files (symlinks, hardlinks, device nodes, FIFOs). Opens destination root with `O_DIRECTORY | O_NOFOLLOW`, traverses each path component with `dir_fd`, creates output with `O_EXCL | O_NOFOLLOW`, streams and verifies actual bytes written. Limits: 10,000 entries, 50 MB/entry, 200 MB total.

Both raise `ArchiveError(code, message)` with HTTP-compatible codes (400, 413, 415). Currently used by motion clips NPZ import (`motion_clips.py`); no workspace/model tar/zip import endpoints exist.

**Destructive-operation safeguards (S6):** All deletion/cleanup paths now enforce ownership, idempotency, and race safety:

- **TOCTOU-safe unlink**: `DELETE /jobs/{job_id}/result` and candidate cleanup use `os.open(O_NOFOLLOW)` + `os.unlink(dir_fd)` (fallback to `unlink()` on Windows) to close the resolve-then-unlink window.
- **Workspace idle check**: `DELETE /jobs/{job_id}` first rejects if the job itself is active, then asks the scheduler for other processing jobs in the same workspace; falls back to DB `_assert_workspace_idle()` if scheduler unavailable.
- **Cleanup serialization**: `POST /storage-cleanup` acquires `ProcessFileLock` (same lock as workspace/asset deletes) to prevent races with active uploads.
- **Explicit error handling**: Replaced `ignore_errors=True` with explicit `try/except` logging on all `rmtree`/`unlink`; failures are logged, not silently swallowed.
- **Idempotent delete**: Second `DELETE /jobs/{job_id}` returns 404; DB `DELETE` is idempotent; FS errors are logged not raised.
- **Legacy cleanup guard**: `cleanup_canonical_asset_workspace()` requires `expected_workspace_ids` set; only deletes legacy `storage/meshes/<job_id>` when the job ID is in the expected set.
- **Permanent delete safety**: Workspace and derived-asset deletes always remove files and DB rows forever (no trash/restore). They run under `ProcessFileLock`, roll back the DB transaction and restore the staged directory on partial failure, and `_assert_workspace_idle()` blocks deletes while jobs/ops/runs are active.
- **Candidate cleanup TOCTOU**: `POST /jobs/{job_id}/candidates/{candidate_id}/select` uses `O_NOFOLLOW` unlink for unselected candidates.

Ownership remains SQLite-authoritative: every destructive operation verifies the target belongs to the caller's workspace via `_resolve_job_asset_file()` / `_ensure_contained()` before any filesystem mutation.

**Source-aware operation outputs:** `GET /api/v1/system/workspace/{workspace_id}/assets/{source_asset_id}/outputs?category=...` reads the existing SQLite workspace, asset, and operation records. It verifies the selected mesh belongs to the workspace, follows `parent_operation_id` and input-asset lineage, and returns only completed, saved, retained assets whose files resolve inside that workspace. Categories are fetched independently by the Outputs flyout; the generated `generate` operation is intentionally excluded. The existing job download/thumbnail routes serve registered assets, and the frontend switches the active derived asset through `setCurrentAsset()` only after an explicit user action, allowing the existing viewer selection lifecycle to load it. No new table, storage root, or viewer state is introduced.

### Operation lifecycle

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

Terminal execution states do not transition back to processing. A new attempt is a new operation with its own identity and lineage.

## 7. GPU and patcher boundaries

- Resource placement is selected by the scheduler/resource planner; adapters must not silently override the scheduler's chosen device plan.
- Modern GPUs (sm >= 80) should retain the upstream/native execution path and supported native precision/attention implementations.
- Hardware-specific fallbacks belong behind capability checks and must not alter modern-GPU behavior.
- Model-specific compatibility code belongs in patcher/<model-name>/ and is applied inside that model's worker, not globally at API startup.
- GPU Doctor utilities live in patcher/doctor.py; model patchers remain isolated from sibling adapters.

## 8. Motion subsystem

ARDY generates motion clips through its adapter. The motion service validates and normalizes NPZ data into MotionClipV1; browser code consumes the normalized API representation rather than parsing arbitrary NPZ files. Bundled read-only presets live in backend/motion_presets/. User uploads and generated preset copies live under backend/storage/presets/<preset_id>/.

Saving an animation associates the exported animated mesh with its source asset and motion clip through workspace asset/operation lineage.

## 9. Viewport presentation systems & workspace context boundaries

The workspace state (`features/workspace/store/WorkspaceContext.tsx` and `features/workspace/store/workspaceSlices.ts`) is split into 7 focused React contexts (`useWorkspaceViewport`, `useWorkspaceTool`, `useWorkspaceAssets`, `useWorkspaceSystem`, `useWorkspaceExecution`, `useWorkspaceGenerationSettings`, and `useWorkspaceGenerationActions`), while `useWorkspace()` remains a `@deprecated` composed selector for compatibility. The provider's 5-second `useQuery(['system-stats'])` telemetry query stays inside `WorkspaceProvider` and flows exclusively into the `system` slice (`systemStats`, `refreshSystemStats`); interactive viewport components (`MeshViewer`, `ViewportToolOverlay`) do not subscribe to `useWorkspaceSystem()`, preventing 5-second telemetry re-renders.

The Three.js viewport ships two local, browser-side presentation systems:

- **Lighting:** four presets (studio, warm, cool, neutral) with per-light intensity/color controls; Studio defaults use key/fill/rim intensities `1.35/0.35/0.65` at exposure `0.9`, with environment/hemisphere intensities `0.35/0.24` to preserve material detail. Quality tiers drive pixel ratio and tone mapping; smooth intensity transitions use state-machine interpolation. Live viewport shadows are disabled; the grid remains as a visual ground reference. Viewport snapshots render at `1280×720`; the live canvas remains container-sized. Implemented in `features/workspace/Viewport/meshOrientation.ts` and driven by the viewer store's `lightingMode`/`qualityTier`.
- **Orientation:** quaternion-based slerp interpolation around the mesh world-center (no Euler angles, no gimbal lock, no sinking/drifting), XYZ gizmo axis feedback, and camera-preset reset to identity. Orientation state (idle/orienting/saved) lives in `ViewportToolOverlay.tsx`; saving an orientation creates a durable workspace operation record with asset/operation lineage.

**Rig Mode ownership:** `stores/useRigStore.ts` owns the bone hierarchy, roles, bind FSM, and add-time left/right mirroring; `features/workspace/Viewport/MeshViewer.tsx` derives Three.js `Bone`/`Skeleton`/`SkinnedMesh` objects from that state without touching workspace files. Skin weights run in `features/workspace/rig/skinWeights.ts` (with a Web Worker above 15k vertices). On bind completion the viewer publishes bone names to `useAnimationStore.setLoadedSkeletonBoneNames`, which is the only gate the Animation panel uses to enable clips. The bundled CC0 library is a static `public/animations/UAL1_Standard.glb` loaded once in the browser; `features/workspace/rig/retarget.ts` maps humanoid roles to source joints and calls three.js `SkeletonUtils.retargetClip` to produce in-place quaternion clips. Exports stay in the Mesh Viewer Export modal (rigged mesh) and the Animation workflow (animated GLB); SQLite and workspace storage layout are untouched.

`MeshViewer` loads canonical models directly while browser-side Draco preview encoding is disabled (`ENABLE_BROWSER_DRACO_PREVIEW = false` in `features/workspace/lib/dracoPreview.ts`), and `DRACOLoader` decodes via the locally vendored `/draco/gltf/` static assets in `public/draco/gltf/`. Adaptive pixel-ratio scaling adjusts `renderer.setPixelRatio` in `0.25` steps only across continuous animated frames (`wasKeepAnimating` true, intervals `<= 50` ms, `>= 15` consecutive slow frames before lowering, `>= 500` ms cooldown between changes), never sampling across idle gaps; container resize events coalesce through one `requestAnimationFrame` skipping `< 1px` deltas. Non-indexed edge counting in `meshStats.ts` uses numeric float32 vertex hashing capped at 80k faces. Existing demand rendering, hidden-tab pause, frustum culling, Meshopt decoding, and the L1/L2 GLB cache remain unchanged and do not alter persisted mesh geometry. Distance-based `THREE.LOD` is not enabled because the viewer receives one canonical mesh object rather than distinct detail-level objects.

## 10. Explicit non-architecture

The following historical designs are not current contracts:

- Server-side WebSocket/WebRTC mesh streaming.
- A separate Admin dashboard with database/queue-control/cache-clear APIs.
- Script-engine fallback execution for retopology, UV, or segmentation.
- Browser-owned authority for workspace or operation persistence.

Use the live route registration and OpenAPI schema before introducing a new endpoint or architecture assumption.

### Node Workflow Editor Architecture

The Node Workflow Editor (`features/workspace/Workflows/WorkflowEditorPage.tsx`) is a React Flow-based DAG editor for constructing and executing `formesh3d.workflow` v1 graphs.

**State Management:**
- Nodes/edges managed via `@xyflow/react` `useNodesState`/`useEdgesState` hooks
- Draft snapshots persisted to `sessionStorage` (debounced 250ms) for crash recovery
- Active run state (`activeRun`, `runAttempts`) tracked locally, synced via adaptive polling
- Validation diagnostics (`diagnostics[]`) stored per-node for inline error display

**Adaptive Polling (`useEffect` at ~line 410):**
- Initial 1500ms interval → 5000ms after 120s (backoff)
- Pauses on `document.hidden` (tab visibility API), resumes on visibility restore
- Terminal states (completed/failed/cancelled) stop polling, trigger 2s progress bar fade
- Progress bar state (`runProgress`) derived from attempt completion ratio; shows current executing node

**Connection Validation (`isValidConnection`, `onConnectStart`, `onConnectEnd`):**
- Cached valid/invalid targets per `sourceNodeId:sourceHandle` (LRU, max 100)
- `onConnectStart` populates validation state → `WorkflowNodeCard` highlights ports
- `isValidConnection` pure (no side effects) for React Flow drag validation
- `onConnectEnd` clears cache + validation state
- Cache invalidated on node/edge add/remove/position changes

**Auto-Layout (Sugiyama-style):**
- Kahn's topological sort → longest-path layering → centered vertical packing
- "Only unpositioned" mode: repositions only origin/overlapping nodes (300×150px threshold)
- Layer spacing: 340px X, 180px Y; start at (80,120)
- Fit-view animation (400ms) post-layout

**Edge Interaction:**
- `onEdgeClick` → selects edge (toggle)
- Delete/Backspace → removes selected edge
- Escape → clears edge + node selection
- Click pane → clears all selection
- No custom edge component — uses default edges with `connectionLineStyle` + `onEdgeClick`/`onPaneClick`

**Progress Bar:**
- Absolute bottom bar (1.5px), ARIA role=progressbar
- States: running (gold), completed (gold, 100%), failed (red), cancelled (gray)
- 2s fade-out to idle after terminal state

### MCP process

`mcp/formesh-mcp/src/` implements the FastMCP service. `scripts/start.sh` launches it as a separately supervised Python 3.10 process in the existing container; FastAPI workers do not mount or instantiate MCP. The listener binds to `0.0.0.0:8765` by default while FastAPI remains on `7842`. `FORMESH_MCP_ENABLED=true` is the default, but without a personal Bearer token `/mcp` remains locked with HTTP 404; every protocol request requires the token. The service calls reviewed FastAPI routes through its typed HTTP client and does not import GPU/model code or access SQLite/workspace files directly. `bash scripts/stop_mcp.sh` stops only the verified MCP PID; `scripts/stop.sh` remains the full-project shutdown command. Its one personal Bearer token is stored in the root `.env`, distinct from optional internal `P3D_API_KEY`. The header UI generates/rotates it; the verifier re-reads the atomically replaced environment file on each authentication attempt. MCP exposes remote scheduler capacity as an advisory snapshot; actual GPU admission, multi-GPU placement, and CPU offload remain scheduler-owned. Composite mesh tools validate and enqueue workflows asynchronously and return Workflow Run IDs; motion submission returns a scheduler Job ID and optional Operation ID. The MCP listener is published on host port `8765` for remote clients; terminate TLS at a trusted reverse proxy and firewall direct HTTP access. Asset downloads use the existing backend download route; the local bridge streams bytes over HTTPS to disk in 8 MiB chunks. The route has no per-download ticket or MCP bearer check, so keep it behind a trusted HTTPS reverse proxy.


## 10. Network exposure defaults

Native startup binds the Next.js frontend and FastAPI backend to `127.0.0.1` by default. Docker publishes only the Studio UI on host loopback (`127.0.0.1:3000`); the frontend binds `0.0.0.0` inside the container so Docker port forwarding works, while FastAPI remains bound to container loopback and port `7842` is not published. The browser reaches FastAPI through the same-origin `/api/v1` proxy. MCP is separately published on host port `8765` for bearer-authenticated remote clients; the Studio UI remains host-loopback-only and FastAPI port `7842` remains unpublished.


## 11. Workspace file boundaries

Workspace directories are canonical storage identities: a workspace root that resolves through a symlink is rejected, and relative workspace paths are resolved and checked against that workspace root (not merely the global storage root). Database-backed asset reads, operation artifact lookups, derived-output publication, motion assets, thumbnails, downloads, candidate artifacts, input-image downloads, result deletion, retention cleanup, and workspace archives use these workspace-boundary checks. The only absolute asset-path compatibility exception is a durable image source stored beneath its exact `storage/uploads/<asset_id>/` directory, with the matching asset ID supplied by the job; it is distinct from the per-job `mesh_gen_*` input staging directories. Scheduler jobs register referenced staging directories and clean them on completion/cancellation; stale-directory cleanup is skipped while queued or processing jobs exist. Workspace and derived-asset deletes share the process lock used by workspace writes and job/workflow submission; active jobs, active operations, persistence saves, and active workflow runs/attempts block them. Archive traversal skips symlinks, rejects hardlinks, rejects paths that leave the selected workspace, and revalidates each file with no-follow descriptor traversal before writing it. Temp/export cleanup accepts only canonical storage subdirectories and requires the configured API-key dependency when enabled. MCP defaults to public Host/Origin wildcard mode (`*` only; partial or mixed wildcards are rejected). This disables Host/Origin filtering but does not disable mandatory Bearer authentication on `/mcp`. Docker Compose and the manager publish only the MCP port publicly; the Studio UI remains loopback-only and the backend API port remains unpublished.

Job result downloads and thumbnails share one authorization helper: a canonical workspace requires its SQLite record, while legacy jobs without a record stay readable only from their own `storage/meshes/<job_id>` root. Container images set `NEXT_HOST=0.0.0.0` so Docker and RunPod port forwarding reach the UI; host-side exposure is still decided by the port mapping or reverse proxy.

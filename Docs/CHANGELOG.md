# Changelog

## 2026-12-12 — PartUV request contract alignment
- Removed unsupported UV strategy, atlas, margin, symmetry, and separate-parts controls from the PartUV panel/request; retained only adapter-backed settings.
- Restricted PartUV packing to the implemented Blender paths (`blender` and `auto`) and added schema/validation regression tests.


## 2026-12-11 — Permanent delete; trash system removed
- Workspace and derived-asset deletes are now permanent only: `DELETE /workspace/{workspace_id}` and `.../assets/{asset_id}` drop SQLite rows and files, with crash-safe staging rollback and the existing active-job guard.
- Removed the trash subsystem (`services/workspace_trash.py`, `/trash` list/restore/purge/empty routes, Trash Bin modal) and the "delete permanently" checkbox; the UI deletes in one action.
- The assets panel drops a deleted asset immediately (context `forgetAsset`) and still refetches history/uploads; the backend proxy now injects the server-side `P3D_API_KEY` so UI calls are authorized.
- Fixed `/system/jobs/{job_id}/info`, candidate download, and candidate thumbnail routes that called `get_scheduler(request)` without declaring `request`, which made post-generation polling return 500.
- Retopology now accepts every format its adapter and `/retopo/supported-formats` advertise (`obj`, `fbx`, `glb`, `ply`); the parameter schema previously allowed only `glb`/`obj`, so choosing FBX failed with `VALIDATION_FAILED` before inference.
- Viewport zoom is faster: wheel dolly exponent raised 1.25 → 2.0 and OrbitControls `zoomSpeed` 2.4 → 3.2 for touch pinch.


## 2026-12-11 — S1–S3 audit follow-up
- Canonical artifact resolution now anchors workspace-scoped post-processing to `workspace_id`; job-ID fallback is limited to legacy jobs without a workspace ID.
- Restored public MCP transport defaults with mandatory personal Bearer authentication; only a single `*` is accepted for Host/Origin allowlists, and partial or mixed wildcards are rejected.
- Hardened workspace/job artifact resolution, candidate promotion, input-image downloads, upload paths, trash, and intermediate cleanup. Retention eviction now preserves canonical workspace data and removes only legacy job-owned roots.
- Bounded workspace archives to 10,000 files / 10 GiB uncompressed, with symlink/hardlink rejection and descriptor-based no-follow reads.
- Added regression coverage for path traversal, symlinks, hardlinks, archive limits, legacy candidate promotion, workspace-ID artifact resolution, retained-workspace cleanup, active-workspace trash guards, active persistence guards, workflow-run trash restoration, and scheduler temporary-input lifecycle.
- Trash, restore, purge, and empty-trash mutations now serialize with workspace writes and enqueue operations; active jobs, persistence saves, and workflow runs/attempts block destructive deletion.
- Scheduler now registers per-job `mesh_gen_*` input directories, cleans them after job completion/cancellation, and skips stale cleanup while active jobs exist.
- Image-upload failures roll back partial asset/workspace records and orphaned source files; Redis metadata-cache failures no longer turn a committed SQLite upload into a failed request.
- Replaced silent optional artifact/log lookup failures with debug-level diagnostics while preserving fallback behavior.
- S1–S2 review follow-up: container images set `NEXT_HOST=0.0.0.0` so Docker/RunPod port forwarding reaches the UI; legacy jobs keep result downloads and thumbnails through a single `_authorized_job_workspace_root()` that still requires the SQLite record for canonical workspaces.



## 2026-12-10 — Workflow Editor Enhancements + Live MCP Sweep Fixes

### Workflow Editor (Node Workflow UI)
- **Adaptive polling** with backoff: 1.5s initial → 5s after 2 minutes; pauses when tab hidden (`document.hidden`), immediate poll on focus.
- **Progress bar** at bottom of workflow panel: gold (running/completed), red (failed), gray (cancelled); shows current executing node; 2s fade-out after terminal state.
- **Connection validation caching** with visual feedback: during drag, valid target ports glow green, invalid glow red, active source port highlights yellow; cached per source handle with LRU eviction (max 100 entries).
- **Auto-layout (Sugiyama-style)**: topological sort + layered layout; "Only unpositioned" option preserves manual positions (nodes at origin or overlapping within 300×150px); smooth fit-view animation.
- **Edge deletion & selection**: click edge → Delete/Backspace removes it; Escape clears selection; click pane background clears all.
- **Route-contract fix**: `/workspace/logs` direct navigation now works (added `logs` to `WORKSPACE_VIEW_SEGMENTS`).
- **URL guards**: only rewrite URL on tool routes when `mainNav === 'workspace'`; prevents unwanted navigation when running from workflows/assets/logs panels.

### Live MCP Sweep Fixes
- `get_resource_status` now degrades to `available: false` with a message when the backend does not expose per-GPU capacity (multi-worker/settings-only mode) instead of raising a tool error; added regression test.
- Uploaded-asset metadata now retains and returns `workspace_id` and `asset_id`, and images report a `thumbnail_url`; older metadata records are enriched from the database on read.
- Uploading an image into an existing workspace no longer renames it or overwrites its `active_mesh_asset_id`; new workspaces keep the previous naming behaviour.
- Workflow validation now rejects an empty graph (`empty-graph` diagnostic) instead of reporting it as valid; added regression test.
- Cancelling a workflow run now also marks its in-flight operations `cancelled`, so they no longer stay `queued` forever; added regression test.
- MCP agent instructions now include a first-attempt argument cheat sheet (exact tool/parameter names, workflow graph shape) and explicit parallel-vs-sequential call rules for both the bundled server and the stdio bridge.
- MCP asset downloads now return the existing backend route for every file size; the local bridge streams to disk over HTTPS in 8 MiB chunks instead of returning file Base64. Upload streaming also uses 8 MiB chunks; thumbnail previews remain Base64.

- `get_resource_status` now degrades to `available: false` with a message when the backend does not expose per-GPU capacity (multi-worker/settings-only mode) instead of raising a tool error; added regression test.
- Uploaded-asset metadata now retains and returns `workspace_id` and `asset_id`, and images report a `thumbnail_url`; older metadata records are enriched from the database on read.
- Uploading an image into an existing workspace no longer renames it or overwrites its `active_mesh_asset_id`; new workspaces keep the previous naming behaviour.
- Workflow validation now rejects an empty graph (`empty-graph` diagnostic) instead of reporting it as valid; added regression test.
- Cancelling a workflow run now also marks its in-flight operations `cancelled`, so they no longer stay `queued` forever; added regression test.
- MCP agent instructions now include a first-attempt argument cheat sheet (exact tool/parameter names, workflow graph shape) and explicit parallel-vs-sequential call rules for both the bundled server and the stdio bridge.


## 2026-12-09 — MCP async workflow, model readiness, and VRAM contract

- Node Workflow Editor now creates a workspace automatically on first Run when none is selected; Mesh Input upload provisions that workspace first, and the canonical workspace ID is retained in editor context and route.

- Composite mesh tools now validate and enqueue workflows asynchronously, returning canonical Workflow Run IDs instead of waiting for inference or mislabeling runs as jobs.
- Workflow runtime bindings now use `file_id` for uploaded file inputs; image-conditioned refinement receives both mesh and source-image inputs.
- Model selection now requires enabled, ready models with installed weights; every enabled composite stage receives its own model ID and model-specific parameter dictionaries are validated against YAML.
- Added remote scheduler resource discovery. The MCP client never supplies local VRAM; backend scheduler remains authoritative for GPU admission, multi-GPU placement, and CPU offload.
- Corrected ResourcePlanner strategy ordering so declared multi-GPU and low-VRAM/offload strategies are attempted before single-GPU overcommit; added focused regression tests.
- Added a verified-PID standalone MCP stop script so MCP can be stopped without terminating FastAPI, frontend, Redis, or backend jobs.
- Expanded MCP initialize instructions and synchronized capability, operations, client, architecture, API, and task documentation. Live GPU/client certification remains pending.


## 2026-12-08 — Optional Python FastMCP server

- Added the Python 3.10 FastMCP 3.4.13 service under `mcp/formesh-mcp/`, with one personal Bearer token, bounded HTTP client, model/workspace/job discovery, workflow tools, and limited image/asset transfer.
- Hardened MCP transport with exact-origin CORS, a 2 MiB upload ceiling compatible with the pinned transport body limit, bounded backend responses, and startup health identity checks.
- Enforced idempotency-key payload consistency at the SQLite transaction boundary; a reused key with a different workflow request now returns HTTP 409.
- Added separately supervised same-container process management, a loopback-only Compose port mapping, and a header connection guide. The MCP token gate is disabled by default; unauthenticated `/mcp` requests return 404. Remote access requires HTTPS via a trusted reverse proxy.
- Added one-time header token generation/copy/rotation with atomic mode-0600 `.env` persistence, no secret in status responses/logs, immediate old-token invalidation through file-backed verification, and an explicit private-UI deployment warning.
- Direct generation, unverified direct mesh mutation, large-file handoff, and browser viewport snapshot remain deferred; dependency resolution, Docker build, and runtime tests still require execution in the project environment.

## 2026-12-08 — Upstream parameter exposure & conditional adapter forwarding

- Exposed upstream-verified parameters from `backend/thirdparty/` across 9 per-model YAMLs (`hunyuan3d_shape_v21_image_to_3d.yaml`, `hunyuan3d_dit_v2_mini_turbo_image_to_3d.yaml`, `hunyuan3d_paint_v21_image_mesh_painting.yaml`, `stable_fast_3d_image_to_3d.yaml`, `triposr_image_to_3d.yaml`, `direct3d_s2_image_to_3d.yaml`, `pixal3d_image_to_3d.yaml`, `trellis2_image_to_3d.yaml`, `trellis2_image_mesh_painting.yaml`) including `dual_guidance`/`dual_guidance_scale`/`eta`/`box_v`/`mc_level`, `use_remesh`, `estimate_illumination`, `threshold`, `mc_threshold`/`simplify_ratio`/`remesh`, `max_num_tokens`, sampler overrides (`sparse_structure_sampler_params`, `shape_slat_sampler_params`, `tex_slat_sampler_params`), and TRELLIS.2 paint options (`resolution`, `texture_size`, `preprocess_image`).
- Added conditional (`is not None`) forwarding in the 7 corresponding adapters (`hunyuan3d_21_unified.py`, `hunyuan3d_dit_v2_mini_turbo.py`, `stable_fast_3d_adapter.py`, `triposr_adapter.py`, `direct3d_s2_adapter.py`, `pixal3d_adapter.py`, `trellis2_adapter.py`) so omitted keys preserve existing upstream defaults verbatim; updated `trellis2_adapter.py` and `pixal3d_adapter.py` `generation_info` to report the resolved `max_num_tokens`.
- Added contract tests in `backend/tests/test_hunyuan21_metadata.py` and `backend/tests/test_model_parameters.py` verifying conditional forwarding and `generation_info` accuracy.

## 2026-12-08 — Unified per-model YAML parameter schema completion (Phases A–C)

- Fixed `backend/config/models.yaml` malformed capabilities block and duplicate entries, aligned `partfield_segmentation.yaml` (`num_parts` min `2`, `method` options, hidden unsupported `hierarchical`), `partuv_uv_unwrapping.yaml` (`pack_method`), and `ardy_motion_generation.yaml` (`duration` max `30`, `post_process`), and updated `models.yaml`, `mesh_segmentation.py`, `trellis2_adapter.py`/`taoflowforge_adapter.py` relative imports, and backend tests for the `backend/adapters/<model>/` subdirectory layout.
- Hardened `backend/core/model_parameters.py` and `backend/core/config.py`: strict explicit-`None` rejection, empty-object rejection, widget/type compatibility, `adapter_path` prefix collision detection, symlink-escape rejection, duplicate model-ID pre-pass before parameter loading, alias `parameter_file` inheritance/override, and `schema_version` propagation.
- Wired fail-fast HTTP `422` `validate_router_model_parameters` across all 7 feature routers (`/generate`, `/texture`, `/refine`, `/retopo`, `/unwrap`, `/segment`, `/rig`, `/motion`) and node parameter validation in `backend/services/workflows.py`; added `parameters` + `parameter_schema_version` to `/api/v1/workflows/catalog` (`WorkflowModelOption`) and `types/api.ts`.
- Upgraded `features/workspace/components/ModelAdvancedParams.tsx` to read canonical YAML `parameters` first (with `default_parameters`/`parameter_ui` fallback), support deep nested paths in `getPathValue`/`setPathValue` and `mergeSchemaDefaults`, keep local draft values while debouncing controlled slider/text/number inputs with blur/unmount flush, and cancel stale timers on model switch; fixed nested parameter writes in all workspace panels and `WorkflowEditorPage.tsx` (keyed `ModelAdvancedParams` per node, reopen/import default backfill, deep duplicate clone, model-switch reset), and stripped hardcoded parameter defaults/UI schemas from `features/workspace/Workflows/workflowCore.ts` (verified via `tsc --noEmit`, `eslint`, and full `bun test`).
- Added authoring/adapter docs (`backend/config/models/README.md`, `backend/config/models/example.yaml`, `backend/adapters/README.md`) and updated architecture/design/API/memory/decision docs without modifying any `backend/adapters/*.py` implementation file.

## 2026-12-07 — Canonical model manifest cleanup

- Moved all 23 model-to-adapter import targets into `backend/config/models.yaml`; removed the parallel Python `ADAPTER_REGISTRY` and derived `_ADAPTER_MAP`. The model factory now dynamically imports each manifest-declared adapter and rejects incomplete enabled entries.
- Removed the duplicate multi-worker model registry/cache from `SchedulerAdapter`; API validation, model listings, scheduler configuration and runtime inventory now read the same parsed settings.
- Moved model-specific downloadable-weight flags, adapter-owned inference-profile selection, and native triangle-target mappings into YAML. Frontend generation controls now interpret generic mapping strategies from API-delivered capabilities.
- Removed an empty scheduler quality-profile map and its dead branch. Updated model-contract tests, runtime-probe tests, frontend native-target tests, architecture/contributor docs and project memory.
- Removed the remaining Hi3D-specific weight-readiness branch by declaring its required encoder configs in YAML; manifest parsing now rejects duplicate IDs, malformed features, unresolved aliases and invalid adapter targets. Added focused model-manifest tests to backend CI. Moved the auto-rig default provider from scheduler literals to a validated YAML `default_for_feature` marker and now records the selected model ID in job metadata.

> **Purpose:** Concise log of recent meaningful shipped changes (keep the latest 3 dates only).  

## 2026-12-06 — Node Workflow reliability fixes

- Mesh Input uploads now attach new mesh assets directly to the selected workspace without creating a second workspace or replacing its active mesh.
- Workflow validation checks required input bindings, workspace asset types, uploaded-file existence/type, and model-weight readiness before run creation.
- Multi-worker orchestration refreshes a SQLite heartbeat lease and recovers only expired leases, avoiding blanket interruption of runs owned by other live API workers.
- Runs retain their saved revision number when the submitted definition exactly matches that immutable revision; edited unsaved snapshots remain unpinned.
- Added regression coverage for workspace-attached mesh uploads, invalid workflow inputs, model readiness, and stale-vs-live workflow recovery.

> **Contents:** Summary of shipped features, fixes, and affected files; architectural decisions belong in `Docs/DECISIONS.md` and current facts in `Docs/MEMORY.md`.

## 2026-12-06

- Mesh Viewer PBR/clarity tuning: raised default environment strength to `0.8`; standardized all quality tiers and lighting presets on `THREE.NeutralToneMapping`; retuned all six lighting presets and reduced hemisphere fill; applied device-supported anisotropy (capped at `8x`) once in the shared model-attachment path. Orbit/pan/wheel behavior and pixel-ratio caps remain unchanged. Files: `features/workspace/Viewport/MeshViewer.tsx`, `features/workspace/Viewport/meshOrientation.ts`, `features/workspace/store/WorkspaceContext.tsx`, `Docs/DESIGN.md`.

- Workspace rendering/CSS performance pass: removed the three hidden decorative body layers and root-wide blur fade; replaced the report-listed viewport/modal backdrop blurs with opaque surfaces; removed 217 grep-verified unused CSS classes, 17 unreferenced keyframes, the orphaned header shine, unused custom backdrop-blur utilities, and an unused glass-tab blur selector; replaced all 56 TSX `transition-all` occurrences with explicit property lists and converted remaining live CSS `transition: all` rules. Updated `Docs/DESIGN.md` with rendering constraints. No browser FPS gain is claimed; F4 canvas alpha and F7 universal radius remain deferred pending measurement/approval.

- Hi3D v1.0 Mesh Refinement (Phase 3 runtime & pre-Ampere shim): hardened `backend/adapters/hi3d_adapter.py` with quad triangulation guard (`trimesh.geometry.triangulate_quads`), per-step cancellation (`cancel_check`/`cancel_event`), `12M` feature ceiling & CUDA OOM mapping, low-VRAM non-blocking warning, and sampling progress logs; added isolated `patcher/hi3d/pre_ampere_sdpa.py` (`sm < 80` SDPA shim, `sm >= 80` untouched); expanded `backend/tests/test_mesh_refinement_api.py` (`16` backend pytest passing).
- Hi3D v1.0 Mesh Refinement (Phase 2 UI): added `MeshRefinementRequest` (`types/api.ts`), `refineMesh` + `'refine'` `WorkspaceOutputCategory` (`services/apiClient.ts`), `runMeshRefinement` with `refineInFlightRef` lock + `openRefineWithActiveMesh` (`WorkspaceContext.tsx`, `workspaceSlices.ts`), shared `showRefineAction` `Refine` pill in `ActiveMeshBar` (`RemeshPanel`, `UVPanel`, `SegmentationPanel`, `TexturePanel`), 3-tab `Image | 3D Mesh | Refine` tablist & dynamic model filtering in `GeneratePanel.tsx`, `'refine'` in `ViewportToolOverlay.tsx` + `ExportModal.tsx`, `mesh_refinement` in `workflowCore.ts`, and `features/workspace/refineUiWiring.test.ts` (215 `bun test` passing).
- Rig Mode Phase 3 (free animation library): bundled `public/animations/UAL1_Standard.glb` (Quaternius UAL Standard, CC0, 43 clips), role→joint map + `SkeletonUtils.retargetClip` glue (`features/workspace/rig/retarget.ts`, `bundledLibrary.ts`, `retarget.test.ts`), an Animation panel **Bundled** tab, the bind→animation bone-name hand-off and mixer rebind in `MeshViewer.tsx`, and the shared command-dialog role picker in `RigPanel.tsx`. EARLY GATE passed; docs/ADRs synced.
- Rig Mode export fix: `exportRiggedGlb` now matches bones by `__rigId` across source and cloned export graphs (parallel traversal) instead of a shared cursor that breaks because `cloneObjectForExport` strips `__rigId` from the clone (`features/workspace/utils/clientExporters.ts`).
- Rig Mode mirror test: added test verifying a child bone under a central parent mirrors to the opposite side (`stores/useRigStore.test.ts`).
- Backend security hardening: write endpoints (`/file-upload/*`, `/mesh-generation/*`, `/auto-rigging/*`, `/retopology/*`, `/segmentation/*`, `/uv-unwrapping/*`, `/motion/*`) now require `verify_api_key` when `api_key_required` is enabled; CORS and TrustedHost middleware are opt-in via explicit `cors_origins` instead of wildcard `["*"]` (`backend/api/routers/*`, `backend/api/main_multiworker.py`, `backend/core/config.py`, `backend/config/system.yaml`).
- Backend data integrity: file delete now also removes the SQLite asset row and clears workspace/operation references to the deleted asset (`backend/api/routers/file_upload.py`, `backend/core/scheduler/database_manager.py`).
- Backend resource bounds: workflow runner cache capped at 64 entries with FIFO eviction (`backend/api/routers/workflows.py`); Redis file-store metadata TTL set to 24h (`backend/api/main_multiworker.py`); `sanitize_error_message` redacts `/app/`, `/root/`, `/usr/` paths (`backend/api/dependencies.py`); dead commented config blocks removed (`backend/core/config.py`).
- Rate limiting disabled by default (`rate_limit_enabled: false`, `rate_limit_per_minute: 0`) per operator request.
- Workflow Node Inspector freeze fix: `ModelAdvancedParams` (`features/workspace/components/ModelAdvancedParams.tsx`) now debounces parameter changes (150ms) and memoizes `entries`/`highKeys` so slider drags, toggle clicks, and text input no longer trigger a full page re-render on every keystroke or pixel movement — fixes PC freeze when interacting with the Workflow Editor node inspector. Also fixed category click in `ViewportToolOverlay` (`features/workspace/Viewport/ViewportToolOverlay.tsx`) to `stopPropagation` so the Tool Results flyout stays open when selecting a category.

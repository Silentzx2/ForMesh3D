# Project Memory

> **Audited:** 2026-12-02  
> **Branch:** feature/outputs-panel-phase-1 (PR #105; base dev)  
> **Purpose:** Compact, current implementation reference. Source code and live API contracts take precedence.

## Stack

- Frontend: Next.js 16, React 19, TypeScript 6, Three.js, Zustand, TanStack Query.
- Package runtime: Bun 1.4.2; Node.js 24.21.x.
- Backend: FastAPI, Python 3.10, Pydantic, SQLAlchemy, SQLite.
- Backend port: 7842. Studio port: 3000.
- Optional multi-worker queue coordination: Redis.

## Canonical sources

| Concern | Source |
|---|---|
| Model IDs, enablement, VRAM, capabilities, defaults | backend/config/models.yaml |
| Adapter registration | backend/core/scheduler/model_factory.py |
| Adapter map export | backend/adapters/__init__.py |
| Frontend API wrapper | services/apiClient.ts |
| Workspace composition | features/workspace/WorkspaceShell.tsx |
| Generate panel | features/workspace/Panels/GeneratePanel.tsx |
| Workspace state | features/workspace/store/WorkspaceContext.tsx |
| API routes | backend/api/routers/ |
| SQLite entities and persistence | backend/core/scheduler/database_models.py, database_manager.py |
| Third-party source loading | backend/core/utils/upstream.py |
| Current UI tokens | app/globals.css |

## Enabled model workflows

- Image-to-3D (raw or textured output through one feature): Hunyuan3D 2.1 Shape, Hunyuan3D 2.0 Mini Turbo, TripoSR, TripoSG, TRELLIS, Stable Fast 3D.
- Texture painting: Hunyuan3D Paint 2.1/2.0, TripoSR Paint, TRELLIS Paint.
- Retopology: TriFlow.
- UV: PartUV.
- Segmentation: PartField.
- Auto-rigging: SkinTokens and UniRig.
- Motion generation: ARDY.

Direct3D-S2 is retained but enabled=false because the complete inference/refiner/VAE/mesh extraction path is currently considered unstable. Its 512 refiner is a manifest toggle (`remove_interior`, default false) that skips an ~8 GiB dense 512³ volume; 1024 keeps the native refiner chain and forwards the UI's 512 sampler profile. Pixal3D, TRELLIS.2, TaoFlowForge, TRELLIS.2 Paint, and TRELLIS Text Paint are also disabled.

## Workspace and persistence model

The SQLAlchemy schema defines WorkspaceModel, AssetModel, OperationModel, and JobModel.

- Workspace state tracks active and source asset IDs.
- Asset records track workspace, operation/source lineage, relative path, size, SHA-256, thumbnail, retention, and status.
- Operation records track execution and persistence statuses separately, plus input/parent operation IDs, settings snapshot, progress, result, and error. Mesh outputs are retained automatically under `<workspace_id>`; adapter output is written directly to the workspace subdir (e.g. `<workspace_id>/mesh/`, `<workspace_id>/texture/pbr/`). No `.operations/` staging directory is used. `storage/temp` is not used for mesh outputs.
- Job records preserve queued requests, model preference, status, result, and retry metadata.
- SQLite is authoritative; filesystem manifests are projections only.
- API responses should expose IDs and verified routes, never arbitrary storage paths.

**Export UI:** The Mesh Viewer bottom-dock Export button is the only mesh-export entry. Its modal has independent Individual Mesh (`GLB`/`OBJ`/`STL`/`PLY`/`FBX`) and Workspace Archive (`.tar.gz`, with editable filename) actions. Archive categories are mesh, texture, segmentation, retopology, uv, rigging, animation, thumbnails, and metadata; the UI explicitly sends the selected categories (the API default remains mesh + texture). Game-ready/master/source files are excluded. Animation clip exports remain separate. The archive endpoint enforces configured bearer API-key authentication, verifies the workspace in SQLite before reading files, and uses a threadpool, unique temp directory, and `BackgroundTask` cleanup.

Execution terminal states: completed, failed, interrupted, cancelled. Persistence states: not_saved, saving, saved, save_failed. The old mesh Preview/Keep/Discard and preview-TTL lifecycle is removed.

## Lighting system

Four lighting presets (studio, warm, cool, neutral) with per-light intensity/color controls. Quality tier auto-detected (low/medium/high) based on GPU texture size and CPU cores; controls pixel ratio and tone mapping. Smooth intensity transitions via state machine interpolation. Live viewport shadows are disabled; server-generated thumbnails retain their own contact shadows. No gimbal lock — quaternion-only math for orientation.

## Orientation system

Quaternion-based slerp interpolation for mesh orientation (no Euler angles, no gimbal lock). Applies rotation around mesh world-center (no sinking/drifting). XYZ gizmo visual feedback highlights active axis. Camera preset resets to identity orientation.

## Workspace UI

- Main shell: features/workspace/WorkspaceShell.tsx.
- Panels: Generate, Texture, Remesh/Retopology, UV, Segmentation, Rigging, Animation.
- Right panel: primary/source assets and properties; derived operation outputs live in the viewport Outputs flyout.
- Viewport: features/workspace/Viewport/MeshViewer.tsx (Three.js demand-driven rendering, `visibilitychange` pause, damped wheel zoom, perspective/orthographic toggle, double-click focus, shared Hologram ShaderMaterial, adaptive frame-time pixel ratio, and throttled CameraTriad sync); source-aware Outputs flyout is in ViewportToolOverlay.tsx and uses the typed client plus the system workspace-output route. Adaptive quality reuses one WebGL probe, adjusts renderer pixel ratio from sustained active-frame timing, and restores it gradually without changing source geometry or saved/exported assets; Draco, Meshopt, and the existing L1/L2 GLB cache remain the loader path.
- Thumbnails: backend/core/utils/thumbnail_utils.py (MeshViewer radial backdrop, front-3/4 zoom).
- Advanced model controls: ModelAdvancedParams.tsx in the existing floating flyout (Generate, Texture, Rigging, Segmentation, UV, Remesh, Animation panels).
- Routes include /workspace/generate, /workspace/texture, /workspace/retopology, /workspace/smart-uv, /workspace/segmentation, /workspace/rigging, /workspace/animate, /workspace/assets, /workspace/jobs, and /workspace/logs.
- Mesh viewing is browser-side Three.js; the old WebSocket/WebRTC mesh stream is removed.

## Motion subsystem

- Backend normalization and bounded NPZ/NPY parsing: backend/services/motion_clips.py.
- Bundled read-only presets: backend/motion_presets/.
- User-uploaded/generated preset copies: backend/storage/presets/<preset_id>/.
- API router: backend/api/routers/motion_generation.py.
- Frontend typed client: services/motionClient.ts.
- Browser cache: services/motionStorage.ts (optional cache, not authoritative).
- Real checkpoint retargeting/coordinate semantics must not be claimed as verified unless tested with actual model output.

## Runtime and GPU rules

- Scheduler/resource planner owns placement decisions.
- Do not reintroduce a CPU-only override for GPU offload requests.
- If no valid GPU placement is available, the scheduler's resource decision remains authoritative; do not claim automatic CPU fallback.
- Keep modern GPUs (sm >= 80) on supported native paths.
- Model-specific patches stay isolated in patcher/<model-name>/ and inside that model's worker.

## Verification

Frontend CI: bun install --frozen-lockfile, bun run test, bun run lint, bun test, bun run build.

Backend CI: .github/workflows/backend-runtime-ci.yml is authoritative. It compiles first-party Python packages and runs selected workspace, motion, adapter, and shell contract tests. CI does not perform full GPU inference or certify model quality.

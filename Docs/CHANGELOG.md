# Changelog

> **Purpose:** Concise log of recent meaningful shipped changes (keep the latest 3 dates only).  
> **Contents:** Summary of shipped features, fixes, and affected files; architectural decisions belong in `Docs/DECISIONS.md` and current facts in `Docs/MEMORY.md`.

## 2026-12-06

- Rig Mode Phase 3 (free animation library): bundled `public/animations/UAL1_Standard.glb` (Quaternius UAL Standard, CC0, 43 clips), role→joint map + `SkeletonUtils.retargetClip` glue (`features/workspace/rig/retarget.ts`, `bundledLibrary.ts`, `retarget.test.ts`), an Animation panel **Bundled** tab, the bind→animation bone-name hand-off and mixer rebind in `MeshViewer.tsx`, and the shared command-dialog role picker in `RigPanel.tsx`. EARLY GATE passed; docs/ADRs synced.
- Rig Mode export fix: `exportRiggedGlb` now matches bones by `__rigId` across source and cloned export graphs (parallel traversal) instead of a shared cursor that breaks because `cloneObjectForExport` strips `__rigId` from the clone (`features/workspace/utils/clientExporters.ts`).
- Rig Mode mirror test: added test verifying a child bone under a central parent mirrors to the opposite side (`stores/useRigStore.test.ts`).
- Backend security hardening: write endpoints (`/file-upload/*`, `/mesh-generation/*`, `/auto-rigging/*`, `/retopology/*`, `/segmentation/*`, `/uv-unwrapping/*`, `/motion/*`) now require `verify_api_key` when `api_key_required` is enabled; CORS and TrustedHost middleware are opt-in via explicit `cors_origins` instead of wildcard `["*"]` (`backend/api/routers/*`, `backend/api/main_multiworker.py`, `backend/core/config.py`, `backend/config/system.yaml`).
- Backend data integrity: file delete now also removes the SQLite asset row and clears workspace/operation references to the deleted asset (`backend/api/routers/file_upload.py`, `backend/core/scheduler/database_manager.py`).
- Backend resource bounds: workflow runner cache capped at 64 entries with FIFO eviction (`backend/api/routers/workflows.py`); Redis file-store metadata TTL set to 24h (`backend/api/main_multiworker.py`); `sanitize_error_message` redacts `/app/`, `/root/`, `/usr/` paths (`backend/api/dependencies.py`); dead commented config blocks removed (`backend/core/config.py`).
- Rate limiting disabled by default (`rate_limit_enabled: false`, `rate_limit_per_minute: 0`) per operator request.

## 2026-12-05

- Workflows (Phase 2): added isolated backend workflow services (`backend/services/workflows.py`), SQLite tables/repositories (`WorkflowDefinitionModel`, `WorkflowRevisionModel`, `WorkflowRunModel`, `WorkflowNodeAttemptModel` in `database_models.py`/`database_manager.py`), `/api/v1/workflows` router (`backend/api/routers/workflows.py`) registered in both single-worker and multi-worker apps with startup orphan recovery, `graphlib.TopologicalSorter` DAG validation, `TEXT` prompt handoff, sequential scheduler-backed execution with fail-fast/cancel/retry, `backend/tests/test_workflows_api.py`, plus interactive `Image`/`Mesh`/`Text` input cards, drag-and-drop upload, and state-colored `MiniMap` in `WorkflowEditorPage.tsx`/`WorkflowNodeCard.tsx`.
- Workflows (Phase 1): added the `/workspace/workflows` node graph editor skeleton (`features/workspace/Workflows/WorkflowEditorPage.tsx`, `WorkflowNodeCard.tsx`, `workflowCore.ts`, `workflow-canvas.css`), `Nodes` item in `LeftNavigation.tsx`, route allowlist in `workspaceRouteContract.ts`, `WorkflowEditorPage` overlay in `WorkspaceShell.tsx`, and dark-theme Sonner `<Toaster>` in `components/Providers.tsx` using existing `@xyflow/react@12.12.0` with non-overlapping node spawn, responsive mobile/tablet drawers, `sessionStorage` draft persistence, and hidden attribution (static Phase 1 catalog; backend wiring deferred to Phase 2/3).
- Docker: reordered `Dockerfile` and `Dockerfile.runpod` to install system, frontend (`package.json`/`bun.lock`), and backend/CUDA dependencies before `COPY . .`, followed by the production Next.js build so app-code/addon rebuilds reuse cached environment layers.

## 2026-12-04

- Setup: added explicit `base` (default), `--cpu`, and `--cuda` modes; removed hardware-driven install selection and obsolete `--auto`/`--gpu` behavior; added fail-closed required-wheel handling, `manager.sh` default `--cuda` forwarding, and `scripts/build.sh` manual source-build fallback. Docker now selects CUDA mode explicitly on a CUDA 12.4 devel image without requiring a physical build-host GPU. Files: `scripts/setup.sh`, `scripts/build.sh`, `scripts/lib/compute_mode.sh`, `backend/scripts/install.sh`, `manager.sh`, `Dockerfile`, `Dockerfile.runpod`, `docker-compose.yml`, `.github/workflows/docker-ci.yml`, `.github/workflows/backend-runtime-ci.yml`, `backend/scripts/build_docker.sh`, `README.md`, `Docs/ARCHITECTURE.md`.

# Changelog

> **Purpose:** Concise log of recent meaningful shipped changes (keep the latest 3 dates only).  
> **Contents:** Summary of shipped features, fixes, and affected files; architectural decisions belong in `Docs/DECISIONS.md` and current facts in `Docs/MEMORY.md`.

## 2026-12-06

- Workflows (Phase 3 & 4 + Output & YAML Params): wired the Node Workflow Editor to `/api/v1/workflows` (`services/apiClient.ts`, `workflowCore.ts`, `WorkflowEditorPage.tsx`, `WorkflowNodeCard.tsx`), consolidated canvas overrides into `app/globals.css`, added terminal `output_mesh` sink node (`Output` category) with result preview stage and `Open in 3D` Mesh Viewer handoff (no duplicate mesh download controls), and dynamically synthesized extra model parameters (`seed`, `output_format`, `texture_resolution`, `enable_pbr`, `delight`, `material_style`, `target_polycount`, `poly_type`) from `models.yaml` capabilities into workflow Node Mode (`useDefaultSkipKeys={false}` in `ModelAdvancedParams.tsx`). Completed Phase 4 audit fixes across backend scheduler dependencies, fail-fast/cancel/idempotency, ref-stabilized drag callbacks, CSS containment, and `motion-safe` spinners.

## 2026-12-05

- Workflows (Phase 2): added isolated backend workflow services (`backend/services/workflows.py`), SQLite tables/repositories (`WorkflowDefinitionModel`, `WorkflowRevisionModel`, `WorkflowRunModel`, `WorkflowNodeAttemptModel` in `database_models.py`/`database_manager.py`), `/api/v1/workflows` router (`backend/api/routers/workflows.py`) registered in both single-worker and multi-worker apps with startup orphan recovery, `graphlib.TopologicalSorter` DAG validation, `TEXT` prompt handoff, sequential scheduler-backed execution with fail-fast/cancel/retry, `backend/tests/test_workflows_api.py`, plus interactive `Image`/`Mesh`/`Text` input cards, drag-and-drop upload, and state-colored `MiniMap` in `WorkflowEditorPage.tsx`/`WorkflowNodeCard.tsx`.
- Workflows (Phase 1): added the `/workspace/workflows` node graph editor skeleton (`features/workspace/Workflows/WorkflowEditorPage.tsx`, `WorkflowNodeCard.tsx`, `workflowCore.ts`, `workflow-canvas.css`), `Nodes` item in `LeftNavigation.tsx`, route allowlist in `workspaceRouteContract.ts`, `WorkflowEditorPage` overlay in `WorkspaceShell.tsx`, and dark-theme Sonner `<Toaster>` in `components/Providers.tsx` using existing `@xyflow/react@12.12.0` with non-overlapping node spawn, responsive mobile/tablet drawers, `sessionStorage` draft persistence, and hidden attribution (static Phase 1 catalog; backend wiring deferred to Phase 2/3).
- Docker: reordered `Dockerfile` and `Dockerfile.runpod` to install system, frontend (`package.json`/`bun.lock`), and backend/CUDA dependencies before `COPY . .`, followed by the production Next.js build so app-code/addon rebuilds reuse cached environment layers.

## 2026-12-04

- Setup: added explicit `base` (default), `--cpu`, and `--cuda` modes; removed hardware-driven install selection and obsolete `--auto`/`--gpu` behavior; added fail-closed required-wheel handling, `manager.sh` default `--cuda` forwarding, and `scripts/build.sh` manual source-build fallback. Docker now selects CUDA mode explicitly on a CUDA 12.4 devel image without requiring a physical build-host GPU. Files: `scripts/setup.sh`, `scripts/build.sh`, `scripts/lib/compute_mode.sh`, `backend/scripts/install.sh`, `manager.sh`, `Dockerfile`, `Dockerfile.runpod`, `docker-compose.yml`, `.github/workflows/docker-ci.yml`, `.github/workflows/backend-runtime-ci.yml`, `backend/scripts/build_docker.sh`, `README.md`, `Docs/ARCHITECTURE.md`.

# Changelog

> **Purpose:** Concise log of recent meaningful shipped changes (keep the latest 3 dates only).  
> **Contents:** Summary of shipped features, fixes, and affected files; architectural decisions belong in `Docs/DECISIONS.md` and current facts in `Docs/MEMORY.md`.

## 2026-12-05

- Workflows (Phase 1): added the `/workspace/workflows` node graph editor skeleton (`features/workspace/Workflows/WorkflowEditorPage.tsx`, `WorkflowNodeCard.tsx`, `workflowCore.ts`, `workflow-canvas.css`), `Nodes` item in `LeftNavigation.tsx`, route allowlist in `workspaceRouteContract.ts`, `WorkflowEditorPage` overlay in `WorkspaceShell.tsx`, and dark-theme Sonner `<Toaster>` in `components/Providers.tsx` using existing `@xyflow/react@12.12.0` with non-overlapping node spawn, responsive mobile/tablet drawers, `sessionStorage` draft persistence, and hidden attribution (static Phase 1 catalog; backend wiring deferred to Phase 2/3).
- Docker: reordered `Dockerfile` and `Dockerfile.runpod` to install system, frontend (`package.json`/`bun.lock`), and backend/CUDA dependencies before `COPY . .`, followed by the production Next.js build so app-code/addon rebuilds reuse cached environment layers.

## 2026-12-04

- Setup: added explicit `base` (default), `--cpu`, and `--cuda` modes; removed hardware-driven install selection and obsolete `--auto`/`--gpu` behavior; added fail-closed required-wheel handling, `manager.sh` default `--cuda` forwarding, and `scripts/build.sh` manual source-build fallback. Docker now selects CUDA mode explicitly on a CUDA 12.4 devel image without requiring a physical build-host GPU. Files: `scripts/setup.sh`, `scripts/build.sh`, `scripts/lib/compute_mode.sh`, `backend/scripts/install.sh`, `manager.sh`, `Dockerfile`, `Dockerfile.runpod`, `docker-compose.yml`, `.github/workflows/docker-ci.yml`, `.github/workflows/backend-runtime-ci.yml`, `backend/scripts/build_docker.sh`, `README.md`, `Docs/ARCHITECTURE.md`.

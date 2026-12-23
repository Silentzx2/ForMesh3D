# Contributing

ForMesh3D is a personal, self-hosted 3D studio. Contributions should preserve the current architecture, keep changes scoped, and update the owning documentation when a contract changes.

## Before changing code

1. Read `AGENTS.md` and `Docs/MISTAKES.md`.
2. Read the relevant architecture, API, product, and UI references.
3. Inspect the target branch, implementation, callers, tests, and model manifest.
4. Preserve scheduler, worker, model adapter, workspace persistence, and API behavior unless the task explicitly changes them.
5. Add focused tests and update the relevant docs in the same change.

## Development baseline

- Linux.
- Python 3.10 for the backend and MCP service.
- Node.js 24.21.x, npm 11.19.x, and Bun 1.4.2.
- Git with submodule support.
- A compatible NVIDIA driver and GPU for model inference.

## Setup

```bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bun install --frozen-lockfile
bash scripts/setup.sh
```

The default setup installs core dependencies. Select one explicit backend mode when needed:

```bash
bash scripts/setup.sh --cpu
bash scripts/setup.sh --cuda
```

CPU mode installs CPU PyTorch. CUDA mode installs the PyTorch 2.6.0 and CUDA 12.4 model stack. A physical GPU is not required to install CUDA packages; a compatible host driver and visible GPU are required for inference. Initialize third-party source with `--recurse-submodules` or `git submodule update --init --recursive`.

Start and stop services with `bash scripts/start.sh` and `bash scripts/stop.sh`. Startup manages Redis, FastAPI, the frontend, and the standalone MCP proxy when enabled.

## Code ownership

### Backend

- Model adapters: `backend/adapters/`.
- FastAPI entrypoints and routers: `backend/api/`.
- Scheduler, resource planning, factory, and persistence: `backend/core/scheduler/`.
- Canonical model registry: `backend/config/models.yaml`.
- Per-model parameter schemas: `backend/config/models/<model_id>.yaml`.
- Upstream source and checkpoint loading: `backend/core/utils/upstream.py`.
- GPU diagnostics and worker-scoped model patches: `patcher/`.

Keep adapter imports lazy. Preserve upstream source, licenses, and attribution. Declare model import targets and model metadata in the manifest. Do not add Python or TypeScript model registries. Auxiliary checkpoint requirements belong in `required_weight_paths`. When a feature needs a default model, mark one ready model with `default_for_feature: true`.

### Frontend

- App routes and shell: `app/`.
- Workspace panels, viewer, and workflows: `features/workspace/`.
- Shared UI: `components/`.
- API client: `services/apiClient.ts`.
- Workspace state: `features/workspace/store/`.
- Design tokens: `app/style.css` (tokens/base), `app/effect.css` (visual effects), `app/animation.css` (motion).

Use existing components and CSS tokens. Model controls must be driven by API-delivered manifest metadata rather than hardcoded model IDs or parameter ranges.

## Verification

Frontend commands:

```bash
bun run test       # TypeScript check
bun test           # Bun unit tests
bun run lint       # ESLint
bun run build      # Production build
```

Run the checks relevant to the changed files. The CI definitions in `.github/workflows/` are authoritative for automated commands. Backend checks include model manifest, adapter-target, parameter-validation, and workspace/motion contracts.

A passing CPU test run does not prove GPU inference, output quality, or performance. Record the GPU, driver, CUDA/PyTorch versions, checkpoint revision, effective parameters, and output checks for model validation.

## Pull requests

Include:

- What changed and why.
- Root cause for bug fixes.
- Tests and commands run, with results.
- GPU/runtime validation when applicable.
- Known limitations and compatibility changes.
- Screenshots for visible UI changes when useful.

Never commit credentials, access tokens, checkpoints, private URLs, or generated secrets.

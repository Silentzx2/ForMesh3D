# Contributing

ForMesh3D is a personal self-hosted 3D studio. Contributions should preserve the existing architecture, keep changes focused, and document any behavior or contract change.

## Before changing code

1. Read AGENTS.md.
2. Read the relevant architecture, API, and UI design references in Docs/.
3. Inspect the implementation, callers, tests, and manifest before adding new logic.
4. Preserve model adapters, generation endpoints, scheduler/worker behavior, and workspace persistence unless the task explicitly changes them.
5. Update the relevant documentation in the same change.

## Development baseline

- Linux.
- Python 3.10.
- Node.js 24.21.x and npm 11.19.x, or Bun (latest).
- NVIDIA GPU with a compatible CUDA/PyTorch environment for GPU inference.
- Git with submodule support.

## Setup

~~~bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bun install --frozen-lockfile
bash scripts/setup.sh
~~~

CPU-oriented development setup:

~~~bash
bash scripts/setup.sh --cpu
~~~

CPU setup does not enable GPU-only model inference. Third-party source is pinned as a Git submodule; initialize it with --recurse-submodules or git submodule update --init --recursive.

## Code ownership

### Backend

- Model adapters: backend/adapters/.
- FastAPI entrypoints and routers: backend/api/.
- Scheduler, resource planner, factory, and persistence: backend/core/scheduler/.
- Model configuration and adapter import targets: backend/config/models.yaml (the only model registry).
- Upstream source/checkpoint loading: backend/core/utils/upstream.py.
- GPU Doctor and worker-scoped model patches: patcher/.

Keep adapter imports lazy. Preserve upstream source, licenses, and attribution. Declare each model's import target and model-specific metadata in `backend/config/models.yaml`; do not add Python or TypeScript model registries. Declare auxiliary checkpoint requirements there as `required_weight_paths`; keep weight-readiness logic generic. When a feature has multiple enabled models and needs a default, mark exactly one with `default_for_feature: true`.

### Frontend

- App routes and shell: app/.
- Workspace features: features/workspace/.
- Shared UI: components/.
- API client: services/apiClient.ts.
- Workspace state: features/workspace/store/.
- Design tokens: app/globals.css.

Use existing CSS tokens and shared components. Keep model controls driven by API-delivered manifest capabilities/defaults rather than hardcoded model IDs.

## Verification

Run relevant CI checks before submitting changes.

Frontend:

~~~bash
bun install --frozen-lockfile
bun run test
bun run lint
bun test
bun run build
~~~

Backend: use the exact commands in .github/workflows/backend-runtime-ci.yml. The backend workflow also runs canonical model-manifest, adapter-target, runtime-probe, and parameter-precedence regression tests. Keep the YAML manifest contract covered when changing model registration.

A passing CPU CI run does not prove full GPU inference, model quality, or performance. Record actual hardware/runtime/checkpoint details for model validation.

## Pull requests

Include:

- What changed and why.
- Root cause for bug fixes.
- Verification performed and results.
- GPU/runtime validation, if applicable.
- Known limitations or compatibility changes.
- Screenshots for visible UI changes when useful.

Never commit credentials, access tokens, model checkpoints, private URLs, or generated secrets.

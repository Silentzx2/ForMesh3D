![ForMesh3D: AI-powered 3D asset studio](assets/banner.png)

<h1 align="center">ForMesh3D</h1>

<p align="center">
  <strong>ForMesh3D</strong> brings production-grade AI 3D pipelines and practical mesh tools together in one self-hosted studio. Turn a reference image into a clean, game-ready 3D asset with <strong>quad/triangle retopology, UV unwrapping, PBR texturing, semantic segmentation, auto-rigging, and motion synthesis</strong>, backed by a FastAPI scheduler, isolated model adapters, SQLite persistence, and a Three.js viewport. Run it on your own Linux workstation or GPU server and install only the checkpoints you need.
</p>

<p align="center">
  <img alt="Version 1.0.0" src="https://img.shields.io/badge/Version-1.0.0-503BE3?style=for-the-badge&labelColor=181818" />
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-181818?logo=next.js&logoColor=F5C542" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-181818?logo=react&logoColor=F5C542" />
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-181818?logo=typescript&logoColor=F5C542" />
  <img alt="FastAPI" src="https://img.shields.io/badge/API-FastAPI-181818?logo=fastapi&logoColor=F5C542" />
  <img alt="Python 3.10" src="https://img.shields.io/badge/Python-3.10-181818?logo=python&logoColor=F5C542" />
</p>

## Optional MCP Server

ForMesh3D includes a Python 3.10 FastMCP server using Streamable HTTP. Its listener is supervised as a separate process in the existing container. Until a personal Bearer token is generated and enabled, requests to `/mcp` return HTTP 404; missing or invalid tokens never receive an authentication challenge. Generate or rotate the one-time token from the header's **MCP** card. Remote access requires HTTPS through a trusted reverse proxy.

The 30-tool allowlist (29 canonical tools plus a deprecated upload alias) includes model/feature discovery, remote scheduler resource status, workspace/job/operation status, validated workflows, HTTPS asset upload/download, seven asynchronous mesh composite tools, and motion submission. Mesh tools validate and enqueue workflows, then return a canonical `run_id`; the agent polls the workflow and resolves the output asset to a `file_id`. Motion returns a scheduler `job_id` and optional `operation_id`. Independent read-only calls may run in parallel; dependent mutations remain sequential. Remote GPU/VRAM admission and placement stay with the backend scheduler—client-local VRAM is never passed to tools. See [MCP setup](mcp/formesh-mcp/README.md), [client guide](mcp/formesh-mcp/docs/CLIENT_SETUP.md), and [capability matrix](mcp/formesh-mcp/docs/CAPABILITY_MATRIX.md).

## Enabled model lineup

The canonical model list lives in `backend/config/models.yaml`. Enabled by default:

| Workflow | Enabled models |
|---|---|
| Image to raw mesh | Hunyuan3D 2.1 Shape, Hunyuan3D 2.0 Mini Turbo, TripoSR, TripoSG, TRELLIS |
| Image to textured mesh | Stable Fast 3D |
| Image-guided texture painting | Hunyuan3D Paint 2.1, Hunyuan3D Paint 2.0, TripoSR Paint, TRELLIS Paint |
| Retopology | TriFlow |
| UV unwrapping | PartUV |
| Segmentation | PartField |
| Auto-rigging | SkinTokens, UniRig |
| Text to motion | ARDY |

- **Temporarily unstable:** Direct3D-S2 stays in the repo but is disabled in `models.yaml` while its full inference, refiner, and VAE-to-mesh path is unreliable.
- **Disabled and retained:** Pixal3D, TRELLIS.2, TaoFlowForge, TRELLIS.2 Paint, TRELLIS Text Paint, and Hi3D v1.0 (`mesh_refinement`, backend-wired pending UI and GPU validation) are hidden from selection. Having a model configured does not mean its weights are downloaded or validated on your GPU.

## Features

<p align="center">
  <img alt="Generate" src="https://img.shields.io/badge/GENERATE-F5C542?style=flat-square&labelColor=181818" />
  <img alt="3D viewport" src="https://img.shields.io/badge/3D%20VIEWPORT-9A9A9A?style=flat-square&labelColor=181818" />
  <img alt="PBR tools" src="https://img.shields.io/badge/PBR%20TOOLS-F5C542?style=flat-square&labelColor=181818" />
  <img alt="Workspace" src="https://img.shields.io/badge/WORKSPACE-6B6D75?style=flat-square&labelColor=181818" />
</p>

<p align="center">
  <img src="assets/workspace-screenshot-1.png" alt="ForMesh3D workspace with 3D viewport and tool panels" width="100%" />
</p>

<h3 align="center">Node Workflow Editor (<code>/workspace/workflows</code>)</h3>

<p align="center">
  <img src="assets/workflows-screenshot.png" alt="ForMesh3D Node Workflow Editor with multi-stage 3D DAG pipeline, MiniMap, and dynamic YAML-driven Node Inspector" width="100%" />
</p>

<p align="center">
  <em>Chain multi-stage AI 3D pipelines visually — from reference image &amp; prompt through 3D generation, PBR texturing, quad retopology, and terminal mesh preview.</em>
</p>

- **Typed DAG Canvas &amp; MiniMap:** Connect `IMAGE`, `MESH`, and `TEXT` ports across `Inputs` (`Image Input`, `Mesh Input`, `Text Prompt`), `Generation` (`Image to 3D`, `Texture / PBR`), `Mesh Processing` (`Retopology`, `UV Unwrap`, `Segmentation`, `Auto-Rig`), and `Output` (`Preview / Output Mesh`) with client &amp; server cycle/port validation and drag-and-drop uploads.
- **Dynamic `models.yaml` Inspector:** Node parameters load live from the backend catalog and YAML capabilities, surfacing model-specific inference settings alongside `Seed`, `Output Format`, `Texture Resolution`, `Enable PBR`, `Delight`, `Material Style`, `Target Polycount`, and `Poly Type`.
- **SQLite Runs &amp; 3D Viewport Handoff:** Workflows version as `formesh3d.workflow` v1 JSON, execute sequentially through the scheduler with cancel/retry, fail-fast, and idempotency tracking, and open terminal `Preview / Output Mesh` assets straight into the 3D Viewport.

| Feature | What it provides |
|---|---|
| **Generate Panel** | Upload a reference image or mesh, pick an enabled model, tune parameters, and queue jobs. |
| **Model-aware controls** | Advanced settings load dynamically from `models.yaml` (resolutions, sampler steps, toggles) with no hardcoded UI. |
| **Interactive 3D viewport** | Inspect OBJ, GLB/GLTF, FBX, STL, and PLY meshes in Three.js with quad wireframes, 7 shading modes, camera triad, and mesh stats. |
| **Texture & PBR tools** | Generate or paint image-guided textures and PBR maps directly onto workspace meshes. |
| **Mesh processing** | Run TriFlow retopology, PartUV unwrapping, and PartField segmentation from dedicated panels. |
| **Character workflow** | Auto-rig characters with SkinTokens or UniRig, generate motion with ARDY, preview clips live, and export animated GLBs. |
| **Rig Mode (browser-only)** | Place bones by clicking the viewport (left/right pairs mirror on add), assign humanoid roles, CPU-bind basic skin weights, retarget the bundled CC0 Quaternius animation library in place, and export rigged or animated GLBs — no Blender, GPU, or cloud service. |
| **Node Workflows** | Build, validate, save, import/export, and run sequential DAG pipelines (`Image Input`, `Mesh Input`, `Text Prompt`, `Image to 3D`, `Texture / PBR`, `Retopology`, `UV Unwrap`, `Segmentation`, `Auto-Rig`, `Preview / Output Mesh`) with dynamic `models.yaml` parameters. |
| **Workspace assets** | Organize base and derived meshes per workspace, switch active assets, and share direct workspace URLs. |
| **Tool Results** | Browse source-scoped Retopology, Rigging, Segment, and Texture outputs in a lazy-loaded rail with one-click load and download. |
| **Export** | Export single meshes (`GLB`, `OBJ`, `STL`, `PLY`, `FBX`) with custom names, or download selected categories as a `.tar.gz` archive. |
| **Jobs, logs & resources** | Watch queued/running jobs, live server logs, and GPU/VRAM usage right in the studio. |
| **Persistent storage** | Save workspace metadata, asset lineage, operations, and job history in backend SQLite instead of browser storage. |

The layout takes inspiration from focused 3D tools like Tripo AI (clean tool rail, contextual panels, central viewport), with no affiliation.

## How it works

~~~mermaid
flowchart TD
    USER["User"] --> STUDIO["Next.js Studio"]
    STUDIO --> CLIENT["Typed API client"]
    CLIENT --> API["FastAPI /api/v1"]
    API --> REGISTRY["Model manifest<br/>models.yaml"]
    API --> SCHEDULER["Scheduler and job queue"]
    SCHEDULER --> FACTORY["Model factory"]
    FACTORY --> ADAPTER["Model adapter<br/>isolated execution"]
    ADAPTER --> UPSTREAM["Upstream pipeline<br/>+ local checkpoints"]
    UPSTREAM --> OUTPUT["Generated mesh or tool output"]
    OUTPUT --> STORAGE["Workspace storage"]
    STORAGE --> DB[("SQLite state")]
    DB --> API
    STORAGE --> API
    API --> CLIENT
    CLIENT --> STUDIO
~~~

### Runtime modes

- **Single-worker:** `backend/api/main_singleworker.py` runs the API and scheduler together.
- **Multi-worker:** `backend/api/main_multiworker.py` coordinates jobs over Redis with a separate scheduler worker.
- **Viewport:** Meshes render locally in the browser with Three.js (no server-side WebSocket/WebRTC streaming).

## Quick start

### Requirements

- Linux workstation or server with Python 3.10
- Node.js, npm, or Bun (frontend package manager)
- Git with submodule support
- NVIDIA GPU + compatible CUDA/PyTorch setup for GPU inference, plus disk space for checkpoints and assets

### Install & start

Clone the repository with its pinned third-party source, then choose one installation mode:

~~~bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bash scripts/setup.sh                 # base: core application dependencies, no PyTorch/model stack
bash scripts/setup.sh --cpu           # CPU PyTorch for lightweight CPU development
bash scripts/setup.sh --cuda          # PyTorch 2.6.0 + CUDA 12.4 model stack
bash scripts/start.sh
~~~

- **Base (default):** installs core application dependencies without PyTorch or model-specific GPU packages (UI/API development).
- **CPU (`--cpu`):** installs CPU PyTorch and core dependencies; skips CUDA-only model packages (no GPU inference).
- **CUDA (`--cuda`):** installs PyTorch `2.6.0+cu124`, model requirements, and prebuilt extension wheels from the project's `Wheels` release. Requires Python 3.10, Linux x86_64, and CUDA 12.4 (`nvcc` — install via `bash scripts/cuda_installer.sh` on Ubuntu or the official [CUDA 12.4 Toolkit](https://developer.nvidia.com/cuda-12-4-0-download-archive)).

**CUDA & wheel notes:**

- **Explicit mode selection:** setup never infers CUDA from `nvidia-smi`. CUDA packages can be installed without a physical GPU; a compatible host driver and GPU are required only when running inference.
- **Toolkit check:** if CUDA validation fails, run `bash scripts/cuda_installer.sh` (Ubuntu) or install the official [CUDA 12.4 Toolkit](https://developer.nvidia.com/cuda-12-4-0-download-archive) (`nvcc`), and match Python 3.10.
- **Wheels & source-build fallback:** if a cached wheel is corrupt, delete that file from `backend/thirdparty/wheels/` and rerun `bash scripts/setup.sh --cuda`. If prebuilt wheels do not match your CUDA/PyTorch setup, run the manual source-build fallback:
  ```bash
  bash scripts/build.sh
  ```
  *(Never invoked automatically by `scripts/setup.sh`.)*
- **Flags:** `--auto`, `--gpu`, and `--skip-cuda` are obsolete and rejected. Use `--non-interactive` for unattended runs.

### Docker build & setup

Portable all-in-one image (Redis, Scheduler, private FastAPI `7842`, Next.js `3000`). The container stays idle; you start/stop services manually from a terminal inside it.

**Fresh Ubuntu GPU host setup (one-time):** Make sure `nvidia-smi` and Docker (`docker compose version`) work on your host, install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), then configure Docker for GPU access:

~~~bash
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
~~~

Build, verify GPU, and run ForMesh3D:

~~~bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git   # plain `git clone` also works (submodule is fetched during build)
cd ForMesh3D
docker compose up -d --build            # or: docker build -t formesh3d:latest .
docker exec formesh3d nvidia-smi        # verify GPU inside the container
docker exec -it formesh3d bash          # open a terminal inside the container
nano .env                               # paste your API keys (e.g. HF_TOKEN, OPENAI_API_KEY, P3D_API_KEY); .env is pre-created as a demo file from .env.example
bash backend/scripts/download_models.sh # one-time: weights go to the persistent formesh3d_pretrained volume
bash scripts/start.sh                   # start Redis + backend + frontend
bash scripts/stop.sh                    # stop everything
~~~

Plain `docker run` equivalent:

~~~bash
docker run -d --init --gpus all --shm-size=8g --name formesh3d -p 127.0.0.1:3000:3000 -e NEXT_HOST=0.0.0.0 \
  -v formesh3d_storage:/app/backend/storage -v formesh3d_pretrained:/app/backend/pretrained \
  -v formesh3d_cache:/root/.cache formesh3d:latest
~~~

The production image is built explicitly in CUDA mode by default (`--build-arg SETUP_MODE=cpu` for CPU-PyTorch mode, or `--build-arg SETUP_MODE=base` for the base dependency mode). Base/CPU modes also skip fetching the third-party model submodule. The CUDA 12.4 development image supplies `nvcc`, so image construction does not require a physical GPU. GPU inference at runtime requires a compatible NVIDIA driver on the host and the NVIDIA Container Toolkit/Docker GPU passthrough. The driver is not installed inside the image. Do not set `CUDA_VISIBLE_DEVICES=all` (invalid); `scripts/start.sh` detects runtime GPU visibility. For RunPod deployments, use `Dockerfile.runpod`.

| Service | Local URL |
|---|---|
| Studio | http://localhost:3000 |
| FastAPI | Internal only (proxied through the Studio UI) |
| Swagger UI | Not published by default (container-local only) |
| OpenAPI schema | Not published by default (container-local only) |

## Project structure

~~~text
ForMesh3D/
├── app/                       # Next.js routes and application shell
├── components/                # Shared UI primitives and providers
├── features/workspace/        # Workspace panels, viewer, state and tools
├── services/                  # Typed frontend API clients and persistence
├── backend/
│   ├── adapters/              # Model-specific inference adapters
│   ├── api/                   # FastAPI entrypoints and routers
│   ├── config/models.yaml     # Canonical model manifest
│   ├── core/scheduler/        # Queue, workers, model factory and DB
│   ├── services/              # Backend domain services
│   ├── storage/               # Runtime workspace data and SQLite DB
│   └── thirdparty/            # Pinned upstream source submodule
├── patcher/                   # GPU Doctor and worker-scoped model patches
├── scripts/                   # Setup, start, stop and validation scripts
├── Docs/                      # Maintained project documentation
└── assets/                    # README banner and screenshots
~~~

## Development and verification

Frontend checks (mirrored by `.github/workflows/frontend-ci.yml`):

~~~bash
bun run test
bun run lint
bun test
bun run build
~~~

Backend checks live in `.github/workflows/backend-runtime-ci.yml` (Python compilation, adapter/workspace/motion contract tests, shell syntax checks, and resolver tests). Note that CI checks do not test full GPU inference, output quality, or speed, which require local weights and a compatible GPU.

## Documentation

- [Architecture](Docs/ARCHITECTURE.md): system boundaries and execution flow.
- [ForMesh3D MCP Server](mcp/formesh-mcp/README.md): optional remote tool server, setup and capability limits.
- [Model YAML authoring guide](backend/config/models/README.md) & [example schema](backend/config/models/example.yaml): per-model parameter schema contract (`backend/config/models/<model_id>.yaml`).
- [API route guide](Docs/api-documentation.md): route groups and compatibility notes.
- [UI design system](Docs/DESIGN.md): workspace layout and interaction rules.
- [Product requirements](Docs/PRD.md): product scope and supported workflows.
- [Decisions](Docs/DECISIONS.md): current architecture decisions.
- [Changelog](Docs/CHANGELOG.md): recent implementation changes.
- [Project memory](Docs/MEMORY.md): concise current implementation facts.
- [Task tracker](Docs/TASKS.md): active limitations and follow-up work.
- [Third-party licenses](Docs/THIRD_PARTY_LICENSES.md): upstream model licenses and attribution notices (including `Powered by Hi3D 1.0` notice for Hi3D v1.0).
- [Contributing](CONTRIBUTING.md) and [agent rules](AGENTS.md).

ForMesh3D is a personal self-hosted project. When docs and runtime disagree, trust the current code, `backend/config/models.yaml`, and the live OpenAPI schema.

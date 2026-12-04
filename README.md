![ForMesh3D — AI-powered 3D asset studio](assets/banner.png)

<h1 align="center">ForMesh3D</h1>

<p align="center">A self-hosted 3D creation workspace for image-to-3D generation, mesh editing, and character workflows.</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-181818?logo=next.js&logoColor=F5C542" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-181818?logo=react&logoColor=F5C542" />
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-181818?logo=typescript&logoColor=F5C542" />
  <img alt="FastAPI" src="https://img.shields.io/badge/API-FastAPI-181818?logo=fastapi&logoColor=F5C542" />
  <img alt="Python 3.10" src="https://img.shields.io/badge/Python-3.10-181818?logo=python&logoColor=F5C542" />
  <img alt="Bun 1.4.2" src="https://img.shields.io/badge/Runtime-Bun_1.4.2-181818?logo=bun&logoColor=F5C542" />
</p>

ForMesh3D brings AI model pipelines and practical 3D tools into one local workspace. The browser-based studio communicates with a FastAPI backend, which manages model adapters, queued operations, workspace assets, and persistent state. Deploy it on a Linux machine or VPS and install only the model weights you intend to use.

## Enabled model lineup

The canonical registry is backend/config/models.yaml. These model entries are currently enabled on dev:

| Workflow | Enabled models |
|---|---|
| Image → raw mesh | Hunyuan3D 2.1 Shape, Hunyuan3D 2.0 Mini Turbo, TripoSR, TripoSG, TRELLIS |
| Image → textured mesh | Stable Fast 3D |
| Image-guided texture painting | Hunyuan3D Paint 2.1, Hunyuan3D Paint 2.0, TripoSR Paint, TRELLIS Paint |
| Retopology | TriFlow |
| UV unwrapping | PartUV |
| Segmentation | PartField |
| Auto-rigging | SkinTokens, UniRig |
| Text → motion | ARDY |

**Temporarily unstable:** Direct3D-S2 remains in the repository but is disabled in the model manifest while its full inference/refiner/VAE-to-mesh path is considered unreliable. It is not offered as a normal generation choice.

**Disabled and retained:** Pixal3D, TRELLIS.2, TaoFlowForge, TRELLIS.2 Paint, and TRELLIS Text Paint are not selectable. A configured model is not proof that its checkpoint is installed or that inference has been validated on a particular GPU.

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

| Feature | What it provides |
|---|---|
| **Generate Panel** | Upload a reference image or existing mesh, choose an enabled model, configure model-specific parameters, and submit generation. |
| **Model-aware controls** | Advanced settings are generated from the model manifest—resolution choices, sampler values, toggles, and numeric controls without per-model UI hardcoding. |
| **Interactive 3D viewport** | Inspect GLB/GLTF and supported mesh formats with local Three.js rendering, orbit controls, material modes, orientation tools, and mesh statistics. |
| **Texture & PBR tools** | Generate or paint textures with supported model adapters; available outputs depend on the selected model. |
| **Mesh processing** | Run AI retopology, UV unwrapping, and semantic segmentation through dedicated workspace panels. |
| **Character workflow** | Auto-rig with SkinTokens or UniRig, generate motion with ARDY, preview clips, and export animated GLB assets. |
| **Workspace assets** | Keep primary/source meshes associated with a workspace, switch the active mesh, and revisit work through workspace routes. |
| **Operation Outputs** | Inspect source-scoped Retopology, Rigging, Segment, and Texture results in lazy-loaded categories; load a retained mesh output into the existing viewport on demand. |
| **Export** | Use the viewport's single Export entry for an individual mesh (GLB, OBJ, STL, PLY, or FBX) or a selected-category workspace `.tar.gz` archive; animation clips keep their dedicated export controls. |
| **Jobs, logs & resources** | Inspect recent jobs, operation progress, server logs, and runtime/GPU status from the studio. |
| **Persistent storage** | Store workspace metadata, operations, assets, and job state on the backend rather than relying on temporary browser state. |

The interface takes inspiration from focused 3D creation products such as Tripo AI: a clear tool rail, contextual panels, a central viewport, and compact controls. This is design inspiration only, not an affiliation or product integration.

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

- **Single-worker:** backend/api/main_singleworker.py hosts the API and its scheduler/worker lifecycle.
- **Multi-worker:** backend/api/main_multiworker.py uses Redis-backed queue coordination and a separate scheduler process.
- **Viewport:** mesh files are loaded and rendered in the browser with Three.js. The current viewer is local; the removed WebSocket/WebRTC mesh-streaming design is not part of the architecture.

## Quick start

### Requirements

- Linux is the primary runtime target.
- Python 3.10.
- Node.js 24.21.x, npm 11.19.x, or Bun 1.4.x (the lockfile/package manager is Bun 1.4.2).
- Git with submodule support.
- NVIDIA GPU and a compatible CUDA/PyTorch environment for GPU inference.
- Disk space for selected model checkpoints and generated assets.

### Install

~~~bash
git clone --branch dev --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bun install --frozen-lockfile
bash scripts/setup.sh
~~~

For a CPU-oriented development setup:

~~~bash
bash scripts/setup.sh --cpu
~~~

CPU mode does not make GPU-only model inference available. Install checkpoints only for models you plan to use; the manifest does not download weights automatically.

### Start

~~~bash
bash scripts/start.sh
~~~

| Service | Local URL |
|---|---|
| Studio | http://localhost:3000 |
| FastAPI | http://localhost:7842 |
| Swagger UI | http://localhost:7842/docs |
| OpenAPI schema | http://localhost:7842/openapi.json |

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

Frontend checks (also run by the frontend CI workflow):

~~~bash
bun install --frozen-lockfile
bun run test
bun run lint
bun test
bun run build
~~~

Backend checks are defined by .github/workflows/backend-runtime-ci.yml. They include first-party Python compilation, selected adapter/workspace/motion contract tests, shell syntax checks, and resolver tests. Run that workflow's commands for the authoritative CI baseline.

These checks do not certify full GPU inference, model quality, or performance. Those require the relevant checkpoints, compatible hardware, and a recorded runtime test.

## Documentation

- [Architecture](Docs/ARCHITECTURE.md) — system boundaries and execution flow.
- [API route guide](Docs/api-documentation.md) — route groups and compatibility notes.
- [UI design system](Docs/DESIGN.md) — current workspace layout and interaction rules.
- [Product requirements](Docs/PRD.md) — product scope and supported workflows.
- [Decisions](Docs/DECISIONS.md) — current architecture decisions.
- [Changelog](Docs/CHANGELOG.md) — recent implementation changes.
- [Project memory](Docs/MEMORY.md) — concise current implementation facts.
- [Task tracker](Docs/TASKS.md) — active limitations and follow-up work.
- [Security](Docs/SECURITY.md) — self-hosting and input-safety guidance.
- [Contributing](CONTRIBUTING.md) and [agent rules](AGENTS.md).

ForMesh3D is a personal self-hosted project. When documentation and runtime behavior disagree, prefer the current source code, backend/config/models.yaml, and the live OpenAPI schema.

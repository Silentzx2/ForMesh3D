![ForMesh3D: AI-powered 3D asset studio](assets/banner.png)

<h1 align="center">ForMesh3D</h1>

<p align="center">
  <strong>A self-hosted AI 3D asset studio.</strong><br />
  Generate, process, inspect, and export 3D assets from reference images using a unified workspace.
</p>

<p align="center">
  <a href="https://formesh3d-preview.netlify.app/workspace/generate">
    <img alt="Live Preview on Netlify" src="https://img.shields.io/badge/NETLIFY-LIVE_PREVIEW-00C7B7?style=for-the-badge&logo=netlify&logoColor=white" />
  </a>
</p>

<p align="center">
  <a href="https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb">
    <img alt="Open ForMesh3D testing notebook in Google Colab" src="https://colab.research.google.com/assets/colab-badge.svg" />
  </a>
  <a href="https://www.kaggle.com/kernels/welcome?src=https://github.com/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb">
    <img alt="Open ForMesh3D testing notebook in Kaggle" src="https://kaggle.com/static/images/open-in-kaggle.svg" />
  </a>
</p>


<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-181818?logo=next.js&logoColor=F5C542" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-181818?logo=react&logoColor=F5C542" />
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-181818?logo=typescript&logoColor=F5C542" />
  <img alt="FastAPI" src="https://img.shields.io/badge/API-FastAPI-181818?logo=fastapi&logoColor=F5C542" />
  <img alt="Python 3.10" src="https://img.shields.io/badge/Python-3.10-181818?logo=python&logoColor=F5C542" />
</p>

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

| Feature | Description |
|---|---|
| **Generate panel** | Upload a reference image or mesh, select an enabled model, configure parameters, and queue jobs. |
| **Agent mode (Beta)** | Hosted OpenAI-compatible assistant (`/workspace/agent`, `/c/<id>`) with streaming chat, reasoning-effort control, workspace-scoped image/mesh references, one-time destructive approvals, operation/job status, SQLite history, and docs search. |
| **Model-aware controls** | Load model settings and parameter schemas from the backend catalog and YAML configuration. |
| **3D viewport** | Inspect OBJ, GLB/GLTF, FBX, STL, and PLY assets with wireframes, shading modes, camera controls, and mesh statistics. |
| **Texture and PBR** | Generate image-guided textures and PBR maps for workspace meshes. |
| **Mesh processing** | Run retopology, UV unwrapping, and semantic segmentation. |
| **Static mesh LOD** | Generate one to three lower-detail levels from a persisted static mesh, inspect measured geometry/QA metadata, and export through the existing Mesh Viewer export flow. |
| **Collision generator** | Generate static-mesh convex decompositions (`coacd==1.0.14`), single convex hulls, or primitive proxies (`box`, `sphere`, `capsule`), preview them via a non-destructive viewport overlay, and export through Mesh Viewer Export. |
| **Texture baking** | Bake high-poly Normal (`OpenGL +Y` / `DirectX -Y`), AO, Curvature, Base Color, and `ORM` maps onto UV0 low-poly meshes via Blender Cycles (`blender_bake`) with non-destructive viewport preview. |
| **Character tools** | Auto-rig characters, generate motion, preview clips, and export animated GLBs. |
| **Browser Rig Mode** | Place bones, assign humanoid roles, bind basic skin weights, retarget bundled CC0 animations, and export rigged assets. |
| **Node workflows** | Build, validate, save, import, export, and execute sequential DAG pipelines. |
| **Workspace assets** | Organize source and derived assets, switch active meshes, and use workspace URLs. |
| **Tool results** | Browse retopology, rigging, segmentation, texture, LOD, collision, and bake outputs. |
| **Export** | Export GLB, OBJ, STL, PLY, and FBX files, package Game Engine bundles (Unreal 5, Unity, Godot 4, Generic glTF), or download selected categories as a TAR.GZ archive. |
| **Jobs and resources** | Monitor job state, server logs, GPU usage, and VRAM. |
| **Persistent storage** | Store workspace metadata, asset lineage, operations, and job history in backend SQLite. |

## Agent page and mode — Beta

> **Beta status:** Agent mode is in active beta. Tool selection, hosted-provider compatibility, and generated responses may change as the feature is validated. Keep the backend API key server-side and verify consequential tool results in the workspace.


Open Agent from the first item in the left tool rail or the **Agent** shortcut in the top header (`/workspace/agent`).

- **History rail:** recent chat threads stored in SQLite (`agent_conversations`), addressed by `/c/<conversation_id>` URLs, with new-chat and delete controls that remove the database record.
- **Chat pane:** streams tokens over SSE (`POST /api/v1/agent/chat/stream`) from the hosted OpenAI-compatible Agent API, with copyable responses, collapsible reasoning output, starter prompts, an agent plan checklist, stop and new chat, and a `PromptInput` composer with context actions and `/` commands.
- **Attachments and reasoning effort:** drag-drop or pick an image/mesh to upload through the normal upload routes and attach its file/asset ID to the prompt; reasoning effort (`off`/`auto`/`low`/`medium`/`high`) is the only generation control, available in Agent Settings and the composer.
- **Workspace uploads:** reuse an existing workspace upload or attach one image and one mesh per turn. Both references must belong to the same workspace; duplicate same-kind attachments are not silently accepted.
- **Approvals and execution:** destructive tool approvals are single-use and can be reconciled against durable server state after an uncertain response; activity distinguishes running, completed, failed, and cancelled work.
- **Chat-only surface:** Agent chat does not embed or automatically open a 3D viewer. Existing workspace viewer navigation occurs only after an explicit user request.
- **Workflow approval:** prompts mentioning `workflow` pause at a tool-approval card (`formesh3d.workflow.run`) with approve/deny actions.
- **Context meter:** when the hosted provider reports a context window for the active model, the header pill shows estimated context use against that metadata-derived limit and expands to a system prompt / conversation / agent plan breakdown; **Compact** calls the backend conversation compaction route.
- **Responsive behavior:** below `md` the history rail is hidden and the chat pane fills the view.
- **Project knowledge retrieval:** `search_project_docs` searches indexed ForMesh3D docs (SQLite FTS5 + BM25) on demand.

<p align="center">
  <img src="assets/agent-panel-screenshot.png" alt="ForMesh3D Agent panel chat, plan, and context meter" width="100%" />
</p>

**Hosted API setup:** the Agent uses only a hosted OpenAI-compatible HTTPS API. Configure the endpoint URL and model ID in **Agent Settings** (persisted in SQLite via explicit **Save**) and set `AGENT_API_KEY` in the server `.env` (never sent to the browser). Context window, output limits, and reasoning support are resolved dynamically from the provider's model metadata and cached; sampling parameters are not exposed or hardcoded. Responses depend on the configured hosted model and its tool-calling quality. CI covers static checks only; live hosted inference is verified only when a valid key is configured.

## Node Workflow Editor

<p align="center">
  <img src="assets/workflows-screenshot.png" alt="ForMesh3D Node Workflow Editor" width="100%" />
</p>

Create multi-stage pipelines using typed `IMAGE`, `MESH`, and `TEXT` ports.

- **Inputs:** Image Input, Mesh Input, and Text Prompt.
- **Generation:** Image to 3D and Texture / PBR.
- **Mesh processing:** Retopology, UV Unwrap, Segmentation, and Auto-Rig.
- **Output:** Preview / Output Mesh.
- **Dynamic inspector:** Model parameters are loaded from backend catalog metadata and YAML capabilities.
- **Execution:** Workflows use versioned `formesh3d.workflow` v1 definitions and run sequentially through the scheduler.

## How it works

```mermaid
flowchart TD
    USER["User"] --> STUDIO["Next.js Studio"]
    STUDIO --> CLIENT["Typed API client"]
    CLIENT --> API["FastAPI /api/v1"]
    API --> REGISTRY["Model manifest and parameter schemas"]
    API --> SCHEDULER["Scheduler and job queue"]
    SCHEDULER --> FACTORY["Model factory"]
    FACTORY --> ADAPTER["Model adapter"]
    ADAPTER --> UPSTREAM["Upstream pipeline and checkpoints"]
    UPSTREAM --> OUTPUT["Generated mesh or tool output"]
    OUTPUT --> STORAGE["Workspace storage"]
    STORAGE --> DB[("SQLite state")]
    DB --> API
    STORAGE --> API
    API --> CLIENT
    CLIENT --> STUDIO
```

### Runtime modes

- **Single-worker:** `backend/api/main_singleworker.py` runs the API and scheduler together.
- **Multi-worker:** `backend/api/main_multiworker.py` coordinates jobs through Redis and a separate scheduler worker.
- **Viewport:** Three.js renders meshes locally in the browser. It does not use server-side WebSocket or WebRTC streaming.

## Model catalog

`backend/config/models.yaml` is the canonical model registry. Per-model parameter schemas are maintained under `backend/config/models/`.

The registry covers image-to-3D generation, image-guided painting, segmentation, retopology, UV unwrapping, rigging, motion generation, and refinement. Model registration does not guarantee runtime readiness. Check the live model catalog for enabled status, checkpoint availability, compatibility, and feature readiness.

Some entries are explicitly marked unsupported or unstable in the registry. Treat the model manifest and live readiness response as authoritative.

## MCP integration

ForMesh3D includes a Python 3.10 FastMCP server using Streamable HTTP and a personal Bearer token.

- The public MCP endpoint is the Studio's `/mcp` route; the service listens on an internal loopback port only.
- FastAPI entrypoints retain a private `/mcp` mount; remote clients use the Studio `/mcp` route only.
- MCP protocol requests require the personal token.
- Generate or rotate the personal Bearer token from the Studio header's **Connect** control, copy the generated `mcp.json` block, then restart or reload your AI agent.
- Point Cloudflare Tunnel or your reverse proxy only at the Studio on port `3000`; `FORMESH_MCP_PORT` is internal and is not a client-facing port.

The allowlisted tools cover health, model and feature discovery, scheduler resources, workspaces, jobs, operations, workflows, asset transfer, asynchronous mesh operations, and motion submission. Mesh operations return a workflow run ID. Motion submission returns a scheduler job ID and optional operation ID.

The backend scheduler remains authoritative for GPU admission and placement.

- [MCP server guide](mcp/formesh-mcp/README.md)
- [MCP client setup](mcp/formesh-mcp/CLIENT_SETUP.md)

## Quick start

### Requirements

- Linux workstation or server.
- Python 3.10 for the backend and MCP process.
- Node.js 24.21.x, npm 11.19.x, and Bun 1.4.2.
- Git with submodule support.
- A compatible NVIDIA driver and GPU for GPU inference. CPU mode is available for lightweight development.

### Install and start

```bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bun install --frozen-lockfile

bash scripts/setup.sh
bash scripts/start.sh
```

Select an explicit backend runtime mode when required:

```bash
bash scripts/setup.sh --cpu
bash scripts/setup.sh --cuda
```

The default setup installs core application dependencies without the PyTorch model stack. CPU mode installs CPU PyTorch. CUDA mode installs the pinned PyTorch 2.6.0 and CUDA 12.4 model stack with compatible wheels.

A physical GPU is not required to install CUDA packages. A compatible host driver and visible GPU are required for inference.

### Docker and container tools

`docker-compose.yml` builds the all-in-one image and publishes only the Studio on `127.0.0.1:3000`. The MCP listener stays on container loopback and is reached through the Studio's `/mcp` proxy route; FastAPI port `7842` is not published. Persistent volumes hold workspace data, checkpoints, and cache.

```bash
docker compose up -d --build
docker exec -it formesh3d bash

# Download configured model checkpoints inside the container
bash backend/scripts/download_models.sh

# Start or stop the application
bash scripts/start.sh
bash scripts/stop.sh
```

The container uses `NEXT_HOST=0.0.0.0` so the host port mapping can reach Next.js. The host port mapping controls Studio exposure. FastAPI remains inside the container network. For RunPod, use `Dockerfile.runpod`.

### CUDA installation and wheel build

- CUDA installation is explicit. Setup does not infer the install mode from `nvidia-smi`.
- CUDA mode targets Python 3.10, PyTorch 2.6.0, and CUDA 12.4.
- On Ubuntu, run `bash scripts/cuda_installer.sh` to install or select the CUDA 12.4 toolkit.
- `bash scripts/build.sh` is a manual source-build fallback. Setup does not invoke it automatically.
- The legacy flags `--auto`, `--gpu`, and `--skip-cuda` are obsolete. Use `--base`, `--cpu`, or `--cuda`.

## Cloud testing notebook

Use [`Notebook/ForMesh3D.ipynb`](Notebook/ForMesh3D.ipynb) for cloud GPU testing on Kaggle or Google Colab. The notebook clones the repository, installs the CUDA stack, configures tunnels and model storage, downloads checkpoints through `backend/scripts/download_models.sh`, and starts ForMesh3D.

Click the **Open in Colab** or **Open in Kaggle** icon at the top of this README to import the notebook directly into your account, then select a GPU runtime and run the cells in order.

- [Open testing notebook in Google Colab](https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb)
- [Open testing notebook in Kaggle](https://www.kaggle.com/kernels/welcome?src=https://github.com/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb)

## Project structure

```text
ForMesh3D/
├── app/                       # Next.js routes and application shell
├── components/                # Shared UI primitives and providers
├── features/workspace/        # Workspace panels, viewer, state, and tools
├── services/                  # Typed frontend API clients and persistence
├── backend/
│   ├── adapters/              # Model-specific inference adapters
│   ├── api/                   # FastAPI entrypoints and routers
│   ├── config/models.yaml     # Canonical model manifest
│   ├── config/models/         # Per-model parameter schemas
│   ├── core/scheduler/        # Queue, workers, model factory, and DB
│   ├── services/              # Backend domain services
│   ├── storage/               # Runtime workspace data and SQLite DB
│   └── thirdparty/            # Pinned upstream source submodule
├── patcher/                   # GPU diagnostics and worker-scoped model patches
├── scripts/                   # Setup, start, stop, and validation scripts
├── Docs/                      # Maintained project documentation
├── PLANS/                     # Owner-approved feature implementation plans
└── assets/                    # README banner and screenshots
```

## Development and verification

Frontend CI is defined in `.github/workflows/frontend-ci.yml` and runs the frozen Bun install and TypeScript type-check (`bun run tsc --noEmit`). Backend CI is defined in `.github/workflows/backend-runtime-ci.yml` and performs Python compilation and shell syntax validation.

Repository test files and automated test jobs were removed at the owner's direction. CI therefore provides static validation only; it does not certify runtime behavior, GPU inference, model quality, or performance. Validate those separately on the intended host with the required checkpoints, CUDA/PyTorch stack, and target hardware.

## Documentation

- [Architecture](Docs/ARCHITECTURE.md): system boundaries, request flow, runtime, and persistence.
- [API route guide](Docs/api-documentation.md): route groups and compatibility notes. OpenAPI owns exact schemas.
- [UI design](Docs/DESIGN.md): workspace hierarchy, interaction, and accessibility.
- [Product requirements](Docs/PRD.md): product scope and non-goals.
- [Model parameter YAML guide](backend/config/models/README.md): schema authoring contract.
- [MCP server](mcp/formesh-mcp/README.md) and [MCP client setup](mcp/formesh-mcp/CLIENT_SETUP.md).
- [Decisions](Docs/DECISIONS.md), [changelog](Docs/CHANGELOG.md), and [project memory](Docs/MEMORY.md).
- [Game-ready implementation record](PLANS/README.md), [mistakes log](Docs/MISTAKES.md), and [third-party licenses](Docs/THIRD_PARTY_LICENSES.md).
- [Contributing](CONTRIBUTING.md) and [agent instructions](AGENTS.md).

When documentation and runtime behavior disagree, verify the current code, `backend/config/models.yaml`, and the live OpenAPI schema before changing either.

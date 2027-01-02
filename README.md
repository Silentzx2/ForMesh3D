![ForMesh3D: AI-powered 3D asset studio](assets/banner.png)

<h1 align="center">ForMesh3D</h1>

<p align="center">
  <strong>Self-hosted AI 3D asset studio</strong><br />
  Generate, process, inspect, rig, bake, and export 3D assets in a single workspace.
</p>

<p align="center">
  <a href="https://formesh3d-preview.netlify.app/workspace/generate">
    <img alt="Live Preview on Netlify" src="https://img.shields.io/badge/NETLIFY-LIVE_PREVIEW-00C7B7?style=for-the-badge&logo=netlify&logoColor=white" />
  </a>
  <a href="https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb">
    <img alt="Open in Google Colab" src="https://colab.research.google.com/assets/colab-badge.svg" />
  </a>
  <a href="https://www.kaggle.com/kernels/welcome?src=https://github.com/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb">
    <img alt="Open in Kaggle" src="https://kaggle.com/static/images/open-in-kaggle.svg" />
  </a>
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-181818?logo=next.js&logoColor=F5C542" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-181818?logo=react&logoColor=F5C542" />
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-181818?logo=typescript&logoColor=F5C542" />
  <img alt="FastAPI" src="https://img.shields.io/badge/API-FastAPI-181818?logo=fastapi&logoColor=F5C542" />
  <img alt="Python 3.10" src="https://img.shields.io/badge/Python-3.10-181818?logo=python&logoColor=F5C542" />
</p>

---

## Features

![ForMesh3D workspace with 3D viewport and tool panels](assets/workspace-screenshot-1.png)

| Area | Capabilities |
|---|---|
| **Generation & Textures** | Image-to-3D generation, image-guided texturing, and YAML-driven model parameter controls. |
| **3D Viewport** | Inspect OBJ, GLB/GLTF, FBX, STL, and PLY meshes with wireframes, shading modes, camera controls, and mesh stats. |
| **Mesh Processing** | AI retopology, UV unwrapping, and semantic segmentation with source-scoped Tool Results. |
| **Game-Ready Tools** | CPU static-mesh LODs (`LOD1` to `LOD3`), collision proxies/decomposition (`coacd`), and Cycles high-to-low texture baking (Normal, AO, Curvature, Base Color, ORM). |
| **Rigging & Animation** | Auto-rigging, prompt-to-motion, plus browser Rig Mode (bone placement, humanoid roles, skin weights, CC0 animation retargeting). |
| **Node Workflows** | Sequential DAG pipelines (`formesh3d.workflow` v1) with typed `IMAGE`, `MESH`, and `TEXT` ports. |
| **Agent Mode (Beta)** | Hosted OpenAI-compatible chat assistant (`/workspace/agent`, `/c/<id>`) with streaming tools, workspace attachments, and docs search. |
| **Export** | Single-mesh export (GLB, OBJ, STL, PLY, FBX), Game Engine bundles (Unreal 5, Unity, Godot 4, Generic glTF), and TAR.GZ workspace archives. |
| **Workspace & Persistence** | SQLite-backed asset lineage, job/operation tracking, server log streaming, and GPU/VRAM monitoring. |

---

## Agent Mode (Beta)

> **Beta:** Agent mode is under active development. Tool selection, hosted-provider compatibility, and responses may change. Keep `AGENT_API_KEY` server-side and verify tool outputs in the workspace.

Open Agent from the top of the left tool rail or the **Agent** header button (`/workspace/agent`). Saved threads live at `/c/<conversation_id>` in SQLite (`agent_conversations`).

![ForMesh3D Agent panel chat, plan, and context meter](assets/agent-panel-screenshot.png)

- **Streaming & controls:** Streams SSE tokens (`POST /api/v1/agent/chat/stream`) with collapsible reasoning, copyable responses, starter prompts, a plan checklist, and `/` commands. A composer `StudioSelect` dropdown switches discovered provider models, and reasoning effort options are resolved dynamically from provider metadata.
- **Workspace attachments:** Attach or reuse one image and one mesh per turn from the same workspace. Duplicate same-kind attachments are rejected.
- **Approvals & safety:** Destructive actions and `workflow` runs (`formesh3d.workflow.run`) pause for single-use approval and reconcile against server state. Agent chat stays conversational and does not embed or auto-open a 3D viewer.
- **Workflow handoff:** Agent-created definitions are normalized to the same `formesh3d.workflow` v1 contract used by the Workflow Editor; the canvas reads canonical node types and nested edge endpoints, while backend validation and execution remain authoritative.
- **Context & docs:** Header context meter tracks estimated tokens against provider-reported model limits with a **Compact** action. Agno (`TeamMode.coordinate`) coordinates 4 domain specialists across 25 server-authorized tools, and `search_knowledge_docs` queries the local SQLite FTS5 docs index (`backend/data/agent_knowledge.db`).
- **Setup:** Configure the OpenAI-compatible HTTPS endpoint, select a discovered model, and enter a write-only API key directly in **Agent Settings** (synced to server `.env` as `AGENT_API_KEY`, cleared automatically if the endpoint changes without a new key; endpoint/model persist in SQLite).

---

## Node Workflow Editor

![ForMesh3D Node Workflow Editor](assets/workflows-screenshot.png)

Build, validate, save, import, export, and run multi-stage pipelines using typed `IMAGE`, `MESH`, and `TEXT` ports across Input, Image-to-3D, Texture/PBR, Retopology, UV Unwrap, Segmentation, Auto-Rig, and Output nodes. Model parameters load from backend catalog metadata, and workflows run sequentially through the scheduler.

---

## Architecture & Runtime

```mermaid
flowchart TD
    USER["User"] --> STUDIO["Next.js Studio"]
    STUDIO --> CLIENT["Typed API client"]
    CLIENT --> API["FastAPI /api/v1"]
    API --> REGISTRY["Model manifest & schemas"]
    API --> SCHEDULER["Scheduler & job queue"]
    SCHEDULER --> FACTORY["Model factory"]
    FACTORY --> ADAPTER["Model adapter"]
    ADAPTER --> UPSTREAM["Upstream pipeline & checkpoints"]
    UPSTREAM --> OUTPUT["Generated mesh or tool output"]
    OUTPUT --> STORAGE["Workspace storage"]
    STORAGE --> DB[("SQLite state")]
    DB --> API
    STORAGE --> API
    API --> CLIENT
    CLIENT --> STUDIO
```

- **Single-worker:** `backend/api/main_singleworker.py` runs the API and scheduler in one process.
- **Multi-worker:** `backend/api/main_multiworker.py` coordinates jobs over Redis with a separate scheduler worker.
- **Viewport:** Three.js renders locally in the browser (no server-side WebSocket/WebRTC video streaming).
- **Model catalog:** `backend/config/models.yaml` is the canonical registry, with per-model parameter schemas in `backend/config/models/`. Check the live model API for runtime readiness and checkpoint status, as `enabled` does not guarantee local weights are installed.

---

## MCP Integration

ForMesh3D exposes a Python 3.10 FastMCP server (Streamable HTTP) behind the Studio `/mcp` route using a personal Bearer token.

- Generate or rotate the token from the **Connect** button in the Studio header, copy the `mcp.json` snippet, and reload your AI client.
- Point reverse proxies or Cloudflare Tunnel only at the Studio on port `3000`. `FORMESH_MCP_PORT` stays on loopback.
- The backend scheduler remains authoritative for GPU admission and placement.

See the [MCP server guide](mcp/formesh-mcp/README.md) and [MCP client setup](mcp/formesh-mcp/CLIENT_SETUP.md) for details.

---

## Quick Start

### Requirements

- Linux workstation or server
- Python 3.10 (backend and MCP)
- Node.js 24.21.x, npm 11.19.x, Bun 1.4.2
- Git with submodule support
- NVIDIA driver and GPU for GPU inference (CPU mode is available for lightweight dev)

### Local Install & Run

```bash
git clone --recurse-submodules https://github.com/Silentzx2/ForMesh3D.git
cd ForMesh3D
bun install --frozen-lockfile

bash scripts/setup.sh          # Core dependencies (add --cpu or --cuda for PyTorch)
bash scripts/start.sh          # Starts Redis, FastAPI, Next.js Studio, and MCP
```

- `bash scripts/setup.sh --cpu` installs CPU PyTorch.
- `bash scripts/setup.sh --cuda` installs pinned PyTorch 2.6.0 + CUDA 12.4 wheels (use `bash scripts/cuda_installer.sh` on Ubuntu for the toolkit, and `bash scripts/build.sh` as a manual source-build fallback). Legacy flags `--auto`, `--gpu`, and `--skip-cuda` are obsolete.
- Stop all services with `bash scripts/stop.sh`.

### Docker

`docker-compose.yml` publishes only the Studio on `127.0.0.1:3000` (`NEXT_HOST=0.0.0.0` inside the container); FastAPI (`7842`) and MCP (`8765`) stay internal. Use `Dockerfile.runpod` for RunPod deployments.

```bash
docker compose up -d --build
docker exec -it formesh3d bash

bash backend/scripts/download_models.sh
bash scripts/start.sh
```

### Cloud GPU Notebook

Use [`Notebook/ForMesh3D.ipynb`](Notebook/ForMesh3D.ipynb) on [Google Colab](https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb) or [Kaggle](https://www.kaggle.com/kernels/welcome?src=https://github.com/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb) to clone the repo, install the CUDA stack, download checkpoints, and start the Studio.

---

## Project Structure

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

---

## CI & Verification

Frontend CI ([`.github/workflows/frontend-ci.yml`](.github/workflows/frontend-ci.yml)) runs `bun install --frozen-lockfile` and `bun run tsc --noEmit`. Backend CI ([`.github/workflows/backend-runtime-ci.yml`](.github/workflows/backend-runtime-ci.yml)) runs Python compilation and shell syntax checks.

Automated test files and test-only CI jobs were removed at the owner's direction, so CI covers static checks only. Validate runtime behavior, GPU inference, and model quality separately on the target host.

## Documentation

- [Architecture](Docs/ARCHITECTURE.md): system boundaries, request flow, runtime, and persistence
- [API route guide](Docs/api-documentation.md): route groups and compatibility notes (OpenAPI owns exact schemas)
- [UI design](Docs/DESIGN.md): workspace hierarchy, interaction, and accessibility
- [Product requirements](Docs/PRD.md): product scope and non-goals
- [Model parameter YAML guide](backend/config/models/README.md): schema authoring contract
- [MCP server](mcp/formesh-mcp/README.md) & [MCP client setup](mcp/formesh-mcp/CLIENT_SETUP.md)
- [Decisions](Docs/DECISIONS.md), [changelog](Docs/CHANGELOG.md), and [project memory](Docs/MEMORY.md)
- [Game-ready implementation record](PLANS/README.md), [mistakes log](Docs/MISTAKES.md), and [third-party licenses](Docs/THIRD_PARTY_LICENSES.md)
- [Contributing](CONTRIBUTING.md) and [agent instructions](AGENTS.md)

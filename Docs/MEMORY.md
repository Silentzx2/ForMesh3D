# Project Memory

This file records concise implementation facts that are easy to lose during future changes. Code, manifests, and live API schemas remain authoritative.

## Repository validation

- Remaining CI performs TypeScript checking, Python compilation, and shell syntax validation; `backend/tests/test_agno_agent_*.py` verify Agno runtime, tool, API, and security contracts offline.

## Model registry and parameter schemas

- Canonical registry: `backend/config/models.yaml`.
- Each model references one parameter file under `backend/config/models/`.
- The per-model YAML owns types, defaults, limits, options, UI metadata, and optional adapter paths.
- Runtime APIs expose model readiness, supported formats, capabilities, and projected defaults.
- A registry entry marked enabled is not proof that its checkpoint and runtime are ready on a host.
- PartUV supports distortion threshold, output format, pack method `blender|auto`, sample-on-faces, and sample batch size. Unsupported atlas, margin, strategy, symmetry, and separate-parts settings are not exposed. Blender packing normalizes `sys.argv` because Blender keeps its own flags and the vendored `pack_blender.py` parses argv with argparse.
- Adapter weights resolve through `backend/loader.get_model_weights_dir` (honors `MODEL_STORAGE_ROOT`, default `backend/pretrained`); never hardcode the pretrained path. TriFlow has no silent decimation fallback; missing weights fail loudly.
- `pyfqmr-triflow` is a compiled Cython extension installed as a wheel; never add its source dir to `sys.path` (it shadows the built `Simplify` module).
- Segmentation adapters must write individual parts to `<output_stem>_parts` next to the output mesh and keep them; the scheduler publishes/archives them in place (workspace adapters write final paths directly).
- Static mesh LOD (`meshoptimizer_lod`, `cpu_only: true`, `weights_required: false`) runs via `backend/services/lod_service.py` + `lod_engine.mjs` (`@gltf-transform/functions` + `meshoptimizer` for `GLB`/`GLTF`, `pymeshlab` for static `OBJ`/`PLY`/`STL`), rejects skinned/animated/morph meshes up front, keeps `LOD0` immutable, and publishes `LOD1`–`LOD3` atomically without overwriting `active_mesh_asset_id`.
- Static mesh collision (`coacd_collision`, `cpu_only: true`, `weights_required: false`, pinned `coacd==1.0.14`) runs via `backend/services/collision_service.py` + `backend/adapters/collision/collision_adapter.py`, supports `convex_decomposition` (`fast`/`balanced`/`precise`), `convex_hull`, and `primitive_proxy` (`box`/`sphere`/`capsule`), isolates CoACD execution in a cancellable child subprocess (`PR_SET_PDEATHSIG` + read-only `sqlite3` cancel polling), simplifies dense working copies (`>20k -> 16k` faces) while running QA against the full unmodified source, blocks `preprocess_mode="off"` on open/non-manifold meshes, publishes `collision/vNNN/` (`collision.glb`, `collision.json`, `qa.json`) atomically without mutating `active_mesh_asset_id`, and clears `generateCollision` / `physics_enabled` false by default on base generation.
- Texture baking (`blender_bake`, `cpu_only: true`, `weights_required: false`) runs Cycles baking in a child subprocess (`backend/services/blender_scripts/bake_cycles.py` via `bpy 4.0` wheel or Blender CLI OBJ fallback), packs `orm.png` (`PIL`/`numpy`), binds VEC4 tangents + PBR maps (`bake_gltf_bind.mjs`), and publishes `bake/vNNN/` atomically. Engine package exports (`backend/services/engine_export_service.py`, `engine_gltf_package.mjs`, `blender_scripts/export_engine_fbx.py`) share an ephemeral pivot/scale transform across visuals, LODs, and colliders for Unreal 5, Unity, Godot 4, and Generic glTF.
- TRELLIS.2 (`trellis2_image_to_3d` -> `Trellis2ImageTo3DPipeline.run` + `o_voxel.postprocess.to_glb`, `trellis2_image_mesh_painting` -> `Trellis2TexturingPipeline.run` with `config_file="texturing_pipeline.json"`) is CUDA-required, keeps `sm >= 80` backends native, and relies on `_schedule_image_mesh_painting` not overwriting model-owned `resolution` (`[512, 1024]`) with `texture_resolution`.
- TaoFlowForge (`taoflowforge_image_to_3d` -> `TaoFlowForgePipeline.iter_run`) is a CUDA-required geometry-only adapter over vendored stages 0-2; it resolves local DINOv3/RMBG assets without downloading, exposes stage step/CFG/occupancy/edge, `fill_holes`, and an `offload` auto/on/off control (auto keeps the scheduler decision) with threshold bounds inside upstream's strict (0,1) range, and validates the exported GLB. Models with `supports_texture: false` never receive `texture_enabled: true` from the workspace generation builder.

## Runtime and service startup

- Backend and MCP use Python 3.10; Python dependency manifests live at repo root (`requirements.txt` and `requirements-models.txt`).
- Frontend baseline: Node.js 24.21.0, npm 11.19.0, Bun 1.4.2.
- `bash scripts/setup.sh` selects base dependencies; `--cpu` selects CPU PyTorch; `--cuda` selects PyTorch 2.6.0 with CUDA 12.4.
- `bash scripts/start.sh` starts local Redis, FastAPI, the Next.js Studio, and the internal MCP listener when enabled.
- Native defaults are Studio `127.0.0.1:3000`, FastAPI `127.0.0.1:7842`, Redis `127.0.0.1:6379`, and MCP internal listener `127.0.0.1:8765`.
- Docker Compose publishes only Studio port 3000; MCP and FastAPI remain internal.

## MCP

- Source: `mcp/formesh-mcp/src/`. FastMCP Streamable HTTP is protected by one personal Bearer token.
- Both FastAPI entrypoints mount `/mcp` on the private backend listener. Normal startup launches the separate MCP service on loopback port 8765; Next.js proxies the public Studio `/mcp` route to it.
- The MCP token is not `P3D_API_KEY`. The backend client uses the optional backend key separately.
- `upload(file_path)` reads a path visible to the MCP process. Remote clients use the Bearer-authenticated Studio route `/mcp/upload` for multipart uploads.
- `download_asset(file_id)` returns the Studio-proxied route `/mcp/api/v1/file-upload/download/{file_id}`. The route requires the MCP Bearer token and streams bytes from FastAPI.
- Small thumbnails are Base64 and capped at 5 MiB. Large asset payloads stay out of MCP JSON.
- Seven mesh composite tools submit validated workflow runs asynchronously. Motion returns a scheduler Job ID and optional Operation ID.

## Workspace shell and Agent UI

- `app/workspace/layout.tsx` mounts `features/workspace/WorkspaceShell.tsx` once across `/workspace/*` routes; `WorkspaceContext.tsx` uses `router.push` (with path deduplication) for browser Back/Forward history and preserves `workspace_id`, `MeshViewer` (`paused` off-workspace), and tool/right/Agent panels across `assets`/`jobs`/`logs`/`workflows`/`agent` views.
- `components/agents/context-meter.tsx` is the adapted beUI context meter used in `features/workspace/Agent/AgentPanel.tsx`.

## Workspace identity and deletion

- SQLite is authoritative for workspaces, assets, jobs, operations, and workflow runs.
- Asset, File, Workspace, Job, Operation, and Workflow Run IDs are distinct.
- Derived outputs retain source and operation lineage and are loaded into the viewer only after explicit user selection.
- Workspace and derived-asset deletion is permanent. There is no trash or restore system.
- Active jobs, operations, persistence writes, and workflow runs block destructive deletion.

## Rig Mode

- Rig state and pure helpers live in `stores/useRigStore.ts` and `features/workspace/rig/`.
- The viewer derives Three.js bones/skeletons from rig state; canonical workspace files are not changed by editor state alone.
- Skin weights use a Web Worker above the configured vertex threshold.
- The bundled animation asset is `public/animations/UAL1_Standard.glb` (CC0).

## Agent page and mode

- `/workspace/agent` is a known workspace view route and saved chats use `/c/<conversation_id>` (served by `app/c/[conversationId]/page.tsx` and parsed by `features/workspace/lib/workspaceRouteContract.ts`); Agent is listed first in `TOOL_ITEMS` (`features/workspace/Navigation/LeftNavigation.tsx`) and reachable from `features/workspace/Header/AgentHeaderButton.tsx` via `navigateToMain('agent')`.
- `features/workspace/WorkspaceShell.tsx` lazily mounts `AgentPanel` on first visit and keeps it mounted (hidden, not unmounted) afterward, while pausing the shared `MeshViewer`.
- Backend: `backend/api/routers/agent.py` mounts `/api/v1/agent` on both FastAPI entrypoints. `POST /chat/stream` streams SSE `activity`/`thinking`/`token`/`tool_call`/`tool_result`/`done`/`error` events, executes tool calls in a bounded multi-round loop (normalizing server workspace/image context and rejecting invented model IDs), and accepts `resend: true` to resume the existing user message without duplication; also `/chat`, `/health`, `POST /models` (provider `/models` discovery with cross-endpoint key isolation), `/model-options` (model-driven effort levels), `/settings` (GET/PUT SQLite `agent_settings` + write-only `0o600` `.env` sync), `/conversations` CRUD (`GET`/`GET`/`PUT`/`DELETE`, SQLite `agent_conversations`), and `/conversations/{id}/compact`.
- `backend/services/agent/` runs on `agno==3.3.6` (`AgnoAgentRuntime`, `team_factory`, `agno_tools`, `ModelMetadataClient`, `ConversationManager`, `ToolExecutor`, `hosted_config`) via `TeamMode.coordinate` + 4 specialists (`workflow_generation`, `mesh_optimization`, `animation_specialist`, `qa_inspector`) and 25 server-authorized `Function` tools over `OpenAIChat` (`AGENT_API_KEY` read authoritatively from `.env` across workers and cleared on endpoint change). Endpoint/model/persona/effort persist in SQLite `agent_settings`; `ModelMetadataClient` caches provider `/models` metadata; history trims to fit `contextSize`; `max_wall_clock_seconds` and `aclose()` manage turn/shutdown lifecycle; `backend/tests/test_agno_agent_*.py` verify Agno unit, integration, and security contracts offline.
- Agent setup: no local installer or runtime is needed; configure HTTPS endpoint, `StudioSelect`-discovered model, and write-only masked API key in Agent Settings (synced to server `.env`, or set `AGENT_API_KEY`/`AGENT_API_BASE_URL`/`AGENT_MODEL` directly). Setup still builds `backend/data/agent_knowledge.db`.
- `AgentPanel.tsx` & `AgentSettingsModal.tsx`: threads load/save through `/api/v1/agent/conversations` (SQLite) and route as `/c/<hash>` with explicit discriminated FSMs (`ApiKeyDraftAction`, `SettingsSaveState`, `ModelDiscoveryState`, `UploadPickerState`) and sequence guards across health, `/models`, model switching, compaction, and history errors; composer `StudioSelect` switches models and dynamic efforts; `Resend` resumes via `resend: true`; `ContextMeter` appears when `contextSize` is known; `ToolApproval` remains a UI gate.
- Agent workflow tools normalize provider-emitted definitions into the backend's canonical `WorkflowDefinitionV1` contract before save/validate/run. Canonical nodes use `type`, `node_version`, `position`, `parameters`, and `input_bindings`; edges use nested `source`/`target` `{node_id, port_id}` endpoints. Legacy `node_type`, `inputs`, model IDs, and flat edge endpoints are accepted only as normalization inputs. The Agent Workflow canvas reads the canonical shape; backend `backend/services/workflows.py` owns validation and execution.
- `components/agents/*` primitives (message, streaming response, scroller, prompt input, todo list, tool approval, agent activity, context meter) are shared with other Agent UI; `ThinkingToggle` and `image-generation.tsx` were removed.
- CSS status tokens (`--status-danger`, `--status-success`, `--status-success-bright`, `--status-warning`) in `app/style.css` are hex values; reference them directly as `var(--status-*)`, never `hsl(var(--status-*))`.

## Documentation ownership

- Active architecture decisions: `Docs/DECISIONS.md`.
- Current system boundaries: `Docs/ARCHITECTURE.md`.
- API route groups: `Docs/api-documentation.md`.
- Active product and UI contracts: `Docs/PRD.md` and `Docs/DESIGN.md`.
- Recent shipped changes: `Docs/CHANGELOG.md`.
- Active feature implementation plans, milestones, and acceptance gates: `PLANS/README.md`.
- Durable process rules: `Docs/MISTAKES.md`.

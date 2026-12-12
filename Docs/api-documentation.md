# API Route Guide

> **Base URL:** `http://localhost:7842`  
> **Prefix:** `/api/v1`  
> **Live schema:** `/openapi.json` and `/docs`  
> **Source:** `backend/api/main_singleworker.py`, `backend/api/main_multiworker.py`, and `backend/api/routers/`

This is a route-group guide, not a replacement for OpenAPI. Request fields, response models, status codes, authentication requirements, and optional query parameters must be taken from the live schema and current router implementation.

## Router mounting

Both FastAPI entrypoints mount:

- System router at `/api/v1/system`.
- The same system router at `/api/v1` as direct compatibility aliases.
- File upload, generation, rigging, segmentation, retopology, refinement, UV, motion, and workflow routers under `/api/v1`.

The direct system aliases are intentional compatibility routes. The frontend's canonical system paths use `/api/v1/system`.

## Route groups

### System and runtime

Canonical prefix: /api/v1/system.

| Area | Routes |
|---|---|
| Health/runtime | GET /health, GET /info, GET /status, GET /stats |
| Model discovery | GET /models, GET /models/{model_id}/parameters, GET /features, GET /adapters, GET /available-adapters |
| Scheduler/jobs | GET /scheduler-status, GET /jobs/history, GET /jobs/{job_id}, GET /jobs/{job_id}/info, POST /jobs/{job_id}/cancel |
| Job artifacts | GET /jobs/{job_id}/download (artifact_format converts glb/obj/stl/ply on demand), GET /jobs/{job_id}/thumbnail, GET /jobs/{job_id}/input, candidate download/thumbnail/selection routes |
| Workspace | GET /workspace/{workspace_id}, GET /workspace/generate/{workspace_id}, GET /workspace/{workspace_id}/assets/{source_asset_id}/outputs?category=retopology\|refine\|rigging\|segment\|texture, DELETE /workspace/{workspace_id} (permanent), DELETE /workspace/{workspace_id}/assets/{asset_id} (permanent derived-asset delete), GET /workspaces/{workspace_id}/archive (include=mesh,texture,segmentation,retopology,refine,uv,rigging,animation,thumbnails,metadata; validates SQLite workspace and configured bearer API key when enabled; maximum 10,000 files / 10 GiB uncompressed) |
| Operations | GET /workspace/operations/{operation_id}, POST /workspace/operations/{operation_id}/cancel |
| Storage | GET /storage-breakdown, POST /storage-cleanup (configured bearer API key when enforcement is enabled; canonical temp/export roots only) |
| Logs | GET /logs, POST /logs, GET /logs/stream (SSE), log-file list/read/delete, log config and level routes |
| Result lifecycle | Job cancellation/deletion, result deletion, and canonical post-processing retry routes |

The source-scoped outputs route requires the source asset to be a retained mesh in the requested workspace. It returns only completed, saved operations with registered files present inside that workspace; the Image-to-3D `generate` output and the selected source asset itself are never returned. Category values are `retopology`, `refine`, `rigging`, `segment`, and `texture`. The route uses the configured API-key dependency and exposes stable asset IDs plus existing job download/thumbnail URLs, never filesystem paths. GLTF outputs use the existing download conversion path to serve a self-contained GLB, so external buffer and texture sidecars do not break the viewer's single-URL loader.

The API also exposes system status, model readiness, and workspace reporting functions. The removed Admin-only database/queue-control surface is not part of the current contract.

### File upload

Prefix: `/api/v1/file-upload`.

- `POST /image`
- `POST /mesh`
- `GET /metadata/{file_id}`
- `DELETE /{file_id}`
- `GET /list`
- `GET /count`
- `GET /thumbnail/{file_id}`
- `GET /download/{file_id}`
- `GET /supported-formats`

Direct uploads validate declared file size and type when issuing a ticket, then verify the actual byte count and SHA-256 digest while streaming. Metadata responses expose exact `file_size_bytes` and `sha256` values for download integrity checks. Database-backed asset paths are resolved inside their owning workspace; absolute image-source paths are accepted only from that asset's `storage/uploads/<asset_id>/` directory. Job input-image downloads and status thumbnail URLs apply the same boundary and require the matching upload asset ID for paths under `storage/uploads/<asset_id>/`. Candidate promotion supports canonical workspace roots and validated legacy `storage/meshes/<job_id>` roots.

A regular mesh upload creates a new workspace. A workflow Mesh Input upload can send an existing `workspace_id` without an `asset_id` to add a new mesh asset to that workspace without changing its active mesh. The orientation-save flow sends both `workspace_id` and `asset_id` to replace that retained GLB while preserving its asset identity.

### Generation and texture

- POST /api/v1/generate
- POST /api/v1/texture
- GET /api/v1/generate/supported-formats
- POST /api/v1/generate/cancel/{job_id}

Workspace texture requests include `workspace_id`; they create a `texture` operation and automatically retain the result under that workspace. Requests without a workspace ID keep the legacy standalone-job behavior. Model availability and parameters are discovered through GET /api/v1/system/models. The manifest's enabled flag controls normal model selection. A listed model may still be unavailable if its local checkpoint or compatible runtime is missing.

### Specialist tools

| Tool | Main route | Discovery / metadata |
|---|---|---|
| Auto-rigging | POST /api/v1/rig | GET /api/v1/rig/available-models, supported formats |
| Segmentation | POST /api/v1/segment | GET /api/v1/segment/readiness, available models, supported formats |
| Retopology | POST /api/v1/retopo | GET /api/v1/retopo/available-models, supported formats |
| Geometry refinement | POST /api/v1/refine | GET /api/v1/refine/available-models, supported formats |
| UV unwrapping | POST /api/v1/unwrap | GET /api/v1/unwrap/available-models, supported formats, pack methods |
| Motion generation | POST /api/v1/motion | checkpoints, available models, supported formats |

These are scheduler-backed AI workflows. Do not assume a Script-engine discriminator or fallback unless it appears in the live request model.

PartUV accepts `pack_method=blender|auto`; its YAML `model_parameters` schema exposes only `distortion_threshold`, `output_format`, `pack_method`, `sample_on_faces`, and `sample_batch_size`. Atlas resolution, island margin, unwrap strategy, and symmetry stacking are not implemented by the adapter and are not active request controls.

### Motion clips and animation

Prefix: `/api/v1/motion`.

- `GET /presets`, `GET /presets/{preset_id}/thumbnail`
- `GET /clips/{clip_id}`, `GET /clips/{clip_id}/download`
- `POST /clips/preview`
- `GET /uploads`, `POST /uploads`, `POST /uploads/from-clip/{clip_id}`, `DELETE /uploads/{clip_id}`
- `POST /workspaces/{workspace_id}/animations`
- `GET /workspaces/{workspace_id}/animations`
- `GET /workspaces/{workspace_id}/animations/{asset_id}/download`
- `GET /checkpoints`, `GET /available-models`, `GET /supported-formats`

Motion clips are normalized to MotionClipV1. Preview uploads are validation-only and are not persisted. Bundled presets are read-only; user uploads/generated copies are stored separately under the backend preset library. The API does not expose filesystem paths.

### Workflows

Prefix: `/api/v1/workflows`.

- `GET /catalog`, `POST /validate`, `POST /import`, `GET /{workflow_id}/export`
- `POST ""`, `GET ""`, `GET /{workflow_id}`, `PUT /{workflow_id}` (optimistic `expected_revision` / `409`), `DELETE /{workflow_id}`, `GET /{workflow_id}/revisions`
- `POST /runs`, `GET /runs`, `GET /runs/{run_id}`, `POST /runs/{run_id}/cancel`, `POST /runs/{run_id}/retry`

Workflow definitions use `formesh3d.workflow` v1 JSON, validate DAGs via stdlib `graphlib.TopologicalSorter`, persist immutable revisions/runs/attempts in SQLite, and dispatch nodes sequentially through the existing scheduler.

## Model parameter contract

`GET /api/v1/system/models` and `GET /api/v1/workflows/catalog` return available model IDs, weight/readiness information, capabilities, `parameter_schema_version`, canonical YAML `parameters` schema definitions, runtime-projected `default_parameters`, and the optional `default_for_feature` marker. Feature routers (`/generate`, `/texture`, `/retopo`, `/unwrap`, `/segment`, `/rig`, `/motion`, `/refine`), workflow validation (`POST /api/v1/workflows/validate` and `/runs`), and scheduler workers validate `model_parameters` against the selected model's YAML schema and fail fast with HTTP `422` on unknown keys, out-of-range numbers, invalid options, explicit `null`, or type mismatches. The scheduler preserves explicit request values (`false`, `0`, `""`) and fills omitted values from YAML defaults; adapter fallback values remain last in precedence.

## Compatibility and safety notes

- The former Admin dashboard and its dedicated database, queue-control, system-storage, and cache-clear API endpoints have been removed.
- The system router's direct /api/v1 aliases remain mounted for compatibility.
- Log streaming uses Server-Sent Events; the old WebSocket/WebRTC mesh stream is not an API feature.
- An endpoint without a current frontend caller is not automatically dead: scripts and external clients may rely on it.
- Use verified IDs and backend download/thumbnail routes. Do not construct storage paths from client input.
- The generated OpenAPI schema is the final authority for exact contracts.


## Optional MCP tool surface

The Streamable HTTP MCP endpoint is `/mcp` on the separately supervised listener (default port `8765`), not on the FastAPI worker port `7842`. It is an allowlisted typed interface, not a generic API proxy.

The 30 tools map to these existing API contracts:

### Health
- `backend_health()` → `GET /api/v1/system/health`

### Discovery / Resources
- `list_models(feature?)` → `GET /api/v1/models` (optionally `?feature=...`)
- `get_model_parameters(model_id)` → `GET /api/v1/models/{model_id}/parameters`
- `list_features()` → `GET /api/v1/features`
- `get_resource_status()` → `GET /api/v1/system/scheduler-status`

### Workspace
- `create_workspace(workspace_id, name?)` → `POST /api/v1/workspaces`
- `get_workspace(workspace_id)` → `GET /api/v1/system/workspace/{id}`

### Assets (File Upload / Download)
| MCP Tool | Backend Endpoint | Parameters |
|----------|-----------------|------------|
| `upload(file_path, workspace_id?)` | `POST /api/v1/file-upload/image` or `POST /api/v1/file-upload/mesh` | `file_path` (local path), optional `workspace_id`. Auto-detects image vs mesh from extension. |
| `download_asset(file_id, destination_path?)` | `GET /api/v1/file-upload/download/{file_id}` | `file_id`, optional `destination_path` (echoed for the local bridge, which saves the original file). The MCP tool does not expose format conversion. |
| `delete_file(file_id)` | `DELETE /api/v1/file-upload/{file_id}` | `file_id` |
| `get_asset_metadata(file_id)` | `GET /api/v1/file-upload/metadata/{file_id}` | `file_id` |
| `get_asset_thumbnail(file_id)` | `GET /api/v1/file-upload/thumbnail/{file_id}` | `file_id`, returns Base64 thumbnail (5 MiB cap). |

Direct uploads validate declared file size and type. Metadata responses expose exact `file_size_bytes` and `sha256` values for download integrity checks.

A regular mesh upload creates a new workspace. A workflow Mesh Input upload can send an existing `workspace_id` without an `asset_id` to add a new mesh asset to that workspace without changing its active mesh. The orientation-save flow sends both `workspace_id` and `asset_id` to replace that retained GLB while preserving its asset identity.

### Workflows
- `validate_workflow(definition, workspace_id?, ...)` → `POST /api/v1/workflows/validate`
- `run_workflow(workspace_id, idempotency_key, workflow_id or definition, ...)` → `POST /api/v1/workflows/runs`
- `list_workflows(workspace_id?, limit<=200)` → `GET /api/v1/workflows`
- `get_workflow(workflow_id)` → `GET /api/v1/workflows/{workflow_id}`
- `list_workflow_runs(workspace_id?, workflow_id?, limit<=200)` → `GET /api/v1/workflows/runs`
- `get_workflow_run(run_id)` → `GET /api/v1/workflows/runs/{run_id}`
- `cancel_workflow_run(run_id)` → `POST /api/v1/workflows/runs/{run_id}/cancel`

Seven composite mesh tools validate and submit workflows asynchronously; they return a canonical `run_id`.

### Motion
- `generate_motion_tool(workspace_id, prompt, model_id?, parameters?, ...)` → `POST /api/v1/motion` returns a scheduler `job_id` and optional `operation_id`.

### Authentication

The MCP TCP proxy is reachable by default on port `8765`; the FastMCP HTTP listener binds only to loopback on an ephemeral port. Every `/mcp` protocol request still requires the personal Bearer token (`FORMESH_MCP_TOKEN`). Missing/invalid tokens and an unconfigured token return HTTP 404. Host/Origin wildcards are accepted only as the single value `*`; partial or mixed wildcards are rejected. Use HTTPS through a trusted reverse proxy or secure tunnel; do not send the token over public plain HTTP. The internal FastAPI key (`P3D_API_KEY`), when configured, is separate. The header token manager returns only a configured boolean on status and returns plaintext only once during generate/rotate. Same-origin checks are CSRF protection, not user authentication; keep the web UI private.

Exact tool schemas are exposed by the live MCP `tools/list` response; transfer behavior is documented in `mcp/formesh-mcp/README.md` and `mcp/formesh-mcp/CLIENT_SETUP.md`.

### MCP System Prompt

The server injects its agent instructions inline from `mcp/formesh-mcp/src/server.py` (`build_server`). The separate local bridge adds its own static guidance from `src/system_prompt.py` in the bridge repository. The server instructions contain:

- **Canonical tool names** — exact names callers must use
- **First-attempt arguments** — exact argument names/values for each tool
- **Workflow graph shape** — node/edge/edge port definitions for custom workflows
- **Parallel and sequential call rules** — which calls can be concurrent, which must be sequential
- **Model readiness and parameters** — eligibility rules (`enabled=true`, `status="ready"`, `weights_available=true`)
- **Workspaces, files, and assets** — identity rules for Workspace IDs, File IDs, Asset IDs
- **Mesh, motion, and async execution** — composite tool behavior and polling rules
- **Custom and saved workflows** — validation before run, idempotency keys
- **Remote resources and orchestration** — GPU capacity snapshot semantics, scheduler ownership
- **Tool-purpose map** — short description of each tool
- **Scenario playbooks** — step-by-step for image→3D, existing mesh→transform, text→motion, custom workflow, model discovery, workspace inspection, cancel workflow

The live catalog remains authoritative; the system prompt is guidance only.

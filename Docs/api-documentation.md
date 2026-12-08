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
| Workspace | GET /workspace/{workspace_id}, GET /workspace/generate/{workspace_id}, GET /workspace/{workspace_id}/assets/{source_asset_id}/outputs?category=retopology\|refine\|rigging\|segment\|texture, DELETE /workspace/{workspace_id}, asset delete route, GET /workspaces/{workspace_id}/archive (include=mesh,texture,segmentation,retopology,refine,uv,rigging,animation,thumbnails,metadata; validates SQLite workspace and configured bearer API key when enabled) |
| Operations | GET /workspace/operations/{operation_id}, POST /workspace/operations/{operation_id}/cancel |
| Trash | GET /trash, restore, single-item delete, and empty-trash routes |
| Storage | GET /storage-breakdown, POST /storage-cleanup |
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

The Streamable HTTP MCP endpoint is `/mcp` on the separately supervised process (default port 8765). It is not a generic FastAPI proxy. Its allowlisted tools map to the existing API contracts:

- Discovery: `GET /api/v1/models`, `GET /api/v1/models/{model_id}/parameters`, and `GET /api/v1/features`.
- Workspace/job state: `GET /api/v1/system/workspace/{workspace_id}`, `GET /api/v1/system/jobs/{job_id}`, and `GET /api/v1/system/workspace/operations/{operation_id}`.
- Workflows: `/api/v1/workflows/catalog`, `/validate`, `/runs`, and `/runs/{run_id}` read/run/cancel contracts.
- Assets: `/api/v1/file-upload/image`, `/metadata/{file_id}`, `/thumbnail/{file_id}`, and `/download/{file_id}` with MCP-side payload limits.

The remote caller authenticates to MCP using one Bearer token. Requests to `/mcp` with a missing or invalid token, or while `FORMESH_MCP_ENABLED=false`, return HTTP 404. The internal FastAPI key, when configured, is separate. The header token manager uses `GET /api/mcp/token` to return only a configured boolean and `POST /api/mcp/token` with `{"action":"generate"}` or `{"action":"rotate"}` to return the new plaintext token once. Mutations require a same-origin browser request and atomically replace the root `.env`; this is CSRF protection, not user authentication. Anyone who can reach the ForMesh3D web UI can invoke token generation/rotation, so keep the web UI private. The MCP verifier reads the file on each request so the old token is invalidated without restart. Exact exposed tool fields and current size limits are maintained in `mcp/formesh-mcp/docs/CAPABILITY_MATRIX.md`.

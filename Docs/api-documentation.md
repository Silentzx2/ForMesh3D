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
- File upload, generation, rigging, segmentation, retopology, refinement, UV, LOD, collision, motion, workflow, and Agent routers under `/api/v1`.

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
| Workspace | GET /workspace/{workspace_id}, GET /workspace/generate/{workspace_id}, GET /workspace/{workspace_id}/assets/{source_asset_id}/outputs?category=retopology\|refine\|rigging\|segment\|texture\|lod\|collision\|bake, DELETE /workspace/{workspace_id} (permanent), DELETE /workspace/{workspace_id}/assets/{asset_id} (permanent derived-asset delete), GET /workspaces/{workspace_id}/archive (include=mesh,texture,segmentation,retopology,refine,uv,lod,collision,bake,rigging,animation,thumbnails,metadata; validates SQLite workspace and configured bearer API key when enabled; excludes dot/staging directories; maximum 10,000 files / 10 GiB uncompressed) |
| Operations | GET /workspace/operations/{operation_id}, POST /workspace/operations/{operation_id}/cancel |
| Storage | GET /storage-breakdown, POST /storage-cleanup (configured bearer API key when enforcement is enabled; canonical temp/export roots only) |
| Logs | GET /logs, POST /logs, GET /logs/stream (SSE), log-file list/read/delete, log config and level routes |
| Result lifecycle | Job cancellation/deletion, result deletion, and canonical post-processing retry routes |

The source-scoped outputs route requires the source asset to be a retained mesh in the requested workspace. It returns only completed, saved operations with registered files present inside that workspace; the Image-to-3D `generate` output and the selected source asset itself are never returned. Category values are `retopology`, `refine`, `rigging`, `segment`, `texture`, `lod`, `collision`, and `bake`. The route uses the configured API-key dependency and exposes stable asset IDs plus existing job download/thumbnail URLs, never filesystem paths. GLTF outputs use the existing download conversion path to serve a self-contained GLB, so external buffer and texture sidecars do not break the viewer's single-URL loader.

The API also exposes system status, model readiness, and workspace reporting functions. The removed Admin-only database/queue-control surface is not part of the current contract.

### File upload

Prefix: `/api/v1/file-upload`.

- `POST /image`
- `POST /mesh`
- `POST /direct-ticket` (issue a short-lived, single-use upload ticket)
- `PUT /direct/{ticket_id}` (stream the ticket's file body)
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
| Static mesh LOD | POST /api/v1/lod | GET /api/v1/lod/profiles, supported-formats, capability, workspace/{workspace_id}/assets/{source_asset_id} |
| Static mesh collision | POST /api/v1/collision | GET /api/v1/collision/profiles, supported-formats, capability, workspace/{workspace_id}/assets/{source_asset_id} |
| Texture baking | POST /api/v1/bake | GET /api/v1/bake/profiles, capability, workspace/{workspace_id}/candidates, workspace/{workspace_id}/assets/{low_asset_id}, workspace/{workspace_id}/operations/{operation_id}/map/{map_name} |
| Game engine export | POST /api/v1/system/workspaces/{workspace_id}/export-package | GET /api/v1/system/export/profiles, workspaces/{workspace_id}/export-inventory |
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
- The Agent page/mode (`/workspace/agent` and `/c/<conversation_id>`) uses the `/api/v1/agent` route group (all routes require the configured API key dependency): `POST /chat`, `POST /chat/stream` (SSE `activity`/`thinking`/`token`/`tool_call`/`tool_result`/`approval_required`/`done`/`error` events), `GET /health`, `GET /model-options`, `GET /settings`, `PUT /settings`, `GET /conversations`, `GET /conversations/{conversation_id}`, `PUT /conversations/{conversation_id}` (upsert title/workspace/messages with optional optimistic `expected_version`), `DELETE /conversations/{conversation_id}`, `POST /conversations/{conversation_id}/compact`, `GET /tool-approvals/{approval_id}`, `POST /tool-approvals/{approval_id}/execute`, and `POST /tool-approvals/{approval_id}/deny`. Chat requests accept a stable per-user-message `request_id`; mutating tools persist an at-most-once invocation record in SQLite and replay completed results rather than dispatching duplicates. Destructive tool approval is short-lived, bound to exact tool arguments/workspace/conversation/request, and atomically consumed once by the backend. Conversation turns and mutations use SQLite cross-worker leases; conversation snapshots use optimistic revisions to reject stale writes. Request `resend: true` reuses the matching existing user message instead of duplicating it. The provider is a hosted OpenAI-compatible HTTPS API: `AGENT_API_KEY` stays server-side, endpoint URL/model/persona/reasoning effort persist in SQLite `agent_settings`, and `GET /model-options` resolves context window, output limits, reasoning support, and effort choices from cached provider `/models` metadata. Model history preserves standard assistant tool calls and matching tool results; completed/cancelled tool-call metadata and attachment references are reconstructed from persisted UI messages. The composer accepts at most one image and one mesh per turn because the current Agent context contract carries one `active_image_file_id` and one `active_asset_id`; both references must resolve to the same workspace. Tool arguments receive recursive backend schema validation, workspace/asset scope checks, and structured operation/job tracking. The internal `search_project_docs` Agent tool searches only the complete README, architecture, and API route guide stored in `backend/data/agent_knowledge.db`; setup generates this database with SQLite FTS5, and retrieval uses ranked Markdown section chunks. This is an Agent tool, not a public HTTP route.


## MCP endpoint

FastMCP exposes an allowlisted Streamable HTTP interface at `/mcp`. The public client endpoint is the Studio `/mcp` route, reverse-proxied by Next.js to the internal MCP listener. Both FastAPI entrypoints also mount MCP on the private backend listener when `FORMESH_MCP_ENABLED=true`.

The normal startup script launches the MCP service on loopback `127.0.0.1:FORMESH_MCP_PORT` (default `8765`). This port is internal only and must not be published. Point Cloudflare Tunnel or another HTTPS reverse proxy only at the Studio on port `3000`.

Every MCP protocol request requires the personal `FORMESH_MCP_TOKEN` Bearer token. It is distinct from the optional backend `P3D_API_KEY`. Host/Origin wildcard configuration does not disable Bearer verification.

The Studio exposes these authenticated transfer routes under the `/mcp` prefix; Next.js strips that prefix before forwarding them to the internal MCP service:

- `POST /mcp/upload` accepts multipart `file` and optional `workspace_id`, validates file type and size, and forwards to the normal backend upload route.
- `GET /mcp/api/v1/file-upload/download/{file_id}` validates the MCP Bearer token and streams the file from FastAPI. It does not expose a download-format conversion parameter.
- `GET /mcp/api/v1/bake/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}` validates the MCP Bearer token and streams one baked PNG map or thumbnail from FastAPI.
- `GET /mcp/api/v1/system/workspaces/{workspace_id}/export-package?...` validates the MCP Bearer token and export query options, calls the backend POST export route, and streams the resulting `.zip` package.

The `upload(file_path)` MCP tool reads a path visible to the MCP process and calls the regular backend upload endpoint. The `download_asset(file_id, destination_path?)` tool returns a relative Studio route; the optional destination path is consumed by a local bridge. `get_baked_map_route` and `export_engine_package` return authenticated relative Studio routes without placing binary content in MCP JSON. Small thumbnails remain Base64 and are capped at 5 MiB. LOD, collision, and bake tools submit direct scheduler jobs and return canonical Job and Operation IDs; discover their profiles, capability/history, and engine export inventory through the registered MCP tools.

The live MCP `tools/list` response is authoritative for tool names and argument schemas. See the [MCP server guide](../mcp/formesh-mcp/README.md) and [client setup](../mcp/formesh-mcp/CLIENT_SETUP.md).

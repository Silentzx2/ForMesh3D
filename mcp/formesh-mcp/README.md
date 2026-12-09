# ForMesh3D MCP Server

A FastMCP Streamable HTTP server mounted inside the ForMesh3D FastAPI backend at `/mcp`, exposing typed MCP tools over the existing backend REST API.

## Architecture

The MCP server runs **inside** the FastAPI process (single-worker or multi-worker), mounted at `/mcp`. It is **not** a separate process.

- Port: same as backend (default `7842`), accessed at `http://host:7842/mcp`
- Transport: Streamable HTTP (stateless mode for multi-worker safety)
- Auth: single server-configured personal Bearer token (`FORMESH_MCP_TOKEN`)
- Missing/invalid Bearer tokens return HTTP 404 (indistinguishable from not found)
- Optional CORS for exact origins in `FORMESH_MCP_ALLOWED_ORIGINS`
- Optional host validation in `FORMESH_MCP_ALLOWED_HOSTS`

## Configuration

| Variable | Default | Description |
|---|---|---|
| `FORMESH_MCP_ENABLED` | `false` | When `false`, `/mcp` returns 404 until a token is generated |
| `FORMESH_MCP_TOKEN` | *(none)* | Bearer token, must be >= 32 characters when enabled |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | Backend origin for MCP tool calls |
| `FORMESH_MCP_HOST` | `127.0.0.1` (bare host) / `0.0.0.0` (Docker) | MCP listener bind host |
| `FORMESH_MCP_PORT` | `8765` | Only used when running `python -m server` standalone |
| `FORMESH_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1` | Exact host names; no wildcards |
| `FORMESH_MCP_ALLOWED_ORIGINS` | *(none)* | Exact HTTP(S) origins; no paths or wildcards |
| `P3D_API_KEY` | *(none)* | Used for internal backend API calls only |

## Token generation and rotation

Open the **MCP** control in the ForMesh3D header and select **Generate Token**. The server creates a cryptographically random token, atomically writes `FORMESH_MCP_ENABLED=true` and `FORMESH_MCP_TOKEN` to the project root `.env` file (mode `0600`), and returns the plaintext once for copying.

After the card is closed, the token is not shown again. Reopen the card to see configured status and use **Rotate Token** to replace it. The previous token is rejected on the next MCP request; the MCP process does not need a restart.

## Client connection

Use the HTTPS reverse-proxy URL ending in `/mcp` and send:

```http
Authorization: Bearer <FORMESH_MCP_TOKEN>
```

Example client configuration:

```json
{
  "url": "https://YOUR_DOMAIN/mcp",
  "headers": {
    "Authorization": "Bearer YOUR_COPIED_TOKEN"
  }
}
```

The client must support Streamable HTTP and manual Bearer header configuration. No OAuth browser flow is used.

Do not expose the raw HTTP listener publicly. Use HTTPS through a trusted reverse proxy for remote clients.

## Tool surface

### Discovery
- `list_models` — List configured models with runtime readiness (`weights_available`, `default_parameters`)
- `get_model_parameters` — Backend parameter schema for one model ID
- `list_features` — List backend-supported feature groups and their model IDs

### Workspace
- `get_workspace` — Workspace state, assets, and recent operations
- `create_workspace` — Create a workspace (idempotent) with storage directory tree

### Jobs
- `get_job_status` — Read a scheduler job by canonical Job ID
- `get_operation_status` — Read a SQLite-backed workspace operation by Operation ID

### Workflows
- `workflow_catalog` — Read the backend workflow node catalog and supported node schemas
- `list_workflows` — List saved workflow definitions
- `get_workflow` — Read a saved workflow definition and revision
- `validate_workflow` — Validate a workflow graph against the live backend catalog
- `run_workflow` — Start a validated workflow asynchronously (idempotency key required)
- `list_workflow_runs` — List recent workflow runs
- `get_workflow_run` — Read state and attempt summaries (includes `output_asset_id`)
- `cancel_workflow_run` — Cancel a running workflow; reports `cancelled: false` if already completed

### Assets
- `upload_image` — Upload PNG/JPEG/WebP (2 MiB cap); optional `workspace_id` targeting
- `get_asset_metadata` — Canonical metadata including `workspace_id` and `asset_id`
- `get_asset_thumbnail` — Base64 thumbnail (5 MiB cap); resized images, `_thumb.png` sibling probe for meshes
- `download_asset` — Download up to 10 MiB as Base64; larger files return a download URL

### Composite (orchestrated through validated backend workflows)
- `generate_mesh_tool` — Image-to-3D with optional retopo/texture/rig/refine chain
- `texture_mesh_tool` — PBR texture painting on existing mesh
- `auto_rig_mesh_tool` — Auto-rigging (skeleton + skinning weights)
- `retopologize_mesh_tool` — Quad-dominant retopology (GLB output)
- `refine_mesh_tool` — Image-conditioned geometry refinement
- `unwrap_uv_tool` — UV unwrapping
- `segment_mesh_tool` — Semantic segmentation
- `generate_motion_tool` — **Not available**: backend catalog has no `motion_generation` node type

## Composite tool limits

- All composite tools run through validated backend workflows with deterministic idempotency keys
- Each returns `file_id`, `download_url`, `thumbnail_url`, `mime_type`, `metadata`, `job_id`, `model_used`
- Generated meshes larger than 10 MiB cannot be downloaded as Base64; use the `download_url`
- Retopology output format is GLB (`output_format: glb` in `models.yaml`)

## Process behavior

MCP is started as part of the FastAPI application lifespan in `main_singleworker.py` and `main_multiworker.py`. A bad MCP config or failed MCP startup is non-fatal to FastAPI; the API continues running without MCP.

Set `FORMESH_MCP_ENABLED=false` in `.env` to immediately reject all MCP Bearer tokens.

## Health

- `GET /mcp/health` — MCP service liveness (no configuration details exposed)
- `GET /api/v1/system/health` — Backend health with accurate uptime (duration since process start)
- `GET /health` — FastAPI-level health with accurate uptime

## Known limitations

- **Motion generation**: `generate_motion_tool` is not available. The backend catalog has no `motion_generation` node type; calling it returns a clear error. Use the ForMesh3D UI or backend motion API directly.
- **Large file download**: Generated meshes larger than 10 MiB cannot be downloaded as Base64 through MCP. `download_asset` returns a download URL for files >10 MiB instead.
- **Multi-worker session affinity**: MCP runs in `stateless_http` mode, so it is safe behind multiple uvicorn workers. However, MCP session resumption (reconnecting to an existing session after a network blip) is not supported across workers. Each MCP client connection initializes a new stateless session.
- **Composite tool orchestration**: All composite tools run through validated backend workflows. If the backend workflow validation or execution fails, the composite tool returns the backend error. Composite tools do not bypass backend validation.
- **End-to-end testing**: Composite tools are covered by unit tests (52 tests). End-to-end runs against a live GPU backend with model weights have not been performed in this environment.
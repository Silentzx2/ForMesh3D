# ForMesh3D MCP Server

ForMesh3D provides a typed FastMCP server over Streamable HTTP. It exposes an allowlisted interface to existing FastAPI routes. It does not own model inference, GPU scheduling, SQLite, or workspace storage.

## Runtime and network topology

- Source: `mcp/formesh-mcp/src/`.
- Runtime: Python 3.10 with FastMCP 3.4.13.
- Transport: Streamable HTTP.
- Internal MCP listener binds to `127.0.0.1`; `FORMESH_MCP_PORT` sets its internal port (default `8765`).
- Private FastMCP HTTP listener: loopback on an ephemeral port behind the internal TCP listener.
- Public client endpoint: the Studio's `/mcp` route. Next.js proxies MCP protocol and transfer requests to the internal listener.
- FastAPI entrypoints also mount the MCP app at `/mcp` on the private backend listener; this is not the client-facing configuration.
- Normal startup: `scripts/start.sh` launches the internal listener. Stop it alone with `bash scripts/stop_mcp.sh`.

Cloudflare Tunnel or another reverse proxy should target only the Studio on port 3000. Docker Compose publishes the Studio port only; the MCP listener and FastAPI port 7842 remain internal.

## Authentication and configuration

The server uses one personal Bearer token stored as `FORMESH_MCP_TOKEN` in the root environment file. Generate or rotate it from the Studio header's **Connect** control. The verifier reloads the managed environment file on each request, so token rotation takes effect without an MCP restart.

`FORMESH_MCP_ENABLED` defaults to `true`. When disabled, the MCP app is not mounted and the internal listener is not started. An empty or invalid token keeps the protocol endpoint locked. Authentication failures on the protocol endpoint are returned as 404.

The personal MCP token is distinct from the optional backend `P3D_API_KEY`. The MCP backend client uses that backend credential when configured. Host and Origin allowlists accept exact values or the single wildcard `*`. Wildcard transport mode does not disable Bearer authentication.

| Variable | Default | Purpose |
|---|---|---|
| `FORMESH_MCP_ENABLED` | `true` | Enable the MCP integration and internal listener. |
| `FORMESH_MCP_TOKEN` | Empty | Personal Bearer token. |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | FastAPI origin used by the MCP backend client. |
| `FORMESH_MCP_PORT` | `8765` | Internal listener port used by the Studio reverse proxy. |
| `FORMESH_MCP_ALLOWED_HOSTS` | `*` | Host policy for the private FastMCP app; loopback proxy host is added automatically in strict mode. |
| `FORMESH_MCP_ALLOWED_ORIGINS` | `*` | CORS origin policy. |
| `P3D_API_KEY` | Empty | Optional backend API credential, separate from the MCP token. |

Use HTTPS through a trusted reverse proxy for public access. Do not expose the raw TCP listener over public plain HTTP.

## Tool inventory

The current allowlist contains 47 tools. The exact names and argument schemas are defined by the registered tool functions and returned by the live MCP `tools/list` response.

| Group | Capabilities |
|---|---|
| Health | Backend health. |
| Discovery | Model list, feature list, per-model parameters, and remote scheduler resource status. |
| Workspace | Create and inspect workspaces. |
| Jobs and operations | Inspect job, operation, and workflow execution state; cancel supported runs. |
| Workflows | Validate, save, list, inspect, export, import, and execute workflow definitions. |
| Assets | Upload, inspect metadata, retrieve thumbnails, obtain a download route, and delete uploaded files. |
| Composite mesh operations | Seven asynchronous mesh workflows that validate and enqueue existing workflow nodes. |
| Motion | Prompt-conditioned motion submission through the scheduler. |
| LOD | Profile and capability discovery, persisted operation history, and direct scheduler submission. |
| Collision | Profile and capability discovery, persisted operation history, and direct scheduler submission. |
| Texture bake | Profiles, candidates, capability, history, direct submission, and a streaming PNG map route. |
| Game engine export | Profiles, inventory, and an authenticated `.zip` package streaming route. |

Server instructions define model readiness, canonical IDs, parallel read-only calls, sequential dependent mutations, workflow idempotency, and the distinction between Workspace, File, Asset, Job, Operation, and Workflow Run IDs. LOD, collision, bake, and motion submissions return a scheduler Job ID and Operation ID; poll `get_job_status` and `get_operation_status`, not `get_workflow_run`.

## Asset transfer contract

### Upload

`upload(file_path, workspace_id?)` reads a path visible to the MCP server process and calls the regular FastAPI image or mesh upload route. It supports image files up to 50 MiB and mesh files up to 200 MiB.

Remote clients that need to send a file from their own machine can use the authenticated `POST /mcp/upload` route through the Studio proxy. The Studio route handler forwards it internally to the MCP service's root-level `/upload` route. The route requires the personal Bearer token, accepts a multipart `file` field and optional `workspace_id`, detects the file type from its extension, and forwards it to FastAPI. It applies the same 50 MiB image and 200 MiB mesh limits.

The MCP upload tool does not use the direct-upload ticket route. The standard FastAPI browser upload flow can use its own short-lived, single-use ticket endpoints.

### Download

`download_asset(file_id, destination_path?)` checks asset metadata and returns a relative route:

Internal handler: `/api/v1/file-upload/download/{file_id}`

The MCP server implements this route as a custom proxy. It requires the personal Bearer token, validates the file ID, and streams the bytes from FastAPI. The MCP backend client sends the optional backend API credential separately. The public route is `/mcp/api/v1/file-upload/download/{file_id}`; Next.js strips the `/mcp` prefix before forwarding it to the internal MCP service.

The optional `destination_path` is echoed for the local bridge, which saves the file on the client machine. A compatible local bridge can save the file to disk; transfer chunking is client-side behavior. The MCP tool returns the original file; it does not expose a format-conversion argument.

Two additional authenticated streaming routes keep generated binary artifacts out of MCP JSON:

- `GET /mcp/api/v1/bake/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}` streams one baked PNG map (`normal`, `ao`, `curvature`, `orm`, `base_color`, or `thumb`). `get_baked_map_route` returns this public Studio route.
- `GET /mcp/api/v1/system/workspaces/{workspace_id}/export-package?...` builds and streams an engine-ready `.zip` package by calling the backend POST export route. `export_engine_package` returns this public Studio route with validated query options.

Both routes require the personal Bearer token, validate IDs and options, and are exposed publicly under `/mcp/api/v1/...` through the Studio proxy. They stream bytes from FastAPI without exposing backend credentials or filesystem paths.

### Thumbnails and deletion

`get_asset_thumbnail(file_id)` returns Base64 data capped at 5 MiB. This is the only file-content tool that returns file bytes inside MCP JSON.

`delete_file(file_id)` permanently removes an uploaded file and its asset record. It does not delete retained generated workflow outputs or replace the workspace deletion API.

## Agent orchestration contract

- Discover canonical feature and model IDs through `list_features` and `list_models`.
- Select only models reported enabled and ready with weights available. Prefer the manifest's `default_for_feature` marker when unique.
- Use the selected model's YAML parameter schema; omit unspecified values so backend defaults remain authoritative.
- Read-only discovery calls can run in parallel.
- Keep dependent mutations sequential: upload, create or resolve workspace, submit, poll, resolve output, then download.
- Composite mesh tools return a Workflow Run ID immediately. Poll the workflow and resolve the output asset through the workspace API.
- Motion, LOD, collision, and texture bake submissions return a scheduler Job ID and Operation ID. These identifiers are not interchangeable; poll the matching status tools.
- Discover LOD, collision, bake, and engine export settings and readiness through their profile/capability/inventory tools before submitting direct jobs or requesting export routes.
- A queued response is not completion. After an ambiguous mutation timeout, inspect backend state before retrying.
- The scheduler owns remote VRAM admission, GPU placement, offload, and multi-GPU decisions. Client-local VRAM is never passed to a tool.

## Health and lifecycle

- Internal process health: `GET /health` on the loopback listener.
- Public MCP protocol endpoint: Studio `/mcp`; internal listener: loopback `127.0.0.1:8765` by default.
- Start all services: `bash scripts/start.sh`.
- Stop all services: `bash scripts/stop.sh`.
- Stop only the standalone MCP process: `bash scripts/stop_mcp.sh`.
- Logs: `logs/mcp.log` under the project runtime log directory.

## Known limitations

- The server's `upload(file_path)` tool can access only paths available to the MCP server process. Use the authenticated Studio multipart route `/mcp/upload` or a local bridge for client-side files.
- The tool download result is a relative Studio route under `/mcp/api/v1/`, not a signed URL. A client must send the Bearer token with the request.
- Thumbnails are Base64 and limited to 5 MiB. Large mesh files must use the download route.
- Model readiness is host-specific. A model registered as enabled may still lack checkpoints or compatible GPU/runtime dependencies.
- Workflow composite calls are asynchronous. They do not wait for inference to finish.

## Suggested usage flow

### Image to 3D

1. Call `list_models` and choose an enabled, ready image-to-3D model.
2. Upload the reference image with `upload` or the authenticated HTTP route.
3. Create or resolve the workspace.
4. Submit the generation workflow and poll the returned run/job ID.
5. Resolve the retained output asset and use `download_asset` when required.

### Existing mesh processing

1. Resolve the source asset and workspace.
2. Confirm the selected model is ready and supports the requested operation.
3. Submit the supported texture, retopology, UV, segmentation, rigging, or refinement workflow.
4. Poll the returned workflow run or scheduler job.
5. Inspect the retained output and explicitly select it before using it as the next tool's input.

### Text to motion

1. Inspect the ARDY model's readiness and parameter schema.
2. Submit the motion request with a workspace and prompt.
3. Poll the scheduler Job ID and optional Operation ID using the corresponding status tools.
4. Resolve and download the saved animation asset through the workspace APIs.

### LOD, collision, texture bake, and game engine export

1. Read the feature profiles and capability/candidate inventory for the canonical workspace and asset IDs.
2. Submit `generate_lods`, `generate_collision`, or `bake_textures`; poll the returned Job ID and Operation ID, then inspect persisted history.
3. Retrieve one baked map through `get_baked_map_route` and fetch that authenticated relative route.
4. Inspect `get_engine_export_inventory`, then use `export_engine_package` and fetch its authenticated relative route to stream the `.zip` package.

## Security notes

- Do not commit MCP or backend credentials.
- Keep the MCP token separate from `P3D_API_KEY`.
- Use HTTPS through a trusted reverse proxy for remote access.
- Wildcard Host/Origin settings are not an authentication mechanism.
- The raw FastAPI port should not be exposed directly to the public internet.
- The MCP token manager has same-origin CSRF protections; keep the Studio UI private unless its exposure is explicitly intended.

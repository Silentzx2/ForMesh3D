# ForMesh3D MCP Server

The ForMesh3D MCP server exposes reviewed backend capabilities through FastMCP Streamable HTTP. It runs as a **separately supervised process** in the existing container; it is not mounted inside a FastAPI worker.

## Runtime

| Item | Value |
|------|-------|
| MCP endpoint | `http://127.0.0.1:8765/mcp` by default |
| FastAPI endpoint | `http://127.0.0.1:7842` by default |
| Process command | `python -m server`, using the backend-selected Python 3.10 interpreter |
| Source | `mcp/formesh-mcp/src/` |
| PID file | `.pids/mcp.pid` |
| Log | `logs/mcp.log` |
| Transport | Streamable HTTP |
| Authentication | One personal Bearer token, separate from optional internal `P3D_API_KEY` |

FastAPI remains the business, persistence, and scheduler boundary. MCP does not import GPU/model code, access SQLite directly, or access workspace files directly.

## Locked mode and configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `FORMESH_MCP_ENABLED` | `true` | Access gate. `false` disables `/mcp`; no configured token keeps requests locked with HTTP 404 |
| `FORMESH_MCP_TOKEN` | *(none)* | Personal Bearer token; at least 32 characters |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | Backend origin for MCP tool calls |
| `FORMESH_MCP_HOST` | `0.0.0.0` | Public TCP proxy bind host |
| `FORMESH_MCP_PORT` | `8765` | Public TCP proxy port; private HTTP listener uses an ephemeral loopback port |
| `FORMESH_MCP_ALLOWED_HOSTS` | `*` | Host header allowlist; a single `*` disables Host filtering |
| `FORMESH_MCP_ALLOWED_ORIGINS` | `*` | Browser Origin allowlist; a single `*` enables public browser origins |
| `P3D_API_KEY` | *(none)* | Internal FastAPI authentication only |

A single `*` is allowed for public Host/Origin handling; partial wildcards and mixing `*` with exact entries are rejected. Port `8765` is a TCP proxy; the FastMCP HTTP listener binds only to loopback on an ephemeral port, so it is not directly exposed. The proxy forwards the original MCP request unchanged and the existing Bearer-token verifier still authenticates every `/mcp` request. Use HTTPS at a trusted reverse proxy or secure tunnel; do not send the token over public plain HTTP.

`scripts/start.sh` starts the MCP process after the backend. With the default `enabled=true` but no token, the listener is alive and rejects MCP transport requests with 404. A bad MCP configuration or failed MCP startup is non-fatal to FastAPI and the frontend.

## Token management

Open the **MCP** control in the ForMesh3D header and select **Generate Token**. The server writes `FORMESH_MCP_ENABLED=true` and the generated token atomically to the root `.env` file (mode `0600`) and returns the plaintext once.

Use **Rotate Token** to replace it. The verifier re-reads the managed environment file on each authentication attempt, so the previous token is rejected without restarting the MCP process. Status APIs return only whether a token is configured; they never return the secret.

Same-origin checks on token-management POST requests are CSRF protection, not user authentication. Keep the ForMesh3D web UI private. The TCP proxy is reachable on the configured host/port by default; the inner FastMCP HTTP listener is loopback-only. Use HTTPS through a trusted reverse proxy or secure tunnel; keep the Studio UI private.

## Tool inventory (30 tools)

| Group | Tools |
|-------|-------|
| Health | `backend_health` |
| Discovery and resources | `list_models`, `get_model_parameters`, `list_features`, `get_resource_status` |
| Workspace | `get_workspace`, `create_workspace` |
| Job and operation status | `get_job_status`, `get_operation_status` |
| Workflows | `workflow_catalog`, `list_workflows`, `get_workflow`, `validate_workflow`, `run_workflow`, `list_workflow_runs`, `get_workflow_run`, `cancel_workflow_run` |
| Assets | `upload` (canonical), `delete_file`, `get_asset_metadata`, `get_asset_thumbnail`, `download_asset` |
| Composite operations | `generate_mesh_tool`, `texture_mesh_tool`, `auto_rig_mesh_tool`, `retopologize_mesh_tool`, `refine_mesh_tool`, `unwrap_uv_tool`, `segment_mesh_tool`, `generate_motion_tool` |

The live MCP `tools/list` response is authoritative for exact names and JSON schemas. MCP is an allowlisted typed interface, not an arbitrary HTTP proxy.

## Agent orchestration contract

### Parallel calls

- Independent read-only calls may run in parallel when the MCP client supports multiple tool calls. Examples include `list_features`, `list_models`, `get_model_parameters`, `get_resource_status`, `backend_health`, and independent status reads.
- Keep dependent operations sequential: upload → submit → poll → resolve output asset → download.
- Do not issue concurrent writes against the same workspace or asset.
- Do not duplicate a mutation while the earlier request may still have been accepted or queued.

### Model selection and parameters

- Discover canonical feature/model IDs through `list_features` and `list_models`; do not hardcode IDs or aliases.
- A model is selectable only when backend metadata reports `enabled=true`, `status="ready"`, and `weights_available=true`.
- Prefer the unique ready model marked `default_for_feature`. If there is one ready model and no default, use it. If multiple ready models remain without a unique default, ask for an explicit `model_id`.
- Call `get_model_parameters(model_id)` before constructing a parameter dictionary. Send only requested/known keys; omit unspecified values so backend YAML defaults remain authoritative. Workflow validation is the final schema/range check.
- Composite chain parameters are supplied separately for generation, retopology, texture, rigging, and refinement. Each enabled model-backed stage receives its own canonical ready model ID.

### Remote VRAM and scheduler ownership

- `get_resource_status` reports the **remote ForMesh3D server's** GPU capacity. Per-GPU `available_mb` accounts for the GPU monitor's memory buffer and tracked allocations.
- Capacity is a time-sensitive snapshot, not a reservation. The scheduler rechecks resources when the job is submitted.
- Never compare the MCP client's local GPU/VRAM with the remote host and never pass client VRAM to an MCP tool.
- The backend scheduler owns GPU admission, single-/multi-GPU placement, CPU offload, and worker allocation. MCP reports capacity; it does not force device placement or offload.

### Workflow lifecycle and IDs

- Seven mesh composite tools validate the workflow, submit it with a deterministic idempotency key, and return a canonical `run_id` immediately. They do not wait for inference and do not return a completed file ID.
- Poll `get_workflow_run(run_id)`. A completed attempt exposes `output_asset_id`; resolve it with `get_workspace(workspace_id)` to find its canonical `file_id`, then use metadata/download tools.
- `generate_motion_tool` calls the existing motion API and returns a scheduler `job_id` plus optional `operation_id`. Poll each with its matching status tool.
- Keep Workspace IDs, File IDs, Asset IDs, Workflow Run IDs, Job IDs, and Operation IDs distinct. Motion's `input_asset_id` is an Asset ID, not a File ID.
- After an ambiguous network timeout, inspect workflow/job/workspace state before retrying. Workflow retries must reuse the same idempotency key.

## Transfer limits

- `upload(file_path, workspace_id?)`: reads a local image or mesh file from `file_path`, auto-detects image vs mesh from the extension, and calls `/api/v1/file-upload/image` or `/api/v1/file-upload/mesh` directly. No ticket system is used, so the MCP server must share a filesystem with the file; a remote MCP client cannot upload until a streamed upload route exists. Image uploads support backend PNG/JPEG/WebP/BMP/TIFF/TGA formats up to 50 MiB; mesh uploads support GLB/OBJ/FBX/PLY/STL/GLTF/USDZ up to 200 MiB.
- `download_asset(file_id, destination_path?)`: returns metadata and the original file's relative download route (`/api/v1/file-upload/download/<file_id>`). The MCP tool does not expose format conversion. When `destination_path` is provided, the local bridge streams the original file over HTTPS to the local path; the server only echoes the path. File bytes never enter MCP JSON.
- `get_asset_thumbnail`: 5 MiB maximum; thumbnails remain small Base64 MCP results.
- The bridge accepts a local absolute filesystem path or a `file://` URI (including an attachment materialized by the MCP host). The host must expose an attachment as a readable local file; raw attachment bytes are never copied into MCP arguments.
- The download route is the existing relative backend route, not a signed URL, and has no per-download ticket or MCP bearer check. The bridge resolves it against the configured HTTPS server origin; keep the backend behind the same trusted HTTPS reverse proxy and treat `file_id` as access-bearing.
- Backend JSON responses are capped at 16 MiB and error bodies at 64 KiB.

## Health and lifecycle

- `GET /health` on port 8765 — MCP process liveness only.
- `GET /api/v1/system/health` — backend health.
- `bash scripts/stop_mcp.sh` stops only the verified MCP PID; FastAPI, frontend, Redis, and backend jobs remain untouched.
- `bash scripts/stop.sh` stops MCP and the rest of the ForMesh3D services.
- Disabling access via `FORMESH_MCP_ENABLED=false` locks `/mcp`; it does not itself stop the process.

## Known limitations

- Real authenticated MCP-client interoperability and live GPU generation have not been certified by unit/mock tests.
- Large-file downloads use the existing relative backend route, not a signed URL; keep the backend behind the trusted HTTPS reverse proxy.
- Browser viewport snapshots are not exposed.
- Client-side skills and slash-command installation are not shipped by this server; that requires a separately scoped consumer/client integration.

## Tool detail reference

### `upload(file_path, workspace_id?)`
Uploads a local image or mesh file. Reads `file_path` from disk, auto-detects image vs mesh by extension, and posts to `/api/v1/file-upload/image` or `/api/v1/file-upload/mesh` as multipart/form-data. Returns `{file_id, workspace_id, asset_id, filename, file_type, file_size_mb, upload_time, expires_at, mesh_stats?}`.

### `download_asset(file_id, destination_path?)`
Returns metadata and the original file's relative download route (`/api/v1/file-upload/download/<file_id>`). The MCP tool downloads only the original file format; conversion remains outside the MCP download contract. When `destination_path` is provided, the bridge streams the file bytes over HTTPS to the local destination; the server only echoes the path.

### `delete_file(file_id)`
Deletes an uploaded file and its asset record. Calls `DELETE /api/v1/file-upload/{file_id}`. Removes the file from disk, its manifest, thumbnail, and the SQLite asset row (including workspace and operation references). Cannot delete generated workflow outputs.

### `get_asset_metadata(file_id)`
Returns canonical metadata: `{file_id, filename, file_type, file_size_mb, file_size_bytes, sha256, upload_time, expires_at, is_available, thumbnail_url, workspace_id, asset_id}`.

### `get_asset_thumbnail(file_id)`
Returns a Base64 thumbnail capped at 5 MiB. Returns `{file_id, content_type, size_bytes, data_base64}`.

### `get_asset_metadata(file_id)` — same fields as above.

### Composite mesh tools
Each returns `{run_id}` immediately. Poll `get_workflow_run(run_id)` until terminal state.

- `generate_mesh_tool(workspace_id, image_file_id, model_id?, parameters?, retopo?, texture?, rig?, refine?, retopo_model_id?, retopo_parameters?, texture_model_id?, texture_parameters?, rig_model_id?, rig_parameters?, refine_model_id?, refine_parameters?)`
- `texture_mesh_tool(workspace_id, mesh_file_id, image_file_id?, model_id?, parameters?)`
- `auto_rig_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)`
- `retopologize_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)`
- `unwrap_uv_tool(workspace_id, mesh_file_id, model_id?, parameters?)`
- `segment_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)`
- `refine_mesh_tool(workspace_id, mesh_file_id, image_file_id, model_id?, parameters?)`

### `generate_motion_tool(workspace_id, prompt, model_id?, parameters?, seed?, target_skeleton?, target_bones?, input_asset_id?)`
Returns `{job_id, operation_id?}`. Poll `get_job_status(job_id)` and `get_operation_status(operation_id)`.

### Workflow tools
- `create_workspace(workspace_id, name?)`
- `get_workspace(workspace_id)`
- `list_workflows(workspace_id?, limit<=200)`
- `get_workflow(workflow_id)`
- `list_workflow_runs(workspace_id?, workflow_id?, limit<=200)`
- `get_workflow_run(run_id)`
- `cancel_workflow_run(run_id)`
- `validate_workflow(definition, workspace_id?, runtime_inputs?, require_model_weights?)`
- `run_workflow(workspace_id, idempotency_key, workflow_id or definition, runtime_inputs?, require_model_weights?)`

### Discovery tools
- `list_models(feature?)`
- `get_model_parameters(model_id)`
- `list_features()`
- `get_resource_status()`
- `workflow_catalog()`
- `backend_health()`

---

## Suggested usage flow

### Image → 3D Mesh

```
1. upload(file_path="/path/to/image.png") → file_id, workspace_id
2. generate_mesh_tool(workspace_id, image_file_id=file_id, model_id="<chosen_model>")
3. Poll get_workflow_run(run_id) until terminal
4. get_workspace(workspace_id) → output_asset_id → file_id
5. download_asset(file_id, destination_path="/path/to/output.glb")
```

### Existing Mesh → Texture / Rig / Retopo / UV / Segment / Refine

```
1. get_workspace(workspace_id) → find mesh file_id
2. <tool>(workspace_id, mesh_file_id=file_id, ...)  # e.g. texture_mesh_tool, auto_rig_mesh_tool, etc.
3. Poll get_workflow_run(run_id)
4. download_asset(output_file_id, destination_path="/path/to/output.glb")
```

### Text → Motion

```
1. generate_motion_tool(workspace_id, prompt="a walking cycle")
2. Poll get_job_status(job_id)
3. (Optional) get_operation_status(operation_id) if operation_id present
```

---

## Security notes

- Never commit tokens to version control
- Use environment variables or secret managers for CI/CD
- Rotate tokens periodically via the UI header card
- Keep the ForMesh3D web UI private (token management has same-origin CSRF protection only)
- Use HTTPS in production; plain HTTP only for local loopback development
- Port 8765 is public for bearer-authenticated MCP transport; use HTTPS at a trusted reverse proxy and firewall direct HTTP access
- `FORMESH_MCP_ALLOWED_HOSTS=*` and `FORMESH_MCP_ALLOWED_ORIGINS=*` allow public access. Restrict to specific hosts/origins for production security.
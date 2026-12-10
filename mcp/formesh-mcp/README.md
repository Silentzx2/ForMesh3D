# ForMesh3D MCP Server

The ForMesh3D MCP server exposes reviewed backend capabilities through FastMCP Streamable HTTP. It runs as a **separately supervised process** in the existing container; it is not mounted inside a FastAPI worker.

## Runtime

- MCP endpoint: `http://127.0.0.1:8765/mcp` by default
- FastAPI endpoint: `http://127.0.0.1:7842` by default
- Process command: `python -m server`, using the backend-selected Python 3.10 interpreter
- Source: `mcp/formesh-mcp/src/`
- PID file: `.pids/mcp.pid`
- Log: `logs/mcp.log`
- Transport: Streamable HTTP
- Authentication: one personal Bearer token, separate from optional internal `P3D_API_KEY`

FastAPI remains the business, persistence, and scheduler boundary. MCP does not import GPU/model code, access SQLite directly, or access workspace files directly.

## Locked mode and configuration

| Variable | Default | Description |
|---|---|---|
| `FORMESH_MCP_ENABLED` | `false` | Access gate. False keeps `/mcp` locked with HTTP 404; the supervised listener may remain alive |
| `FORMESH_MCP_TOKEN` | *(none)* | Personal Bearer token; at least 32 characters |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | Backend origin for MCP tool calls |
| `FORMESH_MCP_HOST` | `127.0.0.1` on bare host; Docker config may bind container interface | MCP listener bind host |
| `FORMESH_MCP_PORT` | `8765` | Separate MCP listener port |
| `FORMESH_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1` | Exact host names; no wildcards |
| `FORMESH_MCP_ALLOWED_ORIGINS` | *(none)* | Exact browser origins; no paths or wildcards |
| `P3D_API_KEY` | *(none)* | Internal FastAPI authentication only |

`scripts/start.sh` starts the MCP process after the backend. When access is disabled, the listener starts in locked mode and rejects MCP transport requests with 404. A bad MCP configuration or failed MCP startup is non-fatal to FastAPI and the frontend.

## Token management

Open the **MCP** control in the ForMesh3D header and select **Generate Token**. The server writes `FORMESH_MCP_ENABLED=true` and the generated token atomically to the root `.env` file (mode `0600`) and returns the plaintext once.

Use **Rotate Token** to replace it. The verifier re-reads the managed environment file on each authentication attempt, so the previous token is rejected without restarting the MCP process. Status APIs return only whether a token is configured; they never return the secret.

Same-origin checks on token-management POST requests are CSRF protection, not user authentication. Keep the ForMesh3D web UI private. Do not expose the raw MCP listener publicly; use HTTPS through a trusted reverse proxy for remote clients.

## Tool inventory (30 tools: 29 canonical tools plus one deprecated alias)

| Group | Tools |
|---|---|
| Health | `backend_health` |
| Discovery and resources | `list_models`, `get_model_parameters`, `list_features`, `get_resource_status` |
| Workspace | `get_workspace`, `create_workspace` |
| Job and operation status | `get_job_status`, `get_operation_status` |
| Workflows | `workflow_catalog`, `list_workflows`, `get_workflow`, `validate_workflow`, `run_workflow`, `list_workflow_runs`, `get_workflow_run`, `cancel_workflow_run` |
| Assets | `upload` (canonical), `upload_image` (deprecated alias), `get_asset_metadata`, `get_asset_thumbnail`, `download_asset` |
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

- `upload` (and deprecated `upload_image`): accepts filename, file type, byte count and optional workspace ID only. The server issues a short-lived, single-use ticket; the local bridge streams actual image or mesh bytes directly to the backend over HTTPS in 8 MiB chunks. MCP JSON arguments never contain file bytes.
- `get_asset_thumbnail`: 5 MiB maximum; thumbnails remain small Base64 MCP results.
- `download_asset(file_id)`: returns the existing backend download route for every file size. The local `fm3d` bridge adapts it to `download_asset(file_id, destination_path)` and streams bytes over same-origin HTTPS in 8 MiB chunks directly to disk; file bytes never enter MCP JSON.
- Image uploads support backend PNG/JPEG/WebP/BMP/TIFF/TGA formats up to 50 MiB; mesh uploads support GLB/OBJ/FBX/PLY/STL/GLTF/USDZ up to 200 MiB. The backend is authoritative and returns a compression/reduction instruction when a file exceeds its limit.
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
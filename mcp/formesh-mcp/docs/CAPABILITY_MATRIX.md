# MCP capability matrix

Only tools with a concrete existing FastAPI contract are registered.

| MCP tool group | Backend API | Behavior | Notes |
|---|---|---|---|
| Discovery | `GET /api/v1/models`, `/models/{id}/parameters`, `/features` | Read-only | Model readiness remains backend-reported |
| Workspace | `GET /api/v1/system/workspace/{id}`, `POST /api/v1/workspaces` | Read + create | MCP response removes filesystem paths; create also builds storage tree |
| Jobs | `GET /api/v1/system/jobs/{id}`, `/workspace/operations/{id}` | Read-only | Job ID and Operation ID remain separate |
| Workflows | `/api/v1/workflows/*` | Read, validate, run, cancel | Run requires an idempotency key and uses backend workflow state |
| Assets | `/api/v1/file-upload/*` | Upload/download/thumbnail | Upload: PNG/JPEG/WebP, max 2 MiB; download: max 10 MiB; thumbnail: max 5 MiB |
| Composite | Validated workflow runs | Generate, texture, rig, retopo, refine, unwrap, segment, motion | Orchestrated through validated workflows; deterministic idempotency keys; returns file_id + download_url |

## Explicitly deferred

- Large-file authenticated handoff: the current backend exposes ordinary download endpoints, not a signed one-time download URL. MCP does not expose private backend URLs or service credentials.
- Browser viewport snapshot: no authenticated browser-to-MCP bridge has been implemented.
- Raw filesystem, shell, URL proxy, direct SQLite, and GPU/model execution tools are not exposed.

## Composite tool limits

- All 8 composite tools (`generate_mesh_tool`, `texture_mesh_tool`, `auto_rig_mesh_tool`, `retopologize_mesh_tool`, `refine_mesh_tool`, `unwrap_uv_tool`, `segment_mesh_tool`, `generate_motion_tool`) run through validated backend workflows.
- Motion generation (`generate_motion_tool`) calls the backend `/motion` endpoint directly (ARDY model).
- Generated meshes larger than 10 MiB cannot be downloaded as Base64 through MCP; use the download URL returned by `download_asset`.
- Retopology output format is GLB (`output_format: glb` in `models.yaml`).


The 2 MiB upload cap keeps the Base64-encoded tool argument and MCP JSON envelope below FastMCP 3.4.x's default 4 MiB Streamable HTTP request-body limit. Raising it requires a newer, explicitly configured and tested transport body limit.

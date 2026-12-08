# MCP capability matrix

Only tools with a concrete existing FastAPI contract are registered.

| MCP tool group | Backend API | Behavior | Notes |
|---|---|---|---|
| Discovery | `GET /api/v1/models`, `/models/{id}/parameters`, `/features` | Read-only | Model readiness remains backend-reported |
| Workspace | `GET /api/v1/system/workspace/{id}` | Read-only | MCP response removes filesystem paths |
| Jobs | `GET /api/v1/system/jobs/{id}`, `/workspace/operations/{id}` | Read-only | Job ID and Operation ID remain separate |
| Workflows | `/api/v1/workflows/*` | Read, validate, run, cancel | Run requires an idempotency key and uses backend workflow state |
| Assets | `/api/v1/file-upload/*` | Upload/download/thumbnail | Upload: PNG/JPEG/WebP, max 2 MiB; download: max 10 MiB; thumbnail: max 5 MiB |

## Explicitly deferred

- Direct image-to-3D generation endpoint: current request contract does not expose a verified idempotency key. MCP does not call it until duplicate submission can be prevented.
- Direct refinement, retopology, segmentation, UV, rigging, and motion mutation endpoints: exact route contracts exist, but no verified idempotency contract has been established for MCP retries. These operations can be orchestrated through a validated workflow run where supported.
- Large-file authenticated handoff: the current backend exposes ordinary download endpoints, not a signed one-time download URL. MCP does not expose private backend URLs or service credentials.
- Browser viewport snapshot: no authenticated browser-to-MCP bridge has been implemented.
- Raw filesystem, shell, URL proxy, direct SQLite, and GPU/model execution tools are not exposed.


The 2 MiB upload cap keeps the Base64-encoded tool argument and MCP JSON envelope below FastMCP 3.4.x's default 4 MiB Streamable HTTP request-body limit. Raising it requires a newer, explicitly configured and tested transport body limit.

# MCP capability matrix

The current MCP catalog contains **29 canonical tools** backed by reviewed FastAPI routes. The server does not expose arbitrary HTTP, shell, filesystem, SQLite, or direct GPU/model execution tools.

| Group | Canonical MCP tools | Backend contract | Behavior |
|---|---|---|---|
| Health | `backend_health` | `GET /api/v1/system/health` | Backend reachability |
| Discovery/resources | `list_models`, `get_model_parameters`, `list_features`, `get_resource_status` | `GET /api/v1/models`, `/models/{id}/parameters`, `/features`, `/system/scheduler-status` | Read-only model readiness, YAML parameter schema, feature catalog, remote scheduler capacity |
| Workspace | `get_workspace`, `create_workspace` | `GET /api/v1/system/workspace/{id}`, `POST /api/v1/workspaces` | Read/create; responses omit filesystem paths |
| Jobs/operations | `get_job_status`, `get_operation_status` | `GET /api/v1/system/jobs/{id}`, `GET /api/v1/system/workspace/operations/{id}` | Read-only canonical Job/Operation state |
| Workflows | `workflow_catalog`, `list_workflows`, `get_workflow`, `validate_workflow`, `run_workflow`, `list_workflow_runs`, `get_workflow_run`, `cancel_workflow_run` | `/api/v1/workflows/*` | Read, validate, submit asynchronously, inspect, cancel |
| Assets | `upload_image`, `get_asset_metadata`, `get_asset_thumbnail`, `download_asset` | `/api/v1/file-upload/*` | Bounded upload/download/thumbnail |
| Composite | Eight `*_tool` operations | Seven validated workflow submissions + `POST /api/v1/motion` | Mesh tools return Workflow Run IDs; motion returns scheduler Job/Operation IDs |

## Model readiness and parameter contract

A model is selectable only when backend metadata reports:

- `enabled == true`
- `status == "ready"`
- `weights_available == true`

Selection prefers one unique ready model marked `default_for_feature`; otherwise a single ready model may be selected. If multiple ready models remain without a unique default, the caller must provide an explicit model ID. Explicit IDs are also checked against readiness.

Use `get_model_parameters(model_id)` to discover the live YAML parameter schema. Composite tools accept model-specific parameter dictionaries and pass them through backend workflow validation; unknown keys, invalid types, nulls, and out-of-range values are rejected by the backend. Unspecified values are omitted so YAML defaults apply.

## Remote scheduler and VRAM contract

- `get_resource_status` reads `resources.gpu_capacity` from `GET /api/v1/system/scheduler-status`.
- Per-GPU capacity exposes `id`, `name`, `total_mb`, `free_mb`, and `available_mb`.
- `available_mb` is computed by the backend GPU monitor after its memory buffer and tracked allocations. It is a snapshot, not a reservation.
- The MCP caller's local VRAM is never sent to the server. The backend scheduler owns resource admission, multi-GPU placement, and CPU offload decisions.
- The ResourcePlanner now attempts declared multi-GPU placement and model-declared low-VRAM/offload strategies before its final single-GPU overcommit fallback.

## Composite workflow contract

- `generate_mesh_tool` can submit image-to-3D with optional retopology, texture, rigging, and image-conditioned refinement stages.
- Each enabled model-backed stage has an explicit canonical `model_id`; model catalogs for independent stages are resolved concurrently.
- Mesh composite tools call `POST /api/v1/workflows/validate` with node-keyed `runtime_inputs`, then submit to `POST /api/v1/workflows/runs` with a deterministic idempotency key.
- Uploaded `image_file_id` and `mesh_file_id` values are bound as `file_id` in workflow runtime inputs. Workspace Asset IDs remain distinct.
- Composite tools return `run_id`, queued/current status, workspace ID, selected models, idempotency key, and bounded run/attempt summaries. They do not poll or wait for inference.
- Poll with `get_workflow_run(run_id)`. Resolve the final attempt's `output_asset_id` through `get_workspace(workspace_id)` to obtain its canonical `file_id` before metadata/download.
- `generate_motion_tool` calls `POST /api/v1/motion`, sends `workspace_id` and `model_preference`, and returns `job_id` plus optional `operation_id`.

## Multi-tool policy

- Independent read-only calls may run in parallel when supported by the MCP client.
- Dependent calls remain sequential; do not run competing mutations against the same workspace or asset.
- Use composite tools for supported chains. Use `validate_workflow` followed by `run_workflow` for custom DAGs.
- Never treat a queued workflow/job or a successful transport response as completed inference.

## Explicitly deferred

- Signed, one-time large-file download handoff. Current large-file responses contain a relative backend route, not a signed external URL.
- Browser viewport snapshot and browser-to-MCP bridge.
- Client-side skills/slash commands and automated installation; these belong to a separately scoped consumer/client integration.
- Live GPU inference quality and OpenCode/Claude/Cursor end-to-end certification; unit/mock tests do not establish these.

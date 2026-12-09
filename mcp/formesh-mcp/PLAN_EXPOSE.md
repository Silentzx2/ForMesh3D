# PLAN_EXPOSE: ForMesh3D MCP server status

**Repository:** `Silentzx2/ForMesh3D`  
**Branch:** `dev`  
**Status:** Server tools and agent orchestration contract implemented; live deployment/client certification remains pending.  
**Last verified against source:** 2026-12-09

## Runtime architecture

- `scripts/start.sh` launches `python -m server` as a separately supervised process using the backend-selected Python 3.10 interpreter.
- MCP listens on port `8765` by default; FastAPI remains on `7842`.
- `FORMESH_MCP_ENABLED=false` locks `/mcp` with HTTP 404. The process may remain alive in locked mode.
- `bash scripts/stop_mcp.sh` stops only the verified MCP PID without stopping FastAPI, frontend, Redis, or backend jobs. The process may remain alive in locked mode.
- FastAPI single-worker and multi-worker entrypoints do not mount MCP.
- The MCP process calls reviewed FastAPI routes through `BackendClient`; it does not own inference, GPU placement, SQLite, or workspace storage.

## Canonical tools (29)

- Health: `backend_health`.
- Discovery/resource: `list_models`, `get_model_parameters`, `list_features`, `get_resource_status`.
- Workspace: `get_workspace`, `create_workspace`.
- Jobs/operations: `get_job_status`, `get_operation_status`.
- Workflows: `workflow_catalog`, `list_workflows`, `get_workflow`, `validate_workflow`, `run_workflow`, `list_workflow_runs`, `get_workflow_run`, `cancel_workflow_run`.
- Assets: `upload_image`, `get_asset_metadata`, `get_asset_thumbnail`, `download_asset`.
- Composite: `generate_mesh_tool`, `texture_mesh_tool`, `auto_rig_mesh_tool`, `retopologize_mesh_tool`, `refine_mesh_tool`, `unwrap_uv_tool`, `segment_mesh_tool`, `generate_motion_tool`.

## Composite workflow behavior

- Seven mesh composite tools resolve ready models, build a workflow DAG, validate it with node-keyed runtime inputs, and submit it with a deterministic idempotency key.
- Each enabled stage receives its own canonical model ID. Independent model-catalog reads run concurrently.
- Input arguments named `*_file_id` are bound with the workflow runtime key `file_id`, not `asset_id`.
- Image-conditioned refinement receives both the generated mesh edge and the original source image edge.
- Mesh composite tools return a Workflow Run ID immediately; they do not poll, wait for inference, or claim a completed file.
- The caller polls `get_workflow_run(run_id)`. The completed attempt's `output_asset_id` is resolved through `get_workspace(workspace_id)` to the canonical `file_id`.
- `generate_motion_tool` calls `POST /api/v1/motion`, includes `workspace_id` and selected `model_preference`, and returns a scheduler Job ID plus optional Operation ID.

## Model and parameter contract

- A model is selectable only when `enabled=true`, `status="ready"`, and `weights_available=true`.
- Prefer a unique ready `default_for_feature`; if there is exactly one ready model, use it. If multiple ready models remain without a unique default, require an explicit model ID.
- Composite tools accept model-specific parameter dictionaries. Backend workflow validation checks them against the current model YAML schema.
- Omit unspecified values so YAML defaults apply. Do not hardcode resolution, steps, polycount, sampler, checkpoint, or model-specific parameter defaults.

## VRAM and resource ownership

- `get_resource_status` reads remote scheduler capacity from `GET /api/v1/system/scheduler-status`.
- Per-GPU `available_mb` is produced by the backend GPU monitor after its memory buffer and tracked allocations. It is a snapshot, not a reservation.
- Never pass the MCP client's local VRAM as remote capacity. The backend scheduler owns GPU admission, multi-GPU placement, and CPU offload.
- ResourcePlanner ordering was corrected so declared multi-GPU and low-VRAM/offload strategies are evaluated before the final single-GPU overcommit fallback.

## Multi-tool policy

- Independent read-only calls may run in parallel when supported by the MCP client.
- Dependent operations remain sequential; do not run competing mutations against the same workspace or asset.
- Use composite tools for supported chains. Use `validate_workflow` then `run_workflow` for custom DAGs.
- Never blindly retry an ambiguous mutation timeout. Inspect backend state first and reuse the same idempotency key for a workflow retry.

## Relevant implementation files

- `src/server.py`: MCP server construction, initialize instructions, HTTP transport.
- `src/tools/composite.py`: model readiness, workflow builders, async submission, motion submission.
- `src/tools/discovery.py`: model/feature/resource discovery.
- `src/tools/workflows.py`: workflow catalog, validation, submission, run status/cancellation.
- `src/tools/assets.py`: bounded upload/download/metadata/thumbnail tools.
- `backend/api/routers/system.py`: exposes scheduler resource snapshot.
- `backend/core/scheduler/resource_planner.py`: multi-GPU/offload/overcommit selection order.

## Deferred and unverified

- Client-side skills/slash-command bundle and automatic installation. This belongs to the separately scoped consumer/client integration; the server exposes initialize instructions and tools only.
- Live authenticated MCP client compatibility across OpenCode, Claude Code, and Cursor.
- Real GPU inference and output-quality checks for every composite family.
- Signed one-time large-file download handoff; current large-file response is a relative backend route.
- Browser viewport snapshot bridge.
- Full production deployment smoke test and remote multi-agent certification.


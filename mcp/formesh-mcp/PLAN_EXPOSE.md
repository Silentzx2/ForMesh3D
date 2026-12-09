# PLAN_EXPOSE: Composite MCP Tools & Skills (Implementation Status)

**Repo**: `ForMesh3D/mcp/formesh-mcp/`  
**Status**: All composite MCP tools implemented and mounted at `/mcp`  
**Last updated**: 2026-12-09

---

## Implementation summary

All 7 composite MCP tools are implemented in a single file `src/tools/composite.py` and registered via `src/tools/register.py`. Tools run through validated backend workflows with deterministic idempotency keys.

### Tools implemented

| Tool | Backend APIs | Behavior | Notes |
|---|---|---|---|
| `generate_mesh_tool` | `/file-upload/image`, `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | Image-to-3D with optional retopo/texture/rig/refine chain | Node-keyed inputs, deterministic idempotency |
| `texture_mesh_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | PBR texture painting on existing mesh | Forwards `material_style` and `texture_resolution` |
| `auto_rig_mesh_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | Auto-rigging (skeleton + skinning weights) | Accepts extra rig parameters |
| `retopologize_mesh_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | Quad-dominant retopology | GLB output format |
| `refine_mesh_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | Image-conditioned geometry refinement | Fixes dangling edge to `refi` node |
| `unwrap_uv_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | UV unwrapping | Node-keyed mesh input |
| `segment_mesh_tool` | `/workflows/validate`, `/workflows/runs`, `/file-upload/metadata`, `/file-upload/download`, `/file-upload/thumbnail` | Semantic segmentation | Node-keyed mesh input |
| `generate_motion_tool` | N/A | **Not available** | Backend catalog has no `motion_generation` node type; fails honestly |

### Key implementation details

- **Model readiness**: Read from `GET /api/v1/models` → `model_details[model_id].weights_available`, never from `/parameters`
- **Runtime inputs**: Node-keyed (`{"img_in": {"asset_id": ...}}`, `{"mesh_in": {"asset_id": ...}}`), never flat
- **Polling**: `GET /api/v1/workflows/runs/{run_id}`, reads `run.status` (not `/system/jobs`)
- **Output file**: Read from `attempts[].output_asset_id` in workflow run response
- **Idempotency**: Deterministic SHA-256 hash of `[workspace_id, definition, inputs]`
- **Model selection**: Filters by `enabled` + `weights_available` + `status == "ready"`, prefers `default_for_feature`, then VRAM fit
- **Error handling**: Only 404 returns `{}`; other errors re-raised. Auth/token/password patterns return generic message.

### Files

```
src/tools/
├── composite.py          # All composite tools + shared helpers
├── common.py             # safe_error, safe_attempts (output asset IDs), safe_run
├── assets.py             # upload_image (workspace_id param), download_asset (URL for >10MiB)
├── workflows.py          # cancel_workflow_run (already-completed handling)
├── workspaces.py         # create_workspace (via POST /api/v1/workspaces)
├── register.py           # Tool registration
├── discovery.py          # Model discovery (existing)
└── jobs.py               # Job tools (existing)
```

---

## Backend changes

### `backend/api/main_singleworker.py`
- Mounts MCP app at `/mcp` during FastAPI lifespan when `FORMESH_MCP_ENABLED=true`
- Manually enters FastMCP lifespan for session manager initialization
- Health endpoint returns accurate uptime (`time.time() - _PROCESS_START`)

### `backend/api/main_multiworker.py`
- Same MCP mounting as single-worker
- Uses `stateless_http=True` for multi-worker safety

### `backend/api/routers/system.py`
- `PROCESS_START` recorded at import for accurate uptime
- New `POST /api/v1/workspaces` route (DB row + storage directory tree)
- `Body(...)` parameters for JSON body parsing

### `backend/api/routers/file_upload.py`
- `upload_image` accepts optional `workspace_id` form parameter
- `get_file_metadata_endpoint` returns `workspace_id` and `asset_id`
- `get_thumbnail` generates resized image thumbnails (256px max), probes `_thumb.png` sibling for meshes

### `backend/core/utils/thumbnail_utils.py`
- New `generate_image_thumbnail()` function using PIL

### `backend/config/models.yaml`
- `triflow_retopology`: added `output_format: glb` and `required_weight_paths`

---

## What was NOT implemented (deferred)

- Motion generation: no `motion_generation` node type in backend catalog
- Skills directory (`skills/formesh3d/`): not created
- Separate tool files (`generate.py`, `texture.py`, etc.): not created; all in `composite.py`
- Deep multi-agent testing: not performed

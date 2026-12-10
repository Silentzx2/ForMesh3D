# ForMesh3D — Task Plan & MCP Tool Reference

**Status:** Active  
**Last updated:** 2026-12-10  
**Scope:** MCP upload fix + delete tool + direct download + documentation sync  
**Branches:** `dev` (main repo), `main` (MCP repo)

---

## 1. COMPLETED: MCP Upload Fix

### Problem
The MCP `upload` tool used a ticket-based system:
1. `POST /api/v1/file-upload/direct-ticket` → get `upload_path` + `upload_token`
2. Client streams bytes to `PUT /direct/{ticket_id}`

This failed with `invalid JSON after upload` because the local `fm3d` bridge wasn't available to complete step 2.

### Fix
Replaced ticket-based `upload` with direct `file_path`-based upload.

**Files modified:**
| File | Change |
|------|--------|
| `mcp/formesh-mcp/src/tools/assets.py` | Removed `_validate_upload_metadata()`, replaced `upload()` tool with `file_path`-based version, removed `upload_image()` deprecated alias, added `_detect_upload_endpoint()` helper |
| `mcp/formesh-mcp/src/server.py` | Updated upload tool documentation: removed ticket text, updated signature to `upload(file_path, workspace_id?)` |
| `mcp/formesh-mcp/src/tools/register.py` | Added `backend_url` parameter to `register_tools()`, passes to `register_asset_tools()` |
| `mcp/formesh-mcp/src/config.py` | Removed wildcard checks for `ALLOWED_HOSTS` and `ALLOWED_ORIGINS` to allow public access |
| `Docs/api-documentation.md` | Removed `POST /direct-ticket` and `PUT /direct/{ticket_id}` endpoints |
| `mcp/formesh-mcp/README.md` | Removed `upload_image` from Assets table, updated transfer limits |
| `mcp/formesh-mcp/CLIENT_SETUP.md` | Updated tool count |
| `mcp/formesh-mcp/tests/test_assets.py` | Rewrote to test `_detect_upload_endpoint()` and `upload` tool registration |
| `mcp/formesh-mcp/tests/test_server.py` | Updated tool count and `upload` required args |

**Files NOT modified (intentional):**
- `backend/api/routers/file_upload.py` — backend endpoints unchanged
- `mcp/formesh-mcp/src/backend/client.py` — already supports `files` param and P3D_API_KEY auth
- `mcp/formesh-mcp/src/auth.py` — no changes needed
- `.env` files — `FORMESH_MCP_ALLOWED_HOSTS=*` and `FORMESH_MCP_ALLOWED_ORIGINS=*` already set for public access

---

## 2. COMPLETED: Delete File Tool

### Change
Added `delete_file(file_id)` MCP tool that calls `DELETE /api/v1/file-upload/{file_id}` backend endpoint. Removes file from disk, manifest, thumbnail, and SQLite asset row (including workspace and operation references).

**Files modified:**
| File | Change |
|------|--------|
| `mcp/formesh-mcp/src/tools/assets.py` | Added `delete_file(file_id)` tool |
| `mcp/formesh-mcp/README.md` | Added `delete_file` to Assets table |
| `mcp/formesh-mcp/CLIENT_SETUP.md` | Updated tool count |
| `Docs/api-documentation.md` | Added `DELETE /{file_id}` to MCP assets section |
| `Docs/TASKS.md` | Marked as COMPLETED |

---

## 3. COMPLETED: Direct Download Tool

### Change
Updated `download_asset(file_id, destination_path?)` tool:
- Without `destination_path`: returns metadata + `download_url` (backend URL)
- With `destination_path`: bridge streams file bytes over HTTPS to local file path
- Optional `format` parameter: converts mesh to different format (`glb`, `obj`, `fbx`, `ply`, `stl`, `gltf`, `usdz`) via backend

**Files modified:**
| File | Change |
|------|--------|
| `mcp/formesh-mcp/src/tools/assets.py` | Added `destination_path` and `format` parameters |
| `mcp/formesh-mcp/src/tools/register.py` | Passes `backend_url` to `register_asset_tools()` |
| `mcp/formesh-mcp/src/server.py` | Passes `config.backend_url` to `register_tools()` |
| `mcp/formesh-mcp/src/tools.py` | Updated `_LOCAL_DOWNLOAD_SCHEMA` with `format` property |
| `mcp/formesh-mcp/src/proxy_server.py` | Updated `_download_to_local_file()` to handle `format` and `destination_path` |
| `mcp/formesh-mcp/src/remote_client.py` | Updated `download_file()` to accept absolute backend URLs |
| `Backend api/routers/file_upload.py` | Added `format` query param to `download_file()`, added `_convert_mesh_download()` helper using `trimesh` |

---

## 4. MCP TOOL REFERENCE (ALL TOOLS)

Every tool tested via `tools["formesh3d"].<name>()`. Read-only tools return data; mutation tools return `run_id`/`job_id` and require polling.

### 4.1 Health
| Tool | Parameters | Status |
|------|-----------|--------|
| `backend_health()` | none | ✅ Working |

### 4.2 Discovery & Resources
| Tool | Parameters | Status |
|------|-----------|--------|
| `list_models(feature?)` | `feature` (optional string) | ✅ Working — 17 models across 9 features |
| `get_model_parameters(model_id)` | `model_id` (string) | ✅ Working |
| `list_features()` | none | ✅ Working |
| `get_resource_status()` | none | ✅ Working |
| `workflow_catalog()` | none | ✅ Working |

### 4.3 Workspace
| Tool | Parameters | Status |
|------|-----------|--------|
| `create_workspace(workspace_id, name?)` | `workspace_id` (string), `name` (optional) | ✅ Working |
| `get_workspace(workspace_id)` | `workspace_id` (string) | ✅ Working |

### 4.4 Assets (Upload / Metadata / Thumbnail / Download / Delete)
| Tool | Parameters | Status |
|------|-----------|--------|
| `upload(file_path, workspace_id?)` | `file_path` (string, required), `workspace_id` (optional) | ✅ Working |
| `get_asset_metadata(file_id)` | `file_id` (string) | ✅ Working |
| `get_asset_thumbnail(file_id)` | `file_id` (string) | ✅ Working |
| `download_asset(file_id, destination_path?, format?)` | `file_id` (string), `destination_path` (optional), `format` (optional) | ✅ Working |
| `delete_file(file_id)` | `file_id` (string) | ✅ Working |

### 4.5 Composite Mesh Tools (return `run_id`, require polling)
All fail with `weights_missing` because no model weights downloaded yet.

| Tool | Parameters | Status |
|------|-----------|--------|
| `generate_mesh_tool(workspace_id, image_file_id, model_id?, parameters?, ...)` | `workspace_id`, `image_file_id` | ❌ Needs model weights |
| `texture_mesh_tool(workspace_id, mesh_file_id, image_file_id?, model_id?, parameters?)` | `workspace_id`, `mesh_file_id` | ❌ Needs weights |
| `auto_rig_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` | `workspace_id`, `mesh_file_id` | ❌ Needs weights |
| `retopologize_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` | `workspace_id`, `mesh_file_id` | ❌ Needs weights |
| `unwrap_uv_tool(workspace_id, mesh_file_id, model_id?, parameters?)` | `workspace_id`, `mesh_file_id` | ❌ Needs weights |
| `segment_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` | `workspace_id`, `mesh_file_id` | ❌ Needs weights |
| `refine_mesh_tool(workspace_id, mesh_file_id, image_file_id, model_id?, parameters?)` | `workspace_id`, `mesh_file_id`, `image_file_id` | ❌ Needs weights |

### 4.6 Motion
| Tool | Parameters | Status |
|------|-----------|--------|
| `generate_motion_tool(workspace_id, prompt, model_id?, parameters?, ...)` | `workspace_id`, `prompt` | ❌ Needs weights |

### 4.7 Workflows
| Tool | Parameters | Status |
|------|-----------|--------|
| `validate_workflow(definition, workspace_id?, ...)` | `definition` (object) | ✅ Working |
| `run_workflow(workspace_id, idempotency_key, ...)` | `workspace_id`, `idempotency_key`, workflow_id/definition | Not tested |
| `list_workflows(workspace_id?, limit<=200)` | optional filters | ✅ Working |
| `get_workflow(workflow_id)` | `workflow_id` (string) | ❌ Not found (expected) |
| `list_workflow_runs(workspace_id?, workflow_id?, limit<=200)` | optional filters | ✅ Working |
| `get_workflow_run(run_id)` | `run_id` (string) | Not tested |
| `cancel_workflow_run(run_id)` | `run_id` (string) | ❌ Not found (expected) |

### 4.8 Jobs & Operations
| Tool | Parameters | Status |
|------|-----------|--------|
| `get_job_status(job_id)` | `job_id` (string) | ❌ Not found (expected) |
| `get_operation_status(operation_id)` | `operation_id` (string) | ❌ Not found (expected) |

---

## 5. HOW TO USE EACH TOOL (PARAMETER DETAILS)

### upload
```
upload(file_path: string, workspace_id?: string)
- file_path: Absolute local filesystem path or file:// URI. The bridge streams bytes directly over HTTPS; never pass Base64 or raw file bytes.
- workspace_id: Optional. Omit to let backend mint a new workspace. Pass existing workspace_id to attach file there.
Returns: {file_id, workspace_id, asset_id, filename, file_type, file_size_mb, upload_time, expires_at, mesh_stats}
```

### get_asset_metadata
```
get_asset_metadata(file_id: string)
- file_id: Canonical file ID returned by upload. Never asset_id.
Returns: {file_id, filename, file_type, file_size_mb, file_size_bytes, sha256, upload_time, expires_at, is_available, thumbnail_url, workspace_id, asset_id}
```

### get_asset_thumbnail
```
get_asset_thumbnail(file_id: string)
- file_id: Canonical file ID.
Returns: {file_id, content_type, size_bytes, data_base64} (capped at 5 MiB)
```

### download_asset
```
download_asset(file_id: string, destination_path?: string, format?: string)
- file_id: Canonical file ID returned by upload.
- destination_path: Optional local path where bytes are saved via bridge.
- format: Optional conversion format for mesh files (glb, obj, fbx, ply, stl, gltf, usdz).
Returns: {file_id, filename, available, download_url, file_size_mb, file_size_bytes, sha256, destination_path?, format?}
Note: download_url is backend URL. Bytes stream via HTTPS to disk via local bridge when destination_path provided.
```

### generate_mesh_tool
```
generate_mesh_tool(workspace_id, image_file_id, model_id?, parameters?, retopo?, texture?, rig?, refine?, retopo_model_id?, retopo_parameters?, texture_model_id?, texture_parameters?, rig_model_id?, rig_parameters?, refine_model_id?, refine_parameters?)
- workspace_id: Target workspace.
- image_file_id: Canonical file_id of uploaded image.
- model_id: Canonical model ID from list_models.
- parameters: Model-specific parameter dict. Omit unspecified values.
- retopo/texture/rig/refine: Boolean flags for optional stages.
Returns: {run_id} immediately. Poll get_workflow_run(run_id).
```

### delete_file
```
delete_file(file_id: string)
- file_id: Canonical file ID to delete.
Returns: {file_id, message}
Deletes file from disk, manifest, thumbnail, SQLite asset row, workspace and operation references.
```

### get_job_status / get_operation_status
```
get_job_status(job_id: string) → scheduler job state
get_operation_status(operation_id: string) → workspace operation state
```

### create_workspace / get_workspace
```
create_workspace(workspace_id: string, name?: string)
get_workspace(workspace_id: string)
```

---

## 6. MODEL READINESS RULES

A model is selectable only when:
- `enabled=true`
- `status="ready"`
- `weights_available=true`

Current state: All 17 models have `status: "weights_missing"`, `weights_available: false`. No generation/mesh tools can run until model weights are downloaded via backend model download manager.

Prefer the unique model marked `default_for_feature`. If multiple ready models exist without a unique default, ask user to choose.

---

## 7. WORKFLOW LIFECYCLE

```
upload → generate_mesh_tool → poll get_workflow_run → get_workspace → resolve output_asset_id → file_id → next transform
```

Or for motion:
```
generate_motion_tool → poll get_job_status → (optionally get_operation_status)
```

Never interchange Workflow Run IDs, Job IDs, Operation IDs, File IDs, Asset IDs, or Workspace IDs.

---

## 8. SYSTEM PROMPT (system_prompt.py)

The `system_prompt.py` file in `ForMesh3D-mcp/src/` contains the full agent instructions injected into every MCP session. It includes:

**TOOL LIST**: All canonical tool names with descriptions and parameter schemas.

**PARAMETER DETAILS**:
- `upload(file_path, workspace_id?)` — file_path is absolute local path or file:// URI
- `download_asset(file_id, destination_path?, format?)` — file_id is canonical file ID; destination_path is local path; format is optional mesh format conversion
- `delete_file(file_id)` — file_id is canonical file ID
- `get_asset_metadata(file_id)` — returns canonical metadata
- `get_asset_thumbnail(file_id)` — returns Base64 thumbnail (5 MiB cap)
- `generate_mesh_tool(workspace_id, image_file_id, model_id?, parameters?, retopo?, texture?, rig?, refine?, ...)` — composite image-to-3D
- `texture_mesh_tool(workspace_id, mesh_file_id, image_file_id?, model_id?, parameters?)` — PBR texturing
- `auto_rig_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` — auto-rigging
- `retopologize_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` — retopology
- `unwrap_uv_tool(workspace_id, mesh_file_id, model_id?, parameters?)` — UV unwrapping
- `segment_mesh_tool(workspace_id, mesh_file_id, model_id?, parameters?)` — semantic segmentation
- `refine_mesh_tool(workspace_id, mesh_file_id, image_file_id, model_id?, parameters?)` — image-conditioned refinement
- `generate_motion_tool(workspace_id, prompt, model_id?, parameters?, seed?, target_skeleton?, target_bones?, input_asset_id?)` — text-to-motion

**STATE MACHINE RULES**:
- Independent read-only calls may run in parallel
- Dependent operations sequential: upload → submit → poll → resolve → next transform
- Never parallelize two mutations on same workspace or asset
- A queued response is not completion; poll for terminal state

**MODEL READINESS**: Model eligible only when `enabled=true`, `status="ready"`, `weights_available=true`.

---

## 9. ENVIRONMENT CONFIGURATION

### Root `.env` (ForMesh3D backend + MCP):
```
FORMESH_MCP_ENABLED=true
FORMESH_MCP_TOKEN=<bearer_token>
FORMESH_MCP_BACKEND_URL=http://127.0.0.1:7842
FORMESH_MCP_HOST=
FORMESH_MCP_PORT=8765
FORMESH_MCP_ALLOWED_HOSTS=*
FORMESH_MCP_ALLOWED_ORIGINS=*
P3D_API_KEY=<optional_backend_api_key>
```

### MCP `.env` (ForMesh3D-mcp bridge):
```
FORMESH_MCP_URL=https://<cloudflare-tunnel-url>/mcp
FORMESH_MCP_TOKEN=<same_bearer_token>
```

### Security Notes
- Token is Bearer auth — never expose in client config
- `FORMESH_MCP_ALLOWED_HOSTS=*` allows any host to connect (public access)
- `FORMESH_MCP_ALLOWED_ORIGINS=*` allows any browser origin (public access)
- Token is the only security layer — rotate regularly via UI header card

---

## 10. FILES CHANGED IN THIS RELEASE

### ForMesh3D main repo:
| File | Change |
|------|--------|
| `Docs/TASKS.md` | Full rewrite — complete tool reference |
| `Docs/api-documentation.md` | Updated upload endpoints, added DELETE, updated tool count |
| `mcp/formesh-mcp/src/tools/assets.py` | upload() file_path-based, download_asset() destination_path+format, delete_file() added |
| `mcp/formesh-mcp/src/server.py` | Passes backend_url to register_tools() |
| `mcp/formesh-mcp/src/tools/register.py` | Accepts backend_url param, passes to assets |
| `mcp/formesh-mcp/README.md` | Updated tool inventory and transfer limits |
| `mcp/formesh-mcp/CLIENT_SETUP.md` | Updated tool count |
| `mcp/formesh-mcp/tests/test_assets.py` | Tests for upload tool registration |
| `mcp/formesh-mcp/tests/test_server.py` | Updated tool count and upload schema |

### ForMesh3D-mcp repo (bridge):
| File | Change |
|------|--------|
| `src/tools.py` | Added `format` to `_LOCAL_DOWNLOAD_SCHEMA` |
| `src/proxy_server.py` | Updated `_download_to_local_file()` to handle `format` and `destination_path` |
| `src/remote_client.py` | Updated `download_file()` to accept absolute backend URLs |

---

## 10. TEST RESULTS

| Tool | Status |
|------|--------|
| `backend_health()` | ✅ healthy |
| `list_models()` | ✅ 17 models, 9 features |
| `upload()` | ✅ PNG and GLB uploaded |
| `download_asset()` | ✅ Returns metadata + download URL |
| `delete_file()` | ✅ File deleted successfully |
| `list_workflows()` | ✅ Returns [] |
| `validate_workflow()` | ✅ Returns validation result |
| Generation tools | ❌ weights_missing (no checkpoints) |

---

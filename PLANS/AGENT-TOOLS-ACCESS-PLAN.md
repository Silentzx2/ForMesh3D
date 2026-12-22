# Agent Tools & Workspace Access Plan

**Status:** Implemented on `dev`
**Baseline:** `307b36f`
**Date:** 2026-12-22

## Problem

1. `prompt_manager.py` duplicated a manual `TOOL_DEFINITIONS` list containing only **12** of the **18** tools registered in `ToolRegistry` and implemented in `ToolExecutor`. Six tools (`generate_texture`, `segment_mesh`, `get_asset_info`, `delete_asset`, `export_mesh`, `archive_workspace`) were never sent to the model.
2. The Agent lacked read/control tools for existing backend APIs: uploaded media listing/metadata/deletion, mesh refinement (`/api/v1/refine`), available model discovery, system GPU/queue stats, storage breakdown, job history/cancel, saved workflows, and motion presets.
3. No direct filesystem access should be exposed to the Agent — all storage and workspace visibility stays behind existing authenticated FastAPI routes (SQLite remains authoritative).

## Scope

1. **Single source of truth (`prompt_manager.py`):**
   - Replace the manual `TOOL_DEFINITIONS` list with `get_tool_registry().get_schemas()`.
   - Update `SYSTEM_PROMPT` tool summary and `filter_relevant_tools()` keyword map for all 29 tools.
2. **Add missing backend-API tools (`tool_registry.py` + `tool_executor.py`):**
   - `refine_mesh` → `POST /api/v1/refine`
   - `list_uploads` → `GET /api/v1/file-upload/list`
   - `get_upload_metadata` → `GET /api/v1/file-upload/metadata/{file_id}`
   - `delete_upload` → `DELETE /api/v1/file-upload/{file_id}` (destructive)
   - `list_available_models` → `GET /api/v1/system/models`
   - `get_system_stats` → `GET /api/v1/system/stats` + `GET /api/v1/system/scheduler-status`
   - `get_storage_breakdown` → `GET /api/v1/system/storage-breakdown`
   - `list_jobs` → `GET /api/v1/system/jobs/history`
   - `cancel_job` → `POST /api/v1/system/jobs/{job_id}/cancel`
   - `list_workflows` → `GET /api/v1/workflows`
   - `list_motion_presets` → `GET /api/v1/motion/presets`
3. **Context normalization (`orchestrator.py`):**
   - Also fill `image_file_id` for `refine_mesh` when `active_image_file_id` is attached.
4. **Verification:**
   - `python3 -m py_compile` on all modified Python files.
   - Smoke test confirming: `len(registry) == len(executor_dispatch) == len(prompt_schemas) == 29`, schema validation works for new tools, and `filter_relevant_tools` routes each category cleanly while respecting `is_how_to_question` / `is_information_request`.
   - Note: Live hosted API inference and backend HTTP calls require a configured `AGENT_API_KEY` and running backend.

## Out of scope

- No new backend API routes, DB migrations, or dependencies.
- No direct filesystem read/write tools for the Agent.
- Workflow execution stays behind the existing UI `ToolApproval` card.

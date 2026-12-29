# Tool Registration, Execution & Security Design

## Tool Inventory (All Mapped to Real Backend Services)

| Tool | Category | `requires_workspace` | `destructive` / `requires_confirmation` | Idempotent | Backing Endpoint / Service |
|---|---|---|---|---|---|
| `update_plan` | planning | No | No | No | Structured UI plan emission |
| `search_knowledge_docs` | knowledge | No | No | No | SQLite FTS5 `backend/data/agent_knowledge.db` (fallback: maintained Docs files) |
| `list_uploads` | discovery | Yes | No | No | `GET /api/v1/file-upload/list` |
| `list_assets` | discovery | Yes | No | No | `GET /api/v1/system/workspace/{workspace_id}` |
| `get_workspace_state` | discovery | Yes | No | No | `GET /api/v1/system/workspace/{workspace_id}` |
| `get_job_status` | inspection | No | No | No | `GET /api/v1/system/jobs/{job_id}` |
| `get_operation_status` | inspection | No | No | No | `GET /api/v1/system/workspace/operations/{operation_id}` |
| `get_workflow_catalog` | workflows | No | No | No | `GET /api/v1/workflows/catalog` |
| `list_workflows` | workflows | No | No | No | `GET /api/v1/workflows` |
| `save_workflow` | workflows | No | No | Yes | `POST /api/v1/workflows` / `PUT /api/v1/workflows/{id}` |
| `validate_workflow` | workflows | No | No | No | `POST /api/v1/workflows/validate` |
| `run_workflow` | workflows | Yes | No | Yes | `POST /api/v1/workflows/runs` |
| `get_workflow_run` | workflows | No | No | No | `GET /api/v1/workflows/runs/{run_id}` |
| `cancel_workflow_run` | workflows | No | **Yes** | Yes | `POST /api/v1/workflows/runs/{run_id}/cancel` |
| `check_lod_capability` | optimization | Yes | No | No | `GET /api/v1/lod/capability` |
| `generate_lods` | optimization | Yes | No | Yes | `POST /api/v1/lod` |
| `check_collision_capability` | optimization | Yes | No | No | `GET /api/v1/collision/capability` |
| `generate_collision` | optimization | Yes | No | Yes | `POST /api/v1/collision` |
| `check_bake_capability` | optimization | Yes | No | No | `GET /api/v1/bake/capability` |
| `bake_textures` | optimization | Yes | No | Yes | `POST /api/v1/bake` |
| `get_export_profiles` | export | No | No | No | `GET /api/v1/system/export/profiles` |
| `check_export_inventory` | export | Yes | No | No | `GET /api/v1/system/workspaces/{workspace_id}/export-inventory` |
| `list_motion_checkpoints` | animation | No | No | No | `GET /api/v1/motion/checkpoints` |
| `list_motion_presets` | animation | No | No | No | `GET /api/v1/motion/presets` |
| `generate_motion` | animation | Yes | No | Yes | `POST /api/v1/motion` |

## Security & Validation Rules

1. **Server-Side Context Injection:** Any tool accepting `workspace_id` has its argument overwritten/validated against the server's active `state.workspace_id` in `ToolExecutor` before validation and HTTP dispatch. Model output cannot target another workspace.
2. **Identifier Validation:** Every `workspace_id`, `asset_id`, `file_id`, `job_id`, `operation_id`, `workflow_id`, `run_id` is validated against `^[a-zA-Z0-9_-]{1,128}$` (no path traversal, no query/fragment injection).
3. **Destructive Action Gate:** `cancel_workflow_run` sets `requires_confirmation=True` on its Agno `Function`. Agno pauses before execution (`RunPausedEvent` / `TeamRunPausedEvent`), `agent.py` persists `AgentToolApprovalModel` (`ap_<32hex>`, 180s TTL, SHA-256 args hash), and execution happens only via `POST /api/v1/agent/tool-approvals/{id}/execute`.
4. **Idempotency:** Mutating tools (`save_workflow`, `run_workflow`, `cancel_workflow_run`, `generate_lods`, `generate_collision`, `bake_textures`, `generate_motion`) participate in `db.begin_agent_tool_invocation` keyed by `(conversation_id, request_id, tool_name, sha256(args))`.
5. **Bounded Results & Untrusted Metadata:** All tool outputs are serialized to JSON and capped at `max_tool_result_bytes` (16384 bytes) before entering model context. Asset filenames and metadata are marked as untrusted data.
6. **No Shell / Arbitrary Filesystem / Arbitrary HTTP:** `ToolExecutor` talks only to `http://127.0.0.1:7842` with the configured internal Bearer credential and strict timeouts. `search_knowledge_docs` opens `agent_knowledge.db` in SQLite read-only (`?mode=ro`) mode.

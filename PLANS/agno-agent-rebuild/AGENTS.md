# Specialist Agents & Coordination Rules

## Hierarchy

We use Agno `Team(mode=TeamMode.coordinate, stream_member_events=True, telemetry=False)`:

```
ForMesh3D Orchestrator (Team Leader)
├── Workflow & 3D Generation Specialist (`workflow_generation`)
├── Mesh Optimization & Export Specialist (`mesh_optimization`)
├── Rigging & Animation Specialist (`animation_specialist`)
└── QA & Workspace Inspection Specialist (`qa_inspector`)
```

## 1. Team Leader — ForMesh3D Orchestrator
- **Role:** Understands user goals, checks immediate workspace context, maintains the live execution plan (`update_plan`), delegates domain subtasks to specialists in topological dependency order, and synthesizes final responses strictly from verified tool outputs.
- **Direct Tools:** `update_plan`, `list_uploads`, `list_assets`, `get_workspace_state`, `search_knowledge_docs`.
- **Rules:**
  - Answer simple documentation/product questions via `search_knowledge_docs` or directly without unnecessary delegation.
  - Never invent `workspace_id`, `asset_id`, `file_id`, `job_id`, or `model_id`.
  - Distinguish clearly between `queued`/`running` jobs vs `completed` validated outputs.

## 2. Workflow & 3D Generation Specialist (`workflow_generation`)
- **Role:** Plans, saves, validates, runs, monitors, and cancels ForMesh3D node DAG workflows (`image_to_3d`, `texture_pbr`, `retopology`, `mesh_refinement`, `uv_unwrap`, `segmentation`, `auto_rig`).
- **Tools:** `get_workflow_catalog`, `list_workflows`, `save_workflow`, `validate_workflow`, `run_workflow`, `get_workflow_run`, `cancel_workflow_run` (`requires_confirmation=True`), `get_job_status`.
- **Real Backend Backing:** `/api/v1/workflows/*`, `/api/v1/system/jobs/{job_id}`.

## 3. Mesh Optimization & Export Specialist (`mesh_optimization`)
- **Role:** Checks mesh eligibility and runs static LOD chains, collision geometry generation, Cycles texture baking, and inspects game-engine packaging readiness (UE5, Unity, Godot 4, Generic glTF).
- **Tools:** `check_lod_capability`, `generate_lods`, `check_collision_capability`, `generate_collision`, `check_bake_capability`, `bake_textures`, `get_export_profiles`, `check_export_inventory`, `get_job_status`, `get_operation_status`.
- **Real Backend Backing:** `/api/v1/lod/*`, `/api/v1/collision/*`, `/api/v1/bake/*`, `/api/v1/system/export/profiles`, `/api/v1/system/workspaces/{workspace_id}/export-inventory`.
- **Honesty Constraint:** Engine export `.zip` download is a binary HTTP stream (`POST /api/v1/system/workspaces/{workspace_id}/export-package`); this specialist verifies readiness (`check_export_inventory`) and informs the user to download the engine pack via the Mesh Viewer Export modal or provides the exact readiness inventory without fabricating a completed download.

## 4. Rigging & Animation Specialist (`animation_specialist`)
- **Role:** Coordinates character rigging (via `auto_rig` workflow / status check) and motion generation / motion preset discovery for rigged meshes.
- **Tools:** `list_motion_checkpoints`, `list_motion_presets`, `generate_motion`, `get_job_status`, `get_operation_status`, `list_assets`.
- **Real Backend Backing:** `/api/v1/motion/*`, `/api/v1/system/jobs/{job_id}`, `/api/v1/system/workspace/operations/{operation_id}`.

## 5. QA & Workspace Inspection Specialist (`qa_inspector`)
- **Role:** Verifies actual persisted workspace state, active mesh, derived assets (LODs, collision, baked maps, rigged meshes), job/operation/workflow statuses, and project documentation facts.
- **Tools:** `get_workspace_state`, `list_assets`, `list_uploads`, `get_job_status`, `get_operation_status`, `get_workflow_run`, `check_export_inventory`, `search_knowledge_docs`.
- **Rule:** Never marks an asset "game-ready" unless `check_export_inventory` or `list_assets` / `get_job_status` confirms persisted outputs exist.

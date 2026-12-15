# M0 — Live Codebase Audit & Verified Stack Map

Verified directly against `dev` at commit `6d0f8fd41023373c960f2ecc5aec1087533156fa`.

---

## 1. Runtime & Installed Dependencies Verified

No runtime dependency additions or `requirements*.txt` edits are required for v1 of both modules:

| Component | Verified Version / Binary | Location / Proof | Reuse Role |
|---|---|---|---|
| Headless Blender | `Blender 4.0.2` (`/usr/bin/blender`) | Verified `CYCLES` + `bpy.ops.object.bake` + `bpy.ops.export_scene.fbx` | High→Low Cycles map baking, tangent-space normal maps, UE5/Unity FBX export |
| Blender Runner | `find_blender_binary()`, `run_blender_script()` | `backend/pipelines/mesh_utils.py` (L103–200) | Resolve Blender executable & stream bounded subprocess execution |
| Blender Setup Hook | `ensure_blender` | `backend/scripts/install.sh` (L516) | Guarantees Blender availability in native/Docker installs |
| glTF Transform | `@gltf-transform/core`, `functions`, `extensions` `4.5.1` | `node_modules/@gltf-transform/*`, `backend/services/lod_engine.mjs` | Zero-copy glTF inspection, tangent/material binding, texture slot sharing (`ORM`) |
| Python Mesh / Image Stack | `trimesh 4.12.0`, `pymeshlab`, `xatlas 0.0.11`, `open3d 0.18.0`, `PIL 12.3.0`, `scipy 1.15.3`, `numpy 1.26.4` | Verified in `/system/conda/miniconda3/envs/3daigc-api/bin/python` | Preflight inspection, UV validation, PNG channel packing (`ORM`/`MaskMap`), pixel/map QA |

---

## 2. Existing Code Ownership & Integration Points

### Backend Integration Points
| Existing File | Verified Behavior | Exact Planned Extension |
|---|---|---|
| `backend/config/models.yaml` | Single model registry (`mesh_lod`, `mesh_collision`, etc.) | Register `blender_bake` under feature `mesh_bake` (`cpu_only: true`, `vram_requirement: 0`, `weights_required: false`) |
| `backend/config/models/` | Per-model YAML parameter schemas | Add `backend/config/models/blender_bake.yaml` matching runtime schema |
| `backend/api/routers/__init__.py`, `main_singleworker.py`, `main_multiworker.py` | Mount all feature routers under `/api/v1` | Register `mesh_bake` router (`/api/v1/bake*`) alongside `mesh_lod` & `mesh_collision` |
| `backend/core/utils/file_utils.py` | `_TOOL_FOLDER_MAP` (`"lod"`, `"collision"`, etc.) + atomic `publish_*` helpers | Add `"bake": "bake"` + atomic `publish_bake_artifact()` (`bake/vNNN/`) |
| `backend/core/scheduler/multiprocess_scheduler.py` | `_FEATURE_TO_OP_TYPE`, atomic publication on `mesh_lod`/`mesh_collision`, `_mark_job_operation_cancelled`, `_reconcile_orphan_*` | Add `"mesh_bake": "bake"`, atomic `bake/vNNN/` publish & DB commit, cancel/startup `.staging_*` cleanup (using `_sha256_existing_file`, never local imports!) |
| `backend/services/workspace_delete.py` | Asset folder delete (`animation/vNNN`, `collision/vNNN`) | Add `bake/vNNN/` folder cleanup when `asset_type == "baked_glb"` |
| `backend/api/routers/system.py` | `/outputs?category=...`, `/workspaces/{ws_id}/archive`, `/storage-breakdown`, `/jobs/{id}/download` | Add `"bake"` category to outputs & archive (`include=...,bake`), exclude dot-dirs, add `POST /api/v1/system/workspaces/{ws_id}/export-package` (or `/api/v1/export/package`) for Game Engine packs |

### Frontend Integration Points
| Existing File | Verified Behavior | Exact Planned Extension |
|---|---|---|
| `features/workspace/types.ts` | `ToolType`, `ActiveTask['type']` | Add `'bake'` tool type |
| `features/workspace/lib/workspaceRouteContract.ts` | `WORKSPACE_TOOL_SEGMENTS` | Add `'bake'` segment (`/workspace/bake`) |
| `features/workspace/Navigation/LeftNavigation.tsx` | Vertical rail tool stack (`model` .. `collision`) | Add `'bake'` (`Texture Bake`) entry in logical position after `Smart UV` / `Texture` |
| `features/workspace/WorkspaceShell.tsx` | Dynamic panel loader + active tab map | Mount `BakePanel` cleanly via `next/dynamic` |
| `features/workspace/store/workspaceSlices.ts` & `WorkspaceContext.tsx` | Slices, `DERIVED_PATH_RE`, `loadCompletedJobResult`, `runLODGeneration`, `runCollisionGeneration` | Add `'bake'`/`'mesh_bake'`, `runBakeGeneration`, and non-destructive baked material preview state |
| `features/workspace/Viewport/MeshViewer.tsx` & `stores/useViewerStore.ts` | Supports PBR materials, normal maps, occlusion maps, and separate viewer preview state | Load baked low-poly preview (`bakedPreviewUrl`) cleanly on demand without mutating `currentAsset` visual/source identity, or switch between Low-Poly vs Baked inspection cleanly |
| `features/workspace/Viewport/ViewportToolOverlay.tsx` | Bottom-dock `Tool Results` categories (`retopology` .. `collision`) | Add `'bake'` (`Baked Maps`) category |
| `features/workspace/Modals/ExportModal.tsx` | Two-tab modal (`Individual Mesh` \| `Workspace Archive`) | Keep single Mesh Viewer bottom-dock Export button; evolve cleanly to support `Game Engine Pack` (`Unreal 5`, `Unity`, `Godot 4`, `Generic glTF`) while leaving `Individual Mesh` & `Workspace Archive` fast and intact |
| `services/apiClient.ts` | Typed methods (`getCollisionProfiles`, etc.) | Add `getBakeProfiles`, `checkBakeCapability`, `getWorkspaceAssetBakes`, `exportEnginePackage` |

---

## 3. Existing Code Pitfalls to Avoid (Learned from `Docs/MISTAKES.md`)

1. **SchedulerAdapter vs MultiprocessModelScheduler (`MISTAKES.md` #76):** Never access `.model_registry` in router handlers; use `scheduler.get_available_models("mesh_bake")` & `scheduler.validate_model_preference(...)`.
2. **DB Polling Loops (`MISTAKES.md` #78):** Never instantiate `DatabaseManager()` inside subprocess cancel-polling loops; use a pure read-only `sqlite3.connect("file:...?mode=ro", uri=True)` check every `1.0s` + Linux `PR_SET_PDEATHSIG`.
3. **Dot-Directory Archive Leakage (`MISTAKES.md` #77):** Keep excluding `part.startswith(".")` during export packaging & archive assembly so `.staging_*` never leaks.
4. **Cross-Branch Local Helpers:** Use module-level `_sha256_existing_file` inside `multiprocess_scheduler.py` when publishing `mesh_bake` results.
5. **Client Export Limits:** Do not run Blender Cycles baking or multi-asset FBX packaging on the browser main thread or Next.js route timeout (`504` risk on large bakes) — run baking via the asynchronous Redis/scheduler queue and return canonical download URLs for packaged archives.

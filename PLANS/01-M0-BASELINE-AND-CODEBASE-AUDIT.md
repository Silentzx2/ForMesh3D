# M0 — baseline and codebase audit

**No implementation before M0 exits.** This is read-only.

## Baseline

- Confirm repo `Silentzx2/ForMesh3D`, branch `dev`, exact HEAD SHA and tree.
- Record `git status --short` if local checkout exists. For remote-only access, explicitly say local status is unavailable and establish the remote baseline.
- Read complete `AGENTS.md` and `Docs/MISTAKES.md`.
- Re-check branch SHA before every later write. Preserve unrelated changes. Use expected-SHA protection.
- User authorized work directly on `dev`; do not create a task branch or force-push.

## Confirmed starting points (verify again at execution time)

At reviewed baseline `cdd24cfba3b7c00477d547e1fcfa03aa5c38cd15`:

- `backend/requirements.txt` declares `coacd>=1.0`, Trimesh, NumPy, SciPy and rtree.
- LOD has its own `backend/services/lod_service.py`, `backend/api/routers/mesh_lod.py`, `backend/adapters/lod/lod_adapter.py`, registry and Workspace panel.
- Both `backend/api/main_singleworker.py` and `main_multiworker.py` register the LOD router.
- `backend/core/scheduler/multiprocess_scheduler.py` includes scheduler/worker lifecycle and legacy postprocess orchestration.
- `backend/core/scheduler/database_models.py` defines canonical JobStatus, ExecutionStatus and PersistenceStatus transitions.
- `database_manager.py` has workspace asset and active operation helpers.
- `features/workspace/types.ts` already normalizes a collision artifact URL shape, but that alone does not prove collision generation exists.
- Legacy fields are present in `mesh_generation.py`, scheduler filtering/orchestration, `system.yaml`, `buildGenerationParameters.ts` and Workspace types.
- LOD UI files are patterns only; do not extend LOD as a collision workaround.

## Backend audit

Read complete implementations and callers for:
- API route registration in both runtime entrypoints, router exports and OpenAPI.
- Neighboring tool routes: LOD, retopology, refinement and file upload.
- Scheduler, resource planner, queue, factory, adapter loading, job processing, cancellation and retry.
- Model/feature registry and parameter schema.
- DB models/manager, workspace asset ownership, active-operation dedupe, source lineage and permanent deletion.
- Workspace storage manager, canonical path resolver, artifact registration and manifest helpers.
- Docker, setup scripts, CPU/CUDA installation modes and live CI workflows.

Answer with evidence:
1. How does the LOD adapter/feature registry actually dispatch?
2. Can the scheduler run a native CPU geometry task with zero VRAM?
3. Can the scheduler safely support a native GPU library without PyTorch if that option is ever enabled?
4. What exact DB record authorizes a source asset and its path?
5. How are operation dedupe, retries, cancellation, worker crash and timeout handled?
6. Which existing DB fields support asset lineage and QA metadata?
7. Where must route registration happen in both runtime modes?
8. What is the minimum in-scope extension point?

## Frontend audit

Read the entire components and direct callers:
- `features/workspace/Navigation/LeftNavigation.tsx`
- `features/workspace/WorkspaceShell.tsx`
- `features/workspace/Panels/LODPanel.tsx` and `LODAdvancedFlyout.tsx`
- `features/workspace/components/AdvancedSettingsFlyout.tsx` and `useToolPanelState.ts`
- `features/workspace/store/WorkspaceContext.tsx` and `workspaceSlices.ts`
- `features/workspace/types.ts`, `features/workspace/lib/api.ts`, `services/apiClient.ts`
- `features/workspace/Viewport/MeshViewer.tsx`
- `features/workspace/RightPanel/RightAssetsPanel.tsx`
- `features/workspace/Modals/ExportModal.tsx`

Trace source identity, persisted asset ID, panel mount/unmount, capability fetch, query invalidation, task polling, cancel, result discovery, viewer URL, visibility, asset refresh and export. Inventory existing buttons/inputs/sliders/switches/selects/tooltips/flyouts/progress primitives.

## Legacy collision / implicit state inventory

Search the entire repository and external client surface for:
- `generateCollision`, `physics_enabled`, `physics_config`;
- `artifacts.collision`, `collision_url`, collision status fields;
- `enable_postprocess`, `postprocess_mode`, `postprocess_status`;
- old settings, schemas, MCP prompts/tools, saved preferences, model config, export selectors and docs.

For each symbol record definition, writers, readers, persisted state, API exposure, authority, compatibility risk, proposed action and source evidence. Do not remove a field just because one UI no longer uses it.

Find all implicit boolean/state clusters in the new and adjacent feature flow. Record impossible combinations, stale requests, duplicate submissions, retry/cancel races and refresh behavior.

## Geometry and source format audit

- Confirm accepted formats from upload, Workspace asset schema and viewer.
- Determine if a selected file is a single mesh, a scene, or multiple instances.
- Check GLB node transforms, multiple mesh nodes, skinning, morphs and animations.
- Determine how world transforms and source units are preserved.
- Define the supported static geometry matrix and real triangle/size limits.
- Check existing collision metadata/asset handling beyond the normalized URL field.

Use scene-aware loading where needed; do not flatten a multi-node asset with a loader setting that discards transforms or instance identity.

## M0 deliverable / exit

Produce a file-by-file architecture map, branch/HEAD evidence, backend/frontend flow, complete collision flag call graph, implicit state inventory, supported input matrix, reusable component/helper list, smallest required changes and explicit blockers.

M0 passes only when source identity, API contract, scheduler owner, SQLite authority, storage root, viewer ownership and export entry point are understood. No guessed path or API may remain.

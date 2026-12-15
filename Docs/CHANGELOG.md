# Changelog

This log records recent shipped changes. Older implementation detail belongs in Git history.

## 2026-12-14: Dedicated Collision Generator and Workspace panel

- Added CPU-backed static mesh Collision Generator (`coacd_collision` via `backend/services/collision_service.py`, `StaticMeshCollisionAdapter`, and `/api/v1/collision/*` router): supports `convex_decomposition` (`coacd==1.0.14`, `fast`/`balanced`/`precise` presets, isolated child subprocess cancellation with `PR_SET_PDEATHSIG` and read-only SQLite polling, dense-mesh `>20k -> 16k` CoACD working simplification with full-resolution QA), `convex_hull`, and `primitive_proxy` (`box`/`sphere`/`capsule`), structural/approximation QA (`coverage_distance`, `overfill_ratio`), atomic `collision/vNNN/` (`collision.glb`, `collision.json`, `qa.json`) persistence, archive dot-dir filtering, moved `requirements.txt`/`requirements-models.txt` to repo root, and stopped emitting bogus `physics_enabled: true` from generation presets (`generateCollision: false` default).
- Added the Workspace Collision panel (`CollisionPanel.tsx`, `CollisionAdvancedFlyout.tsx`, `/workspace/collision`), non-destructive Three.js viewport collision overlay (`MeshViewer.tsx` + `useViewerStore.ts`), Tool Results `Collision` category, and `collision` archive support in `ExportModal.tsx`.

## 2026-12-14: Static mesh LOD generation and Workspace panel

- Added CPU-backed static mesh LOD generation (`meshoptimizer_lod` via `backend/services/lod_service.py` + `lod_engine.mjs`, `StaticMeshLODAdapter`, and `/api/v1/lod/*` router): generates `LOD1`–`LOD3` while keeping `LOD0` immutable, validates static-only formats (`GLB`/`GLTF` with materials/UVs/hierarchy preserved via `@gltf-transform/functions` + `meshoptimizer`, `OBJ`/`PLY`/`STL` via `pymeshlab`), measures Hausdorff surface deviation, and atomically publishes results to SQLite + workspace `lod/` archives.
- Added the Workspace LOD panel (`LODPanel.tsx`, `LODAdvancedFlyout.tsx`, `/workspace/lod`), Tool Results `LOD` category, and `lod` archive export support in `ExportModal.tsx`.

## 2026-12-13: Focused workspace loading states

- Added first-load skeletons for workspace assets, job history and saved workflows; added lazy-module fallbacks for workspace panels, viewport controls, rig editor and property inspectors. Existing operation progress, mesh loading and background-refresh content remain unchanged.
- Documented the initial-load-only and reduced-motion loading contract in `Docs/DESIGN.md`.

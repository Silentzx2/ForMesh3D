# Changelog

This log records recent shipped changes. Older implementation detail belongs in Git history.

## 2026-12-14: Static mesh LOD generation and Workspace panel

- Added CPU-backed static mesh LOD generation (`meshoptimizer_lod` via `backend/services/lod_service.py` + `lod_engine.mjs`, `StaticMeshLODAdapter`, and `/api/v1/lod/*` router): generates `LOD1`–`LOD3` while keeping `LOD0` immutable, validates static-only formats (`GLB`/`GLTF` with materials/UVs/hierarchy preserved via `@gltf-transform/functions` + `meshoptimizer`, `OBJ`/`PLY`/`STL` via `pymeshlab`), measures Hausdorff surface deviation, and atomically publishes results to SQLite + workspace `lod/` archives.
- Added the Workspace LOD panel (`LODPanel.tsx`, `LODAdvancedFlyout.tsx`, `/workspace/lod`), Tool Results `LOD` category, and `lod` archive export support in `ExportModal.tsx`.

## 2026-12-13: Focused workspace loading states

- Added first-load skeletons for workspace assets, job history and saved workflows; added lazy-module fallbacks for workspace panels, viewport controls, rig editor and property inspectors. Existing operation progress, mesh loading and background-refresh content remain unchanged.
- Documented the initial-load-only and reduced-motion loading contract in `Docs/DESIGN.md`.

## v2.0.0 - 2026-12-12

- Set the ForMesh3D application and package release version to `2.0.0`.
- Removed all repository test files and test-only CI jobs at the owner's explicit direction. Frontend TypeScript, backend Python compilation, and shell syntax checks remain; automated regression coverage is no longer present.
- Updated the README and maintained project references for the v2.0.0 release.

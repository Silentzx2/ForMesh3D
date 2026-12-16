# Ordered Milestones, E2E Verification Plan & Runbook\n\n> Implementation status: M0-M7 are complete for the `v2.0.1` implementation on `dev`. This runbook is retained as the implementation and verification record; current source code and release documentation are authoritative.

---

## 1. Execution Sequence (`M0` → `M7`)

Every milestone follows: **Audit existing code → Implement minimal in-scope slice → Run focused verification → Review diff & cross-layer impact → Advance automatically.**

### M0 - Pre-Implementation Verification (Read-Only Gate)
- Re-confirm `dev` HEAD SHA and clean git status.
- Run a quick uncommitted headless Blender 4.0.2 smoke script baking a UV sphere (high) onto an icosphere (low) (`NORMAL` + `AMBIENT_OCCLUSION` + `Pointiness->EMIT`) + exporting UE5 `LodGroup` + `UCX_` FBX to confirm zero Blender 4.0.2 API quirks.

### M1 - Bake Core Engine & ORM Packer
- Files: `backend/services/bake_service.py`, `backend/services/bake_gltf_bind.mjs`, `backend/services/blender_scripts/bake_cycles.py` (clean modular helper script invoked by `find_blender_binary()`).
- Verify: `fast`/`balanced`/`high` bakes on low-poly LOD/retopo pairs + `188k` high-poly (`civitai_man0`) → UV-unwrapped low-poly; validate non-blank finite PNGs, ORM channels (`R=AO, G=Roughness, B=Metallic`), DirectX `-Y` vs OpenGL `+Y` flip, `TANGENT` attributes in `baked.glb`, zero UV rejection (`LOW_POLY_NO_UV`), cancel via `PR_SET_PDEATHSIG` + `sqlite3` polling, unchanged source SHAs.

### M2 - Bake Model Registry, API, Scheduler & Persistence
- Files: `backend/config/models.yaml`, `backend/config/models/blender_bake.yaml`, `backend/adapters/bake/`, `backend/api/routers/mesh_bake.py`, `__init__.py`, `main_singleworker.py`, `main_multiworker.py`, `file_utils.py`, `multiprocess_scheduler.py`, `workspace_delete.py`, `system.py`.
- Verify: `compileall`, OpenAPI schema check across both single/multiworker entrypoints, live `POST /api/v1/bake` async job → `bake/v001/` atomic publish → SQLite query → reload discovery → failed-regen preservation of `v001` → permanent delete cleanup → zero DB polling log spam.

### M3 - Bake Workspace UI, Flyout, Tool Results & Non-Destructive Preview
- Files: `types.ts`, `workspaceRouteContract.ts`, `LeftNavigation.tsx`, `WorkspaceShell.tsx`, `workspaceSlices.ts`, `WorkspaceContext.tsx`, `useViewerStore.ts`, `MeshViewer.tsx`, `ViewportToolOverlay.tsx`, `apiClient.ts`, `BakePanel.tsx`, `BakeAdvancedFlyout.tsx`.
- Verify: `bun run tsc --noEmit`, live UI check on `/workspace/bake`: pair picker, `Smart UV` redirect when low-poly lacks UVs, `Fast`/`Balanced`/`High`/`Custom` + `Reset`, invalid draft `role="alert"` blocking submit, `Preview Baked` toggle keeping source `Faces` HUD & canonical asset immutable, `Tool Results -> Bake`.

### M4 - Game Engine Export Backend (`engine-export`)
- Files: `backend/services/engine_export_service.py`, `backend/services/blender_scripts/export_engine_fbx.py`, `backend/api/routers/system.py`.
- Verify: Export `.zip` packages across all 4 profiles (`unreal_5`, `unity`, `godot_4`, `generic_gltf`) using a real asset that has `LOD` + `Collision` + `Bake`:
  - **Unreal 5:** Re-import generated `.fbx` in headless Blender verifying `Z-up`, `LodGroup` hierarchy + `SM_<Name>_LOD0..`, external `UCX_SM_<Name>_01..` siblings outside `LodGroup`, DirectX `-Y` green channel flip vs source `+Y`, ORM texture resolution cap (`1024`/`2048`), and `bottom_center` min.y `== 0.0` across visuals + colliders!
  - **Godot 4:** Inspect generated `.glb` via `@gltf-transform` verifying absence of `_LOD0` suffix, appended `-convcolonly` collider nodes, and ORM shared image index.
  - **Unity:** Inspect `.glb` (`_LOD0/_LOD1` hierarchy) & optional `.fbx` (`MaskMap` R/G/A channel verification).
  - Verify `POST /export-package` rejects path traversal & unauthorized workspaces cleanly.

### M5 - `ExportModal.tsx` Game Engine Pack UI
- Files: `features/workspace/Modals/ExportModal.tsx`, `services/apiClient.ts`.
- Verify: `bun run tsc --noEmit`, live UI check of **Game Engine Pack** tab inside bottom-dock Export Modal (still 1 Export button total!), preset cards, missing LOD/Collision disabled states, double-click lock, actual browser `.zip` download, `Individual Mesh` & `Workspace Archive` unaffected (`include=bake` added cleanly).

### M6 - Full End-to-End Integration (`188k` High → `Retopo/LOD` Bake → Engine Export)
- Run full real workflow in `agent-browser` on both desktop (`1440×900`) and mobile (`375×812`):
  1. Start from `188k` mesh → run `LOD` + `Collision` (or reuse persisted `civitai_man0` workspace) → UV unwrap if needed → `Bake Textures` (`Fast` + `Balanced` + `Custom`/Cancel) → `Preview Baked` → reload page confirming state hydration.
  2. Open bottom-dock `Export` → export **Unreal Engine 5** & **Godot 4** packs → inspect downloaded `.zip` binaries programmatically → confirm zero console/page errors and zero `DatabaseManager` polling spam in `logs/master.log`.

### M7 - Docs Sync & Final Audit
- Update `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, `Docs/PRD.md`, `Docs/api-documentation.md`, `Docs/MEMORY.md`, `Docs/CHANGELOG.md` (keep 3 entries), `Docs/MISTAKES.md` (<= 80 lines), and `README.md`.
- Run full CI workflow checks (`bun run tsc --noEmit`, `python -m compileall -q ...`, `bash -n ...`), confirm zero test/spec files (`Docs/MISTAKES.md` #73), complete `AGENTS.md` Section I 10-check audit + FINAL REPORT.

---

## 2. Ready-to-Use Acceptance Checklist

- [x] Headless Blender 4.0.2 bakes real Normal (`+Y`/`-Y`), AO, Curvature, and optional Base/Material transfer cleanly onto UV-mapped low-poly meshes (`GLB` + PNGs + ORM).
- [x] Missing `UV0` on low-poly target fails fast with clear `Smart UV` guidance (no fake outputs).
- [x] MikkTSpace tangents + `ORM` (`occlusionTexture` + `metallicRoughnessTexture` shared image) pass glTF-Transform round-trip validation.
- [x] `BakePanel` + `BakeAdvancedFlyout` support `Fast`/`Balanced`/`High`/`Custom`, `Reset`, live progress/cancel, `Preview Baked`, and `Tool Results -> Bake` with clean accessibility & zero AI slop.
- [x] Bottom-dock `ExportModal` remains the sole mesh/package export entrypoint; `Unreal 5`, `Unity`, `Godot 4`, and `Generic glTF` profiles produce inspected valid `.zip` bundles (`bottom_center`, `target_height_m`, texture cap, LODs, colliders aligned 1:1).
- [x] Canonical source mesh, LODs, collisions, and baked maps remain immutable across failed bakes, cancels, previews, and exports.
- [x] Zero new external dependencies installed; zero test/spec files added; CI static checks pass; `Docs/` synced cleanly.

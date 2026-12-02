# Active Task Tracker

> **Updated:** 2026-12-02  
> **Rule:** `Docs/TASKS.md` <= 150 lines; active work only.

## Completed: Interactive Particle Logo & Live 3D Point-Cloud Preview
- [x] `pointCloudStateMachine.ts` (`inactive` -> `logo_intro` -> `intermediate_cloud` -> `transitioning_to_mesh` -> `inactive`), `pointCloudSamplers.ts`, and `PointCloudStage.ts` (GLSL cursor ray repulsion/glow, 10s heartbeat pulse, `detectQualityTier()` budgets, `prefers-reduced-motion`).
- [x] Wired `MeshViewer.tsx` + `WorkspaceContext.tsx` across all workspace tool pages (`generate`, `texture`, `retopology`, `smart-uv`, `segmentation`, `rigging`, `animate`) and `JobDetailView`.
- [x] Added backend `.fmpc` preview channel (`point_cloud_preview.py`, `multiprocess_scheduler.py`, `GET /api/v1/system/jobs/{job_id}/preview`) and hooks across all enabled & disabled adapters (preserving all YAML/UI parameters) plus `BaseModel.process()` automatic source-mesh preview emission.
- [x] Fixed `thumbnail_utils.py` to match `MeshViewer` radial backdrop (`#5c5c5c` → `#000000`), remove the flat gray floor slab, preserve mesh materials/textures/transforms, and tighten framing zoom.

## Retained Project Follow-ups
- [ ] Verify the live GPU particle-intro -> point-cloud -> final-GLB transition interactively in a browser against running backend workers.
- [ ] Keep Direct3D-S2 disabled until refiner, VAE decode, and final mesh extraction produce valid geometry end-to-end.
- [ ] Record full GPU validation for each supported model; CPU CI does not certify GPU inference.
- [ ] Validate ARDY coordinate handedness and translation units against real checkpoint output.
- [ ] Complete `P0–P7` API/persistence compatibility cleanup only when explicitly scheduled.

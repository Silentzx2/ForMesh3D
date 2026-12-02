# Active Task Tracker

> **Updated:** 2026-12-02  
> **Rule:** `Docs/TASKS.md` <= 150 lines; active work only.

## Completed: Logo-Only Particle Intro & Workspace Performance Optimization
- [x] Simplified `PointCloudStage` (`pointCloudStateMachine.ts`, `pointCloudSamplers.ts`, `PointCloudStage.ts`) to Stage 1 logo-only (`logo_intro` -> `transitioning_to_mesh` -> `inactive`), preserving cursor stardust wake, 10s heartbeat, orbit lock, and completion crossfade.
- [x] Restored backend adapters, `base.py`, `job_queue.py`, `redis_job_queue.py`, `multiprocess_scheduler.py`, and `system.py` to `a9f19b2f` (Stage 2 `.fmpc` preview channel removed).
- [x] Eliminated viewport & React frame drops in `MeshViewer.tsx` (`shadowMap.autoUpdate = false`, scratch quaternions, 30Hz CameraTriad sync, static matrix freeze, rect cache) and `WorkspaceContext.tsx` (`activeJobPollKey` polling stability, unchanged-state guards).
- [x] Fixed `thumbnail_utils.py` to match `MeshViewer` radial backdrop (`#5c5c5c` → `#000000`), remove the flat gray floor slab, preserve mesh materials/textures/transforms, and tighten framing zoom.

## Retained Project Follow-ups
- [ ] Keep Direct3D-S2 disabled until refiner, VAE decode, and final mesh extraction produce valid geometry end-to-end.
- [ ] Record full GPU validation for each supported model; CPU CI does not certify GPU inference.
- [ ] Validate ARDY coordinate handedness and translation units against real checkpoint output.
- [ ] Complete `P0–P7` API/persistence compatibility cleanup only when explicitly scheduled.

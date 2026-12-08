# Project Memory

> **Purpose:** Compact, current implementation reference (canonical files, routes, persistence, and runtime rules). Source code and live OpenAPI schema take precedence.  
> **Contents:** Active tech stack, canonical source paths, enabled workflows, storage/UI architecture, and verification commands (`<= 100` lines).

## Model registry & parameter schemas
- Canonical model definitions live in `backend/config/models.yaml` and per-model parameter schemas live in `backend/config/models/<model_id>.yaml` (validated by `backend/core/model_parameters.py` and `backend/core/config.py`). Each parameter YAML has one top-level `parameters` section co-locating runtime validation and UI metadata; `default_parameters` and `capabilities.parameter_ui` are runtime projections only. Do not recreate model-ID or parameter registries in Python or TypeScript. Required auxiliary weight files are also manifest-owned; invalid, duplicate, or symlinked schema entries fail manifest loading. A single optional `default_for_feature` marker per feature drives scheduler defaults.
- `ModelFactory` imports `adapter.module/class` from the parsed manifest (no parameter policy); API routers (`validate_router_model_parameters`), `validate_workflow_definition`, and scheduler workers validate against the same YAML schema. Enabled models missing adapter metadata fail validation rather than being silently skipped.
- Adapters under `backend/adapters/<model>/` conditionally (`is not None`) forward schema-validated optional upstream parameters to `backend/thirdparty/` pipelines so omitted keys preserve upstream defaults, and report resolved runtime values (such as `max_num_tokens`) in `generation_info`.

## Rig Mode (browser-only, CPU)
- State/pure helpers: `stores/useRigStore.ts` (bones, add/delete, humanoid roles, add-time left/right mirroring, undo/redo, bind FSM). Overlay + bind + mixer hand-off: `features/workspace/Viewport/MeshViewer.tsx`.
- Weights: `features/workspace/rig/skinWeights.ts` + `skinWeights.worker.ts` (<=4 normalized influences, worker >=15k vertices). Role naming: `MIXAMO_ROLE_MAP` + `UAL_ROLE_MAP` in `features/workspace/rig/retarget.ts`.
- Bundled clips: `public/animations/UAL1_Standard.glb` (CC0, 43 clips), loaded once via `features/workspace/rig/bundledLibrary.ts`; Animation panel `Bundled` tab retargets via `SkeletonUtils.retargetClip`, then `bindEmbeddedClip`. Player bar and animated GLB export are unchanged.
- Bind completion publishes bone names through `setLoadedSkeletonBoneNames` so the Animation panel unblocks; re-bind forces the mixer to rebind on the new armature.
- Export ownership: rigged mesh GLB only in `features/workspace/Modals/ExportModal.tsx`, blocked while `needsBind`; animated GLB only in the Animation workflow.

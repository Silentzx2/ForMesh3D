# Project Memory

> **Purpose:** Compact, current implementation reference (canonical files, routes, persistence, and runtime rules). Source code and live OpenAPI schema take precedence.  
> **Contents:** Active tech stack, canonical source paths, enabled workflows, storage/UI architecture, and verification commands (`<= 100` lines).

## Model registry
- Canonical model definitions live in `backend/config/models.yaml`: adapter import targets, enablement, display metadata, supported I/O, VRAM, weight-download flags, defaults, native-target mappings, and per-model inference-profile ownership. Do not recreate model-ID registries in Python or TypeScript. Required auxiliary weight files are also manifest-owned; invalid or duplicate model definitions fail manifest loading. A single optional `default_for_feature` marker per feature drives scheduler defaults.
- `ModelFactory` imports `adapter.module/class` from the parsed manifest; API catalog, runtime probe, and scheduler derive from the same validated settings. Enabled models missing adapter metadata must fail validation rather than be silently skipped.

## Rig Mode (browser-only, CPU)
- State/pure helpers: `stores/useRigStore.ts` (bones, add/delete, humanoid roles, add-time left/right mirroring, undo/redo, bind FSM). Overlay + bind + mixer hand-off: `features/workspace/Viewport/MeshViewer.tsx`.
- Weights: `features/workspace/rig/skinWeights.ts` + `skinWeights.worker.ts` (<=4 normalized influences, worker >=15k vertices). Role naming: `MIXAMO_ROLE_MAP` + `UAL_ROLE_MAP` in `features/workspace/rig/retarget.ts`.
- Bundled clips: `public/animations/UAL1_Standard.glb` (CC0, 43 clips), loaded once via `features/workspace/rig/bundledLibrary.ts`; Animation panel `Bundled` tab retargets via `SkeletonUtils.retargetClip`, then `bindEmbeddedClip`. Player bar and animated GLB export are unchanged.
- Bind completion publishes bone names through `setLoadedSkeletonBoneNames` so the Animation panel unblocks; re-bind forces the mixer to rebind on the new armature.
- Export ownership: rigged mesh GLB only in `features/workspace/Modals/ExportModal.tsx`, blocked while `needsBind`; animated GLB only in the Animation workflow.

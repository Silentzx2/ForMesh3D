# TASKS.md — Rig Mode: browser bones, humanoid roles, free animation library

> Active work only. Shipped history is in `Docs/CHANGELOG.md`; binding decisions in `Docs/DECISIONS.md` (ADR-RIG-001/002). Verified implementation facts in `Docs/MEMORY.md`. Last synced: 2026-12-06.

## 1. Scope and hard constraints

- Goal: in the Mesh Viewer, pick a mesh, enter Rig Mode, click to place bones, assign humanoid roles, CPU-bind basic skin weights, retarget a free CC0 clip library, and export rigged/animated GLBs for Godot / Unity / Unreal.
- Browser-only, CPU-only, zero new dependencies, no Blender/Python/GPU/cloud, no backend endpoint, no persisted source-mesh mutation.
- Export UX: rigged mesh GLB only in the Mesh Viewer bottom-dock Export modal; animated GLB only in the Animation workflow. No duplicate download buttons.
- Project CSS tokens and existing UI primitives only; no parallel icon/dropdown system.
- Verification: `bun test`, `bun run test` (`tsc --noEmit`), `bunx eslint <files>`; never routine `bun run dev` / `bun run build` (USER-BAN).

## 2. Phase status

- [x] Phase 0 — startup/version verification and plan. Zero dependency/backend/setup changes confirmed.
- [x] Phase 1 — bone editor: `stores/useRigStore.ts` + `RigPanel.tsx` + `MeshViewer.tsx` overlay, raycast add, `TransformControls` move, delete re-parent, undo/redo, shared command-dialog role picker.
- [x] Phase 2 — CPU skin binding: `skinWeights.ts` / `skinWeights.worker.ts` (<=4 normalized influences, worker >=15k vertices, progress + cancel), bind FSM, `__rig_armature`, "needs re-bind" badge, rigged GLB + Custom/Mixamo naming in `ExportModal.tsx`.
- [x] Phase 3 — free animation library: bundled `public/animations/UAL1_Standard.glb` (CC0, 43 clips, 65 joints), `rig/retarget.ts` role map + `SkeletonUtils.retargetClip`, Animation panel **Bundled** tab, bind→animation bone-name hand-off, mixer rebind on re-bind, existing player bar + animated GLB export.
- [x] Follow-up defects: stale-export gate (`needsBind`), empty-click deselect so a second root can be placed, imported-skeleton cleanup on re-bind, visibility-aware bone lines, unique bone names on rename, add-time left/right mirroring with one-sided delete.

## 3. Verification and EARLY GATE

- Installed: `three@0.186.1`, `@types/three@0.186.0`, `zustand@5.0.15`, `cmdk@1.1.1`. `SkeletonUtils.d.ts` has no `localOffsets` in this version; options used: `names`, `hip`, `scale`, `useFirstFramePosition`.
- **EARLY GATE PASSED.** `features/workspace/rig/retarget.test.ts` builds a non-identity-rest source rig and a world-aligned Rig Mode target: retargeted quaternion tracks are finite and source/target world quaternions match (`|dot| > 0.999`). The real GLB contains 43 clips, 1 skin, 65 joints and all 22 `UAL_ROLE_MAP` names resolve. Guardrail 12 (skip retarget) was not applied.
- Real UAL rest rotations are non-identity (`pelvis` ~104° X, `root` ~−90° X, `thigh_l` ~160° X), so the existing ARDY local-delta pipeline (`motionClipV1ToThreeClip`) cannot be reused here; both paths coexist.
- v1 deliberately emits **no hip translation track**: fully in-place, no drift, no hip-height scaling. Root motion and hip-height scale are backlog.

## 4. Canonical source map

- State/pure helpers: `stores/useRigStore.ts` (roles, mirroring, bind FSM, undo/redo) + `stores/useRigStore.test.ts`.
- Weights: `features/workspace/rig/skinWeights.ts`, `skinWeights.worker.ts`, `skinWeights.test.ts`.
- Retarget: `features/workspace/rig/retarget.ts`, `bundledLibrary.ts`, `retarget.test.ts`; asset `public/animations/UAL1_Standard.glb`, notice `Docs/THIRD_PARTY_LICENSES.md`.
- Viewer: `features/workspace/Viewport/MeshViewer.tsx` (overlay, bind, mixer), `RigPanel.tsx`, `ViewportToolOverlay.tsx`.
- Animation: `features/workspace/Panels/AnimationPanel.tsx`, `Viewport/AnimationPlayerBar.tsx`, `dynamic/exportAnimatedGlb.ts`, `stores/useAnimationStore.ts`.
- Export: `features/workspace/Modals/ExportModal.tsx`, `utils/clientExporters.ts`.

## 5. Current limitations / backlog

- Live move/rename mirroring: only add-time mirroring is implemented. Renaming one side does not rename its counterpart; no persistent mirror link is stored.
- In-place only: root motion and hip-height scaling are not retargeted; the existing `hasRootMotion` toggle affects the ARDY path only.
- Basic weights: distance-based, no topology/volumetric heat diffusion; label stays "Basic weights".
- Mapping table: role→source mapping is automatic and silent; no editable per-bone mapping UI.
- Asset size: the bundled GLB is 7.3 MB (within the `<= ~20 MB` limit); no trimming build step.
- Remaining UI/WebGL verification is being performed with `agent-browser` (3 independent sessions); results and fixes get appended here.

## 6. Doc sync checklist (done for this phase)

`README.md`, `Docs/CHANGELOG.md`, `Docs/DECISIONS.md`, `Docs/MEMORY.md`, `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, `Docs/TASKS.md`, `Docs/THIRD_PARTY_LICENSES.md`, `Docs/MISTAKES.md`.

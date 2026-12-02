# Active Task Tracker

> **Updated:** 2026-12-02
> **Branch:** feature/outputs-panel-phase-1 (PR #105; base dev)
> **Status:** Phase 2 implementation and CI follow-up fixes pushed; final validation remains.

## Phase 2 — Source-aware Operation Outputs

- [ ] Confirm final backend runtime CI passes, including source isolation, parent-operation lineage, completed/saved filtering, missing/unregistered file handling, and asset-specific thumbnail behavior.
- [ ] Confirm final frontend CI passes: frozen Bun install, TypeScript check, ESLint, contract tests, and production build.
- [ ] Browser-verify desktop, narrow, and short viewports; keyboard focus/Escape; pointer/touch outside dismissal; category loading, empty, error, and retry states.
- [ ] Verify switching workspaces/source meshes clears old content and rejects stale requests.
- [ ] Verify simultaneous category requests remain independent and cache invalidation refreshes results after execution/persistence completes.
- [ ] Verify GLB, GLTF, OBJ, FBX, PLY, and STL outputs load through the existing viewer selection lifecycle; non-mesh files must not expose Load in Viewer.

## Export UX verification

- [ ] Verify Single Mesh GLB and Workspace Archive actions in a browser, including keyboard focus, download failure feedback, and retry.
- [ ] Verify archive contents for each supported category and an empty category selection.

## Known archive boundary

- Collision artifacts are not represented by a canonical workspace archive directory; add a collision category only after its storage contract is implemented and persisted.

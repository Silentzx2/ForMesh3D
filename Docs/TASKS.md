# Active Task Tracker

> **Updated:** 2026-12-02
> **Scope:** Export UX consolidation only. All items below were implemented in this change.

## Phase 0 — Single source of truth

- [x] Keep the Mesh Viewer bottom-dock Export button as the only entry point for mesh export.
- [x] Replace variant-driven export with two independent actions: Single Mesh GLB and Workspace Archive.
- [x] Remove Game-Ready, Source Master, LOD-package, and export quick-profile UI/state.
- [x] Remove duplicate mesh/file export controls from Job Details, Property, Rigging, Segmentation, and UV surfaces.
- [x] Preserve dedicated animation clip exports and motion-clip downloads.

## Phase 1 — Explicit workspace archive

- [x] Keep the archive as a separate `.tar.gz` action; it never shares a button or mode toggle with Single Mesh GLB.
- [x] Expose all currently supported archive categories with explicit checked state and selected-category count.
- [x] Default to all supported categories; disable archive export when the workspace is missing or no category is selected.
- [x] Include only files already persisted under the selected workspace categories; do not claim that the archive generates missing assets.
- [x] Keep the backend archive route and path validation unchanged.

## Phase 2 — Deterministic state and documentation

- [x] Model export state as idle, exporting(action), success(action), or failed(action, message), with reducer tests for valid and stale transitions.
- [x] Prevent concurrent export actions; keep action-specific loading, disabled, success, and error feedback.
- [x] Remove stale export-profile persistence and unused export state from retired panel actions.
- [x] Update product, design, architecture, API, memory, decision, changelog, and README documentation.

## Scope boundaries

- Animation Motion Clip / animated GLB / NPZ clip export controls remain separate by design.
- Backend job artifact routes and internal source/production artifact selection remain for existing pipeline compatibility; they are not exposed as duplicate mesh-export UI.
- Collision artifacts have no canonical workspace archive directory in the current storage layout, so no speculative archive category was added.

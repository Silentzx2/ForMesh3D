# Active Task Tracker

> **Updated:** 2026-12-04  
> **Scope:** Tool Outputs Mini Split-Rail (`ViewportToolOverlay.tsx`) & 2-Tab Export Modal (`ExportModal.tsx`).

## 1. Tool Outputs Mini Split-Rail (`ViewportToolOverlay.tsx`)

- **Goal:** Replace the mesh version selector with a compact `340px` translucent **Mini Split-Rail** for derived outputs (`Retopo`, `UV`, `Texture`, `Rigging`, `Animation`, `Orientation`). `Base` stays in `RightAssetsPanel`.
- **Layout:**
  ```text
  Collapsed: [ Tool Outputs (6) ▾ ]
  Expanded:
  +---------------+------------------------------------------+
  | ● Retopo (4)  |  +----------------+  +----------------+  |
  |   UV (1)      |  | [GLB]      [×] |  | [OBJ]          |  |
  |   Texture (2) |  |  3D Thumbnail  |  |  3D Thumbnail  |  |
  |   Rigging (1) |  | 20k Quad  v002 |  |           v003 |  |
  | [ Close ▴ ]   |  +----------------+  +----------------+  |
  +---------------+------------------------------------------+
    108px fixed      232px (2-col grid, aspect 3:4, scrolls)
  ```
- **Card corners:** Top-left `[GLB]` & bottom-right `v002` always visible; top-right `[×]` delete & bottom-left info appear on hover / `focus-within`. Clicking card loads mesh directly; `Escape` or outside click closes.

## 2. Export Modal 2-Tab Split (`ExportModal.tsx`)

- **Goal:** Separate **Single Mesh GLB** (with workspace mesh selector + filename) and **Workspace Archive (.tar.gz)** into 2 explicit tabs (`exportTab: 'individual' | 'archive'`) so neither crowds the other.
- **Layout:**
  ```text
  +--------------------------------------------------+
  |  [ ● Single Mesh GLB ]   [ Workspace Archive ]   |
  +--------------------------------------------------+
  |  Tab 1: Preview + Filename + Mesh Radiogroup     |
  |  Tab 2: 9 Archive Category Checkboxes (.tar.gz)  |
  +--------------------------------------------------+
  ```
- **State:** `exportTab: 'individual' | 'archive'`, `selectedCandidateId`, `selectedArchiveCategories`, `exportUiReducer` (`idle` | `exporting` | `failed`), `focus-visible:ring-2` on all controls.

## 3. Checklist

- [x] `WorkspaceContext` / `WorkspaceShell`: workspace+tool-scoped `isExecuting`, `runningTools` nav pill, `floatingJobState` pill, `logs-overlay` `md:left-[66px]`.
- [x] Split `ExportModal.tsx` into 2 explicit tabs (`Single Mesh GLB` | `Workspace Archive`).
- [x] Add `Tool Outputs` Mini Split-Rail in `ViewportToolOverlay.tsx` (derived outputs, `aspect-[3/4]`, hover/focus `[×]` delete).
- [ ] Verify with `bun install --frozen-lockfile && bun run build` on Kaggle.

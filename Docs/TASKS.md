# Active Task Tracker

> **Updated:** 2026-12-03  
> **Scope:** Tool Outputs Mini Split-Rail in `ViewportToolOverlay.tsx` (plan only — not yet implemented).

## 1. Goal

Replace the plain `<select>` mesh version dropdown in `features/workspace/Viewport/ViewportToolOverlay.tsx` with a compact, translucent **Mini Split-Rail** popover for derived tool outputs (`Retopo`, `UV`, `Texture`, `Rigging`, `Animation`, `Orientation`). The `Base` mesh remains in `RightAssetsPanel`.

## 2. Layout (ASCII)

```text
Collapsed:
[ Tool Outputs (6) ▾ ]

Expanded (fixed left rail + independently scrollable 2x2 right grid):
+--------------+---------------------------------------+
| ● Retopo (4) |  +---------------+  +---------------+ |
|   UV (1)     |  | [GLB]  Thumb  |  | [OBJ]  Thumb  | |
|   Texture(2) |  | 20k Quad v002 |  | 50k Quad v003 | |
|   Rigging(1) |  +---------------+  +---------------+ |
|              |                                       |
|              |  +---------------+  +---------------+ |
|              |  | [GLB]  Thumb  |  | [GLB]  Thumb  | |
| [ Close ▴ ]  |  | 10k Tri  v004 |  | 80k Quad v005 | |
+--------------+---------------------------------------+
                  ▲ right grid scrolls when > 4 items
```

## 3. Logic & State

- **Data source:** Filter `workspaceMeshVersions` to derived outputs (`!v.is_base`); never duplicate `Base` here.
- **Category grouping:** Group by `operation_type` / `category` into `Retopo`, `UV`, `Texture`, `Rigging`, `Animation`, `Orientation`. Hide empty categories.
- **Default category:** Select the category of the currently active mesh, or the first non-empty category.
- **Click-to-load:** Clicking any thumbnail card calls `selectAsset` + `loadModelInViewer(version.url, ...)` directly (no extra Load button).
- **Hover/Focus Delete:** Cards are taller vertical (`aspect-[3/4]`) with no permanent buttons; hovering or focusing (`group-hover` / `group-focus-within`) reveals a top-right `[×]` delete button (`e.stopPropagation()`).
- **Independent scroll:** Left rail (`108px`) stays fixed; right 2-column grid (`232px`) uses `max-h-[280px] overflow-y-auto`. Total popover width `340px`.
- **Close behavior:** `Close ▴` button or `Escape` key collapses back to the trigger pill.

## 4. UI/UX & Accessibility (`ui-ux-pro-max` + `Docs/DESIGN.md`)

- **Surface:** Translucent dark glass (`bg-[hsl(var(--surface-1))]/80 backdrop-blur-md border border-[hsl(var(--border))]`).
- **Active state:** `--primary` gold border/ring on the active card and left indicator bar on the active category.
- **Accessibility:** Visible `focus-visible:ring-2 focus-visible:ring-ring`, semantic `<button>` elements, ≥44px touch target height on rail items, `prefers-reduced-motion` respected.

## 5. Checklist

- [x] Add `toolOutputsOpen` and `activeToolCategory` state in `ViewportToolOverlay.tsx`.
- [x] Replace the `<select>` dropdown with the Mini Split-Rail trigger pill and popover.
- [x] Wire click-to-load, `Escape` close, and independent right-grid scrolling.
- [ ] Verify narrow/short viewports and `bun run build` on Kaggle.

## 6. Export Modal 2-Section Split (`ExportModal.tsx`)

- **Goal:** Separate `ExportModal` into 2 explicit tabs (`Individual Mesh` vs `Workspace Archive`), add a workspace mesh selector (`Base` + derived versions), and fix `.tar.gz` archive download to use `/api/v1/system/workspaces/{workspace_id}/archive?include=...` directly.
- **Layout:**
  ```text
  [ ● Individual Mesh ]  [ Workspace Archive (.tar.gz) ]
  Tab 1: Mesh selector dropdown + Format pills (GLB/GLTF/FBX/OBJ/STL/PLY) -> [Download]
  Tab 2: Category checkboxes (mesh, texture, retopo, uv, segment, rig, anim, thumbs, meta) -> [Download .tar.gz]
  ```
- **State:** Explicit `exportTab: 'individual' | 'archive'`, `selectedMeshId: string`, `archiveCategories: string[]`, and `exportUiReducer` (`idle` | `exporting` | `failed`) with `focus-visible:ring-2` on all controls.
- [x] Implement 2-tab `ExportModal.tsx` with individual mesh selector and `.tar.gz` archive categories.

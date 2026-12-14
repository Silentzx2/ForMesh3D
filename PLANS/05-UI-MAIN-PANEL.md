# Dedicated LOD panel — main surface

## Placement

Create one dedicated LOD Generation panel inside the existing Workspace panel/navigation architecture. It is a new feature panel, not a new application page or workspace shell.

M0 must identify the actual panel registry, navigation ownership, sizing rules, selected-asset context, and a sibling panel with similar behavior. Reuse those patterns. Preserve the desktop shell and use the existing responsive overlay behavior; do not build a separate mobile UI.

## Main workflow

The user should quickly identify:
1. Which persisted source mesh is selected.
2. Which supported LOD profile will be used.
3. How many lower-detail levels will be generated.
4. Whether the operation is ready, running, complete, unsupported, or failed.

Keep advanced algorithm controls in the flyout.

## Component inventory

Use verified project components only. Exact component names/import paths are selected in M0.

| Item | Existing component category | Behavior |
|---|---|---|
| Panel header/help | Existing panel header, typography, tooltip | LOD Generation title and short purpose |
| Source summary | Existing asset row/summary | Read-only source name/type/selected state |
| Preset | Existing dropdown/listbox | Backend-supported profiles only |
| Lower LOD count | Existing dropdown/listbox or segmented control | One, two, or three lower levels; LOD0 excluded |
| Preservation | Existing locked switch/badge or read-only indicator | Always on; cannot disable required preservation |
| Advanced | Existing flyout/popover trigger | Opens detailed controls |
| Generate | Existing primary button | One operation; synchronous duplicate-action protection |
| Progress/status | Existing operation progress/status | Real stage and canonical job state |
| Results | Existing compact rows/cards/badges | Actual persisted levels and metrics |

Do not create an HTML select/input/button/tooltip or custom style system. Do not hardcode unsupported options.

## Preset

Options and parameter ranges come from the backend-supported profile contract. Show a brief description through existing help/tooltip patterns. If no profile/capability is available, disable generation with a readable reason. Do not assume Balanced, Quality, or Performance presets exist until M0 verifies them.

## Lower LOD count

User-facing wording must explicitly mean one to three generated lower levels. LOD0 is the source and is not counted. If the backend's existing lod_count semantics differ, map without breaking existing callers. Never show/generate unrequested placeholder levels.

## Generate action

Disable when no persisted source is selected, asset is unsupported, profile/runtime capability is unavailable, input is invalid, or the same operation is active. Use project button conventions and an immediate action lock or existing idempotency mechanism; render-state alone cannot prevent duplicate submissions.

Show queued/processing only after server acceptance. Lock conflicting settings while work is active. A source selection change must not mutate the submitted operation.

## Dynamic panel content

- No source: select-a-mesh guidance.
- Initial source/capability load: existing content-shaped skeleton only while genuinely loading.
- Unsupported asset: reason and no Generate.
- Ready: source, preset, count, preservation indicator, Advanced, Generate.
- Queued/processing: real stage, measured or indeterminate progress, existing cancellation action.
- Completed: actual per-level metrics and validation.
- Warning: distinguish non-blocking warnings from clean pass.
- Failed/cancelled: concise cause and safe existing retry/new-operation action.
- Stale source/result: show which source produced the result; never retarget silently.

## Results and export

Show each level's label, actual triangle/vertex counts, file size, reduction from previous level, geometry metric/proxy, and preservation/QA state.

No per-row download icons and no second export action. Inspect through existing viewer selection; download through existing Mesh Viewer bottom-dock Export.

## Layout

Fit normal content without a visible main-panel scrollbar at supported desktop sizes. No horizontal overflow. Keep controls compact and aligned to sibling panels. Never clip required controls. Use existing responsive sizing/overlays for smaller viewports. No full-panel blur layers or blanket transitions.

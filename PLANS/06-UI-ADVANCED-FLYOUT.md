# Advanced settings flyout

## Purpose

The Advanced flyout contains algorithm-specific controls for deliberate tuning. The normal workflow remains usable without opening it. Use an existing flyout, popover, drawer, or equivalent primitive discovered in M0; do not create another overlay framework.

## Candidate controls

Expose only settings supported by the selected production algorithm and backend profile.

| Control | Existing input category | Rule |
|---|---|---|
| Per-level target reduction | Numeric input or slider | One target per requested level; target is not a promise |
| Maximum geometric error | Numeric input or slider | Only if the algorithm provides a meaningful metric and units |
| Preserve boundary edges | Toggle | Default from backend profile; explain trade-off |
| Protect sharp features | Toggle | Only if algorithm supports it |
| Protect UV seams | Toggle | Only if supported; required UV preservation remains mandatory |
| Material/submesh boundaries | Locked indicator | Mandatory preservation; cannot switch off |
| Preserve UV/materials/transforms | Locked-on indicator | Mandatory preservation contract |
| Reset to preset | Secondary button | Restores backend defaults for the selected profile |

Do not show unsupported, ignored, or decorative controls. Omit controls that provide no real user value.

## Preset/custom behavior

- Backend owns preset defaults and valid parameter ranges.
- Selecting a preset resets advanced values to its defaults unless existing product convention says otherwise.
- Custom mode appears only if backend schema and algorithm support it.
- Source changes must not leak stale values between asset classes.
- Reject or normalize invalid numeric drafts using existing shared input behavior. Never submit NaN, infinity, or out-of-range values.

## Flyout behavior

- Use the existing project primitive and accessible open/expanded semantics.
- Position relative to the panel and keep within viewport bounds using existing collision/flip behavior.
- Provide a visible close action; support Escape and outside click according to the primitive.
- Focus enters predictably and returns to the trigger when closed if the primitive supports it.
- No hover-only actions.
- Lock settings while an operation is queued/running.
- Reset changes settings only; it must not cancel, restart, or submit work.

## Help and tooltips

Reuse the existing Tooltip primitive and its delay, placement, and accessibility conventions. Explain unfamiliar terms, units, whether a value is a target/limit/requirement, and why a control is unavailable. Show help on keyboard focus as well as pointer hover. Important errors/statuses must remain visible outside a tooltip.

## Output format/export

Do not add an output format selector unless M0 proves it is required and owned by the LOD operation. Do not add download actions. Export remains in the Mesh Viewer bottom dock.

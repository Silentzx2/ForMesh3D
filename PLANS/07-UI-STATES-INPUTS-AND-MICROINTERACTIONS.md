# UI states, inputs, and microinteractions

## State ownership

One canonical backend operation/job state owns submitted work. Local UI state is only for unsent form drafts and flyout visibility. Avoid multiple booleans that permit contradictory states. M0 must map this display model to existing canonical enums.

## UI state table

| State | Display | Actions |
|---|---|---|
| No source | Persisted mesh selection guidance | No generation |
| Source loading | Existing skeleton only during real initial load | No generation |
| Unsupported | Exact unsupported class/format reason | Change source |
| Capability unavailable | Missing worker/runtime reason | No generation; no silent fallback |
| Ready | Source, preset, lower count, preservation, Advanced, Generate | Edit/submit |
| Invalid draft | Field-specific error and accepted range | Correct; submit disabled |
| Submitting | Prevent repeat click until server responds | No second submit |
| Queued | Canonical accepted operation/job state | Cancel through existing lifecycle |
| Processing | Actual stage and measured/indeterminate progress | Cancel through existing lifecycle |
| Cancellation requested | Cancellation is pending, not yet complete | Wait for terminal server state |
| Completed/validated | Persisted levels and actual metrics | Inspect/export through existing paths |
| Completed with warning | Artifacts and non-blocking warnings separated | Inspect; export only allowed artifacts |
| Failed | Safe user-facing cause; diagnostics stay in logs | Safe retry/new operation |
| Cancelled | Cancellation confirmed and cleanup complete | New operation |
| Stale source/result | Identify the source that produced result | Select source or new operation |

Do not create a new backend status enum if an existing one covers the lifecycle.

## Input inventory

- Preset: existing dropdown/listbox with backend-owned options.
- Lower LOD count: dropdown/segmented control, one to three.
- Per-level reduction: existing numeric input or slider, selected after M0 based on sibling conventions and valid units.
- Error threshold: input/slider only if meaningful and supported.
- Optional algorithm flags: existing toggles, verified only.
- Mandatory preservation: locked-on display, not an off switch.
- Actions: existing buttons.
- Help: existing Tooltip/popover.
- Progress/outcome: existing status/progress/badge primitives.

No raw HTML controls and no new icon package.

## Validation behavior

- Validate on change/blur using current shared conventions.
- Preserve local drafts for debounced controlled inputs; do not allow snap-back.
- Flush drafts on blur where required by existing behavior.
- Cancel stale debounced writes when source or preset changes.
- Backend validation is authoritative.
- Errors must be visible, field-specific, and accessible; tooltip-only errors are not allowed.
- Do not invent default options when the server has not supplied a supported profile.

## Hover, focus, and keyboard

- Reuse shared tooltip timing and placement.
- Hover reveals supplementary help only; never make hover the only path to an action.
- Keyboard focus reveals the same essential help/affordance.
- Preserve visible focus indicators.
- Dropdown/listbox keyboard behavior comes from the existing component.
- Flyout closes through its supported Escape and visible close behavior.
- Focus cannot remain behind a closed/off-screen flyout.
- Disabled controls expose a readable reason.
- Existing primitives must provide accessible names and expanded/pressed/disabled semantics.

## Submit, cancel, retry, source switching

- Rapid double-click creates at most one operation.
- Acquire a synchronous action lock or existing idempotency primitive before awaiting.
- Backend idempotency and ownership validation remain mandatory.
- Source changes after submission cannot retarget the running operation.
- Cancellation is complete only after backend terminal state and cleanup are confirmed.
- Retry cannot overwrite another operation's artifacts.
- Refresh/reopen recovers canonical server state, not volatile local state.
- A result cannot appear to belong to an unrelated currently selected mesh.

## Layout and scrollbar behavior

- No visible scrollbar in the main panel at standard desktop viewport size.
- No horizontal scrollbar and no clipped required controls.
- Keep the main panel short; move advanced controls to the flyout.
- Reuse existing collapsible groups only if the project already has that pattern.
- On small screens reuse the existing responsive panel/overlay. If physical scrolling is required, retain accessible native scrolling rather than clipping content; no separate mobile interface.
- Keep flyouts inside viewport bounds and preserve a visible close action.
- Respect reduced motion and existing theme/contrast tokens.

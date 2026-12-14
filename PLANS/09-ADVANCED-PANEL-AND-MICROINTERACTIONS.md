# Advanced panel and microinteractions

Advanced is a full control surface, not a decorative drawer. It exposes every meaningful safe setting supported by the selected method/backend. The backend schema is the single source for type, default, min/max, step, unit, options, dependencies, description and warnings.

## Flyout sketch

~~~text
┌────────────────────────────────────────────┐
│ Advanced Settings                      [X] │
│ Convex Decomposition · CoACD 1.0.14        │
├────────────────────────────────────────────┤
│ PRESET                                    │
│ Balanced                         [Custom] │
│ [Reset to Balanced]                       │
├────────────────────────────────────────────┤
│ DECOMPOSITION QUALITY                      │
│ Concavity threshold [slider] [number] [?] │
│ Search effort       [verified controls]   │
│ Sampling resolution [verified control]    │
├────────────────────────────────────────────┤
│ PREPROCESSING                              │
│ Mode [Auto ▾] · Resolution [control]      │
│ Off-mode safety warning                   │
├────────────────────────────────────────────┤
│ HULL COMPLEXITY                            │
│ Merge [toggle] · Max hulls [conditional]  │
│ Decimate [toggle] · Max vertices [cond.]  │
├────────────────────────────────────────────┤
│ ADJUSTMENTS                                │
│ PCA [toggle] · Extrude [toggle]            │
│ Margin [conditional] · Seed [input]       │
├────────────────────────────────────────────┤
│ Effective settings / validation summary   │
│                             [Apply / Done] │
└────────────────────────────────────────────┘
~~~

Sketch categories only. Runtime API controls which rows appear.

## Method sections

- Convex Decomposition: decomposition quality, preprocess, search, hull limits/complexity, adjustments and seed.
- Single Convex Hull: only meaningful source-scope/transform controls. No MCTS/merge/concavity options.
- Primitive Proxy: verified shape, fit mode, margin and tessellation only where implemented and measured.

Do not show CLI-only flags or settings unsupported by the pinned Python API.

## Input behavior

- Slider and numeric text share one canonical value.
- Typed draft remains stable while the user edits.
- Validate finite values, integer requirements, enum values, numeric bounds and field dependencies.
- Show inline errors and summary; backend validates again.
- Manual edit marks preset Custom.
- Selecting a preset replaces every value.
- Reset replaces the complete settings object and clears errors/drafts.
- Changing method loads a separate schema and discards incompatible fields.
- Switching source/method cancels stale timers and requests.
- Debounced controls keep local draft state, flush on blur/submit and clear timers on unmount.
- Delayed callbacks from a prior source must never update the current form.

## Conditional parameters

Examples, subject to pinned CoACD binding:
- maximum hull count only when merge is enabled;
- max hull vertices only when decimation is enabled;
- extrusion margin only when extrusion is enabled;
- real metric threshold only when API supports it and units are known;
- preprocess Off must be guarded by source topology eligibility.

Disabled controls explain why. Hidden/disabled values must not be silently sent as active settings.

## Help and warning copy

Every advanced value explains purpose, units, accepted range, runtime/fidelity trade-off, directionality and dependencies. Examples:
- lower concavity threshold generally creates finer/more hulls and costs more;
- higher preprocessing resolution can preserve detail but costs time/memory;
- max hull limit may violate target concavity;
- extrusion expands collision geometry and can increase overfill/overlap;
- preprocess Off may fail or damage non-manifold input.

No absolute quality promise.

## Keyboard/focus

Use existing Radix/flyout pattern. Support Escape, outside click, focus return, keyboard slider/select input, visible focus, non-hover-only tooltips, reduced motion and both themes. Do not trap the user or silently discard invalid dirty drafts.

## M6 exit

All displayed values round-trip to effective backend settings. Custom/Reset, conditional controls, validation, source/method switching and flyout interactions work without stale state.

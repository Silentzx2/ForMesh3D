# UI/UX — main Collision Generator panel

## Placement

Add Collision Generator to the existing Workspace tool navigation and mount it through the existing Workspace shell. Reuse the current asset, execution, API, query and notification contexts. Study LOD as a panel pattern, but do not reuse its service.

Keep desktop layout intact. Add responsive overrides only; no separate mobile UI. Reuse existing UI controls, tokens and icon set.

## Panel wireframe

~~~text
┌───────────────────────────────────────────┐
│ COLLISION GENERATOR                  [?]  │
│ Create simplified collision geometry      │
├───────────────────────────────────────────┤
│ SOURCE                                    │
│ [thumbnail] Asset name                    │
│            Format · triangles              │
│            Workspace/source identity       │
│            [Change source]                 │
├───────────────────────────────────────────┤
│ METHOD                                    │
│ [ Convex Decomposition              ▾ ]   │
│ Multiple convex parts for concave meshes  │
│                                           │
│ QUALITY (only when meaningful)            │
│ [ Fast ] [ Balanced ] [ Precise ]         │
│                                           │
│ [ Advanced Settings ]                     │
│                                           │
│ [ Generate Collision ]                    │
├───────────────────────────────────────────┤
│ OPERATION                                  │
│ Real queued / processing / QA stage        │
│ Progress · [Cancel]                       │
├───────────────────────────────────────────┤
│ RESULT                                     │
│ QA: Pass / Warning / Failed               │
│ Parts · complexity · fit metrics          │
│ [Show Collision] [Regenerate]             │
└───────────────────────────────────────────┘
~~~

This is structure, not a pixel-perfect mock. Follow current Workspace typography, spacing, color, surfaces and button variants.

## Source section

Show asset-specific thumbnail, name, format and measured geometry summary if capability returns it. Provide clear unsupported reason. Never fall back to another workspace asset thumbnail. Require persisted identity; use existing upload/persist flow for local assets.

## Controls

Method:
- Convex Decomposition
- Single Convex Hull
- Primitive Proxy

Quality:
- Fast / Balanced / Precise only when backend has meaningful benchmark-backed profiles.
- For fixed Single Convex Hull, hide the selector or show fixed/default clearly; do not imply a fake change.

Action:
- No valid artifact → Generate Collision.
- Existing valid artifact → Regenerate Collision.
- Active operation → disable duplicate submit, show status/cancel.
- Keep previous valid collision visible during regeneration.
- Failed regeneration clearly states previous output was retained.

## Results

Only measured values: QA status/reasons, hull/primitive count, total vertices/faces/triangles, file size, coverage/deviation/overfill metric with units, measured elapsed time, backend/version/effective settings details. Never present predicted metrics as measured.

## UI states

Implement real states for source loading, empty, upload, unsupported, invalid, capability-fetch failure, backend unavailable, ready, queued, processing, validating, publishing, completed, warning, failed, cancellation requested, cancelled and no artifact.

Use existing JobProgressBar/status utilities where appropriate. Stage/progress text comes from real backend progress. Do not fabricate percentage.

## Behavior

- Settings are source/method scoped if the Workspace state pattern supports it.
- Source switch loads its own capability/settings and invalidates stale responses.
- Advanced uses the existing flyout pattern.
- Keep primary action visible and clear of bottom dock.
- No horizontal overflow or clipped controls in constrained viewport.
- Existing workspace shell and unrelated panels remain unchanged.

## Accessibility

All controls keyboard reachable; hover help has equivalent focus behavior; icon buttons have labels; disabled reasons are understandable; flyout returns focus to trigger; Escape/outside click behave consistently; visible focus/contrast in both themes; reduced motion honored.

## M6 exit

All real source/operation/artifact states render correctly, no fake control exists, and the panel works on desktop and constrained viewports without changing the Workspace shell.

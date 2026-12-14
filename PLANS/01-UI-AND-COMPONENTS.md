# 01 — Dedicated LOD panel and component plan

## 1. Placement and ownership

Create one new dedicated LOD specialist panel inside the current Workspace. Use the existing tool-panel navigation, panel shell, state providers, spacing, themes and responsive behavior.

The panel belongs with the existing specialist panels under the Workspace architecture (the current design reference places specialist panels under `features/workspace/Panels/`). M0 must inspect the actual panel registry, routes, lazy loading and neighboring panel components before selecting the exact file names and route key.

Do not create:

- A new application shell or second workspace page system.
- A separate HTML page.
- A parallel component library, icon set, theme or form system.
- A second mesh viewer or a second export modal.
- A new global panel state store when an existing Workspace slice already owns the state.

## 2. Proposed UI hierarchy

```mermaid
flowchart TD
    W[Existing Workspace shell] --> NAV[Existing tool navigation]
    NAV --> LOD[New dedicated LOD panel]
    LOD --> SOURCE[Selected mesh summary]
    LOD --> MAIN[Main controls]
    MAIN --> PRESET[Existing preset dropdown]
    MAIN --> COUNT[Existing level-count dropdown]
    MAIN --> PRESERVE[Required preservation summary]
    MAIN --> ADV[Advanced settings trigger]
    ADV --> FLY[Existing flyout or popover]
    FLY --> TARGETS[Per-level reduction targets]
    FLY --> QUALITY[Verified quality/error controls]
    FLY --> BOUNDS[Supported boundary/attribute controls]
    MAIN --> ACTION[Generate LODs]
    ACTION --> OP[Existing operation progress/state]
    OP --> RESULTS[LOD result list and QA summary]
    RESULTS --> VIEW[Existing viewport selection]
    RESULTS --> EXPORT[Existing bottom-dock Export action]
```

## 3. Main panel — essential controls only

| Element | Component type to reuse | Required behavior |
|---|---|---|
| Panel heading | Existing panel header/title | Label the tool as LOD Generation and show supported asset scope |
| Source mesh row | Existing selected-asset/summary component | Show selected asset name, format and eligibility; source identity remains backend-owned |
| Capability state | Existing badge/alert | Explain loading, supported, unsupported or invalid source state |
| LOD preset | Existing project dropdown/select | Show only presets actually accepted by the backend; preserve the existing backend default unless M0 proves it should change |
| Total LOD levels | Existing dropdown/select | Offer only supported total level counts, bounded to LOD0–LOD3; labels explain that LOD0 is included |
| Preservation summary | Existing badges/labels or compact status row | Display required UV/material/normal/transform preservation as enforced guarantees, not user-disableable switches |
| Primary action | Existing button | Submit exactly one LOD operation for the selected source and current validated settings |
| Advanced settings | Existing flyout/popover/drawer trigger | Open detailed tuning without crowding the main panel |
| Operation/result summary | Existing progress, badge, list or result-card components | Show backend-owned status, generated levels, measured metrics and QA state |

### Main panel behavior

- The primary action remains disabled until a real eligible source asset and valid settings are available.
- The action is disabled and guarded while submission or an active operation is in progress.
- The button label changes only according to the actual state (for example, Generate LODs, Queued, Processing, or Retry after a terminal failure).
- Do not show a green/success status because the HTTP request was accepted. Success is shown only after the backend reports completed processing, persistence and required QA.
- Do not hide the source asset context when the user opens Advanced settings.
- A change of selected source resets source-bound draft state and invalidates stale preview/result selection. It must not silently re-submit or mutate an earlier operation.

## 4. Advanced flyout

Use the existing flyout/popover/drawer primitive already used by the Workspace. M0 must identify the exact project component and its established close, focus and responsive behavior.

The flyout may contain only options that the selected processor actually supports:

| Setting | Suitable existing input | Rules |
|---|---|---|
| LOD1 target reduction | Number input or slider | Show only when the selected total level count includes LOD1 |
| LOD2 target reduction | Number input or slider | Show only when the selected total level count includes LOD2 |
| LOD3 target reduction | Number input or slider | Show only when the selected total level count includes LOD3 |
| Geometric error/quality limit | Number input or slider | Show only if the selected algorithm exposes a meaningful, measured value |
| Boundary/material-region handling | Existing toggle or fixed-on status | Required preservation cannot be disabled; expose a choice only if a verified algorithm supports safe alternatives |
| Algorithm-specific tuning | Existing select/input/slider | Only parameters backed by a verified backend schema and implementation |
| Reset advanced settings | Existing secondary button | Restore the selected preset's known defaults; do not erase the source or prior operation |

Do not add a format dropdown merely for appearance. Output format should follow the verified source/processor round-trip contract unless multiple genuinely supported output formats exist.

Do not invent numeric defaults in the UI. The algorithm benchmark determines target values, bounds, steps and units. The backend schema is authoritative.

## 5. Results area

For each available level, show:

- Level name (LOD0, LOD1, LOD2 or LOD3).
- Source/derived designation.
- Actual measured triangle count and vertex count.
- File size when available from the persisted artifact record.
- Material count and texture-reference validity.
- Geometry error or a clearly named documented proxy, if measured.
- QA state (pass, warning, fail, unavailable).
- A preview/select action that uses the existing viewer and active-asset lifecycle.

Do not add download icons or per-row download buttons. Existing export ownership is explicit: mesh export remains in the Mesh Viewer bottom dock. Result rows may select/load the retained asset in the viewer, but downloads must follow the current export flow.

Never render hardcoded sample metrics, fake preview URLs, or a success card before persisted artifacts have been returned.

## 6. Dynamic panel states

| State | Panel display |
|---|---|
| No mesh selected | Empty guidance explaining that a workspace mesh must be selected |
| Loading selected asset | Existing content-shaped skeleton/loading pattern |
| Unsupported class/format | Clear unavailable state and reason; Generate disabled |
| Invalid/corrupt source | Validation error with actionable reason; Generate disabled |
| Ready | Settings enabled and Generate available |
| Submitting/queued | Button locked; show queue/operation state from backend |
| Processing | Stage/progress information from actual worker status; show Cancel only if supported |
| Validating/publishing | Show final validation/persistence stage; do not report completed early |
| Completed | Show only real persisted LOD artifacts and their measured QA data |
| Completed with warning | Show warning details and distinguish it from a clean pass |
| Failed | Show safe user-facing error and available retry action; do not show failed levels as ready |
| Cancel requested/cancelled | Show server-confirmed cancellation state and cleanup result |
| Reload/reopen | Rehydrate the last operation and results from backend state, not browser-only state |

## 7. Hover, help and focus behavior

- Use the existing tooltip/help primitive and icon set; do not build a custom tooltip system.
- Use a small info affordance beside non-obvious controls. On pointer hover, show concise explanation using the existing tooltip delay/placement defaults.
- The same help must appear on keyboard focus. No hover-only information or actions.
- Suggested tooltip meaning:
  - **Preset:** explains that a profile selects a verified group of reduction settings.
  - **LOD levels:** explains that the count includes LOD0, which references the original source.
  - **Reduction target:** explains the target relative to the source or previous level, whichever the algorithm contract defines.
  - **Geometric error:** states the metric and unit only when the processor really measures it.
  - **Preservation:** names the attributes guaranteed for the selected format.
  - **Generate:** explains that processing runs as a persisted Workspace operation.
- Tooltips must not contain a second copy of long documentation. Link or direct the user to concise help text only if the existing pattern supports it.
- Hovering a result row may highlight/focus the row using existing interaction styling. It must not trigger a file load or change the active mesh.
- Click/keyboard activation is required for all actions. Focus outlines, accessible names and reduced-motion behavior follow `Docs/DESIGN.md`.

## 8. Layout, scrolling and responsive behavior

- Keep the main controls short enough to fit the existing panel height in the normal desktop layout.
- Put advanced fields in the flyout rather than making the main panel taller.
- Avoid visible scrollbars in the normal desktop panel and flyout. Prefer compact spacing, conditional fields and existing responsive sizing.
- Do not solve the scrollbar requirement by clipping content, hiding required controls, or disabling keyboard access.
- If a narrow viewport cannot fit advanced settings, use the existing accessible scroll container and its current scrollbar behavior. No new CSS scrollbar hack or custom scrolling library.
- Bound the flyout to the viewport, preserve its close action, avoid covering the bottom dock and keep the trigger/action reachable.
- Reuse the same existing panel on desktop and mobile. Do not build a separate mobile UI. Verify small-screen overlays plus unchanged desktop layout.

## 9. Component audit before implementation

M0 must inventory the real components and their callers for:

- Panel shell/header, tool navigation and route registration.
- Dropdown/select, number input, slider, toggle, button and form validation.
- Flyout/popover/drawer, tooltip, badge/alert, skeleton and progress.
- Existing operation/job progress and cancellation controls.
- Existing asset result list/card and viewport selection behavior.
- Existing theme tokens, spacing, focus and responsive helpers.

Record actual component names, prop contracts, state owners and reusable examples in the M0 audit. This plan intentionally uses component roles rather than inventing component names that may not exist.

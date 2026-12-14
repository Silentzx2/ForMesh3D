# Phases and exit gates

Only one milestone may be active at a time. After each milestone, report evidence, changed paths, risks, and exit-gate status; wait for explicit owner approval before starting the next.

## M0 — Read-only repository audit

Allowed: reads, searches, dependency inspection, caller tracing, architecture diagrams, and an audit report.

Forbidden: code/doc edits, dependency changes, API/UI writes, database changes, test files, and runtime behavior changes.

Audit:
- Confirm branch, exact HEAD, and feature/lod-generation base.
- Read AGENTS.md, Docs/MISTAKES.md, current architecture/design/product docs, and every file referenced by candidate callers.
- Trace existing LOD request fields, artifact selectors, route registration, request builders, API clients, job/operation types, scheduler dispatch, worker entry, persistence, workspace reload, and export resolution.
- Trace canonical selected-asset identity from viewport and WorkspaceContext/store through the API. Distinguish Workspace ID, Asset ID, File ID, Job ID, and Operation ID.
- Search for existing LOD code, decimation helpers, metadata models, validation code, artifact utilities, progress/cancellation patterns, and existing static checks.
- Inspect dependency declarations and actual installed versions/runtime APIs. Manifest presence alone does not prove runtime availability.
- Inventory panel registration/navigation, similar panels, shared dropdown/listbox, numeric input, slider, toggle, button, tooltip, flyout/popover, progress, badge, skeleton, and layout components.
- Verify responsive behavior, theme tokens, keyboard focus, hover, tooltip, and scrolling conventions.
- Identify docs references that become stale when Docs/TASKS.md is removed.
- Deliver a file/caller map, reuse map, dependency decision matrix, unresolved risks, and minimal proposed M1 scope.

**Exit gate:** present the read-only audit and obtain owner approval for M1. No implementation before approval.

## M1 — Single-asset algorithm prototype

Select one supported static format and representative asset from M0. Compare only existing installed candidates. Produce one lower LOD as a local/worker prototype without workspace publication. Measure triangle/vertex counts, size, geometry deviation, attribute preservation, runtime, and memory where measurable. No new dependency or package change.

**Exit gate:** approved fixture shows a non-empty lower-complexity result with acceptable preservation and quality. Otherwise report unsupported or ask before adding a dependency.

## M2 — Multi-level generation and profiles

Generate requested LOD1–LOD3. Use backend-owned profile targets; measure actual output. Enforce strictly decreasing triangle counts, reject empty/no-op levels, record metadata/config identity, keep source immutable.

**Exit gate:** every requested level meets structural and complexity checks for approved fixtures.

## M3 — Attribute and visual quality validation

Verify UVs, normals, tangents, vertex colors, materials, texture refs, submeshes, transforms, and hierarchy. Validate silhouette/deviation. Reject data loss. Do not add repository test/spec files; use permitted manual/static verification.

**Exit gate:** preservation and quality evidence exists for each supported format/class; unsupported combinations are explicit.

## M4 — Existing operation, scheduler, and persistence

Connect through the existing API and scheduler/operation lifecycle. Reuse canonical workspace persistence. Stage per operation, validate before publication, publish atomically, update SQLite, then project the manifest. Support cancellation, failure cleanup, idempotent retry, and workspace reload.

**Exit gate:** success, failure, cancellation, retry, and reload preserve truthful state and artifacts. No general Production Pipeline integration.

## M5 — Dedicated LOD main panel

Add one panel through existing panel registration/navigation. Reuse Workspace shell, selected-asset context, shared controls, theme tokens, and operation status patterns. Implement essential controls only. Keep export ownership unchanged.

**Exit gate:** panel opens in correct context, handles supported/unsupported assets, submits the approved contract, and shows truthful operation state.

## M6 — Advanced flyout and complete dynamic UI

Add only verified advanced controls. Implement explicit UI states, error/unsupported/loading/completion behavior, tooltips, hover/focus, keyboard, responsive layout, and no visible scrollbar in the main panel. Show actual per-level metadata. Use existing viewer selection and export paths.

**Exit gate:** interactions work without duplicate state, inaccessible controls, clipping, duplicate export actions, or fake status.

## M7 — Full review and server-backed E2E

After M1–M6 are complete and approved:
- Review all changed files and callers end-to-end.
- Run permitted static checks and CI-equivalent checks; do not add test/spec files or test-only CI.
- Start the app through the documented startup script on a host with required environment and dependencies.
- Exercise the real Workspace UI and API, not only a service function.
- Verify generation, progress, cancellation, errors, retry, persistence, reload, LOD selection/preview, and export through the existing export entry point.
- Verify source immutability and rejection of unsupported classes.
- Stop services through the documented stop script.
- Run the full 10-check review from AGENTS.md and report evidence.

**Exit gate:** review gaps are fixed and reverified; E2E evidence exists or each blocked check is stated as not run. No production-ready claim without real output and QA.

## Scope-change rule

Collision, PBR baking, retopology, UV, rigging, new database architecture, general pipeline orchestration, or a new dependency is outside this plan. Record the dependency and request explicit approval separately.

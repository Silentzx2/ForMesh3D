# 06 — Ordered implementation phases and acceptance

## Phase M0 — Read-only repository audit

**No source or documentation edits during M0.**

Inspect the exact target branch and record:

- Branch name, HEAD SHA and clean/dirty baseline; if only remote GitHub access is available, record that local `git status` was not available and use the exact remote SHA as the baseline.
- Full `AGENTS.md`, `Docs/MISTAKES.md`, and all LOD plan files read.
- Existing LOD fields, API schemas, routers, registration, callers and download selector behavior.
- Selected Workspace asset identity and the actual Mesh Viewer selection lifecycle.
- Existing specialist panel registration, component primitives, flyouts, tooltips, responsive patterns and CSS utilities.
- Existing operation/job lifecycle, scheduler dispatch, cancellation, progress, resource planning and status API.
- Workspace persistence helpers, SQLite schema, manifest projection, artifact path resolution and export ownership.
- Declared and actually installed candidate library versions and runtime APIs.
- Existing format coverage and available representative fixtures.
- Existing static validation and startup/stop commands.

Deliverable: an evidence-based M0 audit note under `PLANS/` with file paths, line references, actual component names, API contracts, callers, blockers and a minimal implementation file map.

Exit gate: no guessed route, component, library API, status field or storage path remains in the proposed implementation map.

## Phase M1 — Single-level algorithm proof

Implement only a backend prototype against external/non-committed representative static fixtures.

- Compare installed candidate libraries and verify exact API/filter availability.
- Generate one lower-detail level from an immutable source.
- Validate measured triangle reduction, non-empty output and source hash.
- Check UV/material/normal/tangent/color/submesh/transform behavior for the chosen fixture.
- Measure elapsed time and peak resource data where available.
- Record unsupported formats and visible quality defects.

Exit gate: one supported static fixture has a reproducible lower level and the preservation contract is understood. No production endpoint or UI is exposed yet.

## Phase M2 — Deterministic multi-level chain

- Generate requested LOD0–LOD1, LOD0–LOD2 or LOD0–LOD3 chains.
- Bound level count and validate target ordering.
- Require strictly decreasing actual triangle counts.
- Ensure a failed requested level fails the operation; do not emit placeholders or substitute another level.
- Record actual metrics and processor settings for every level.

Exit gate: supported fixture chains are repeatable and every requested level passes basic file/geometry validation.

## Phase M3 — Attribute and format preservation

- Complete the format-by-format round-trip matrix.
- Verify material slots, textures, UVs, normals/tangents, vertex colors, submeshes, object hierarchy, transforms, scale and origin.
- Verify representative visual/silhouette quality and deviation metrics.
- Reject formats/asset structures that fail preservation.
- Keep character/skinned meshes explicitly unsupported.

Exit gate: only formats/classes with passing evidence are eligible for production service integration.

## Phase M4 — Geometry QA and failure semantics

- Implement or reuse the smallest appropriate backend validation helpers.
- Add blocking integrity checks and non-blocking quality warnings.
- Record actual measurements, metric names/units and source/operation lineage.
- Verify source immutability.
- Verify failure/cancel cleanup and no partial artifact publication.
- Keep LOD QA separate from full game-ready QA.

Exit gate: bad, empty, corrupt or quality-failing outputs cannot be presented as successful LOD artifacts.

## Phase M5 — Existing API, scheduler and persistence integration

- Trace and reuse the existing operation route/lifecycle where it supports selected source assets.
- Add a minimal LOD-specific route/service adapter only if required by M0.
- Reuse the existing scheduler and resource planner.
- Persist operation-owned artifacts through existing workspace storage and SQLite records.
- Publish only after validation; update manifest projection after authoritative records.
- Support cancellation, retry as a new operation, reload/recovery and verified artifact selectors.
- Do not refactor the global Production Pipeline or add another queue/database/storage system.

Exit gate: a manually submitted LOD operation produces real, persisted, source-linked artifacts and honest state after workspace reload.

## Phase M6 — Dedicated LOD Workspace panel

- Implement the new dedicated LOD panel in the existing specialist-panel architecture.
- Use existing shared components for all controls, flyout, tooltip, badges, alerts, progress and result rows.
- Keep main controls compact; put advanced tuning in the existing flyout pattern.
- Wire settings to the real API/service contract.
- Show dynamic selection, unsupported, validation, queued, processing, cancellation, completed, warning and failure states.
- Show actual persisted LOD measurements and QA state.
- Select a result in the existing viewer lifecycle.
- Keep downloads in the existing Mesh Viewer bottom-dock Export flow.
- Preserve desktop layout and verify small-screen behavior, keyboard access and focus.

Exit gate: no decorative/inert control, hardcoded metric, fake progress, duplicate download action or separate design system remains.

## Phase M7 — Full integration, final review and server-started E2E

Run the final checklist in [07 — Testing and final review](07-TESTING-AND-FINAL-REVIEW.md).

- Re-run relevant frontend/backend static checks.
- Start the project using its existing startup path on the intended host.
- Exercise the complete Workspace selection → LOD panel → operation → scheduler → worker → QA → persistence → reload → viewport → export flow.
- Exercise unsupported input, invalid settings, cancellation, failure, retry and resource/disk failure where safely reproducible.
- Confirm the original source is unchanged.
- Review every changed file and verify no unrelated changes.
- Stop the server cleanly after verification.
- Record exact commands, environment, fixture, output metrics, blockers and outcomes.

Exit gate: all required checks pass or are explicitly marked blocked with evidence and a recovery requirement. Do not claim complete when a required runtime/GPU/quality path was not exercised.

## Phase control

- Phases are sequential; do not start M(n+1) while M(n) has an unresolved blocking issue.
- The user may authorize one milestone or the entire ordered LOD implementation. Never infer permission to add unrelated features.
- A dependency change, global pipeline change, schema migration outside the existing operation contract, or scope expansion requires an explicit owner decision.
- Each phase report lists files changed, evidence, checks run, limitations and next blocking milestone.

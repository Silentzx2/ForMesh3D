# LOD Generation — Execution Plan

**Status:** Plan locked; documentation only. No LOD implementation is included in this branch commit.
**Base:** dev at da3c87da64ebb630f0322c7dd4d16d298724f533
**Working branch:** feature/lod-generation
**Next authorized work:** M0 read-only repository audit only.

## Read order

1. 00-SCOPE-AND-LOCKED-DECISIONS.md — product scope and binding decisions.
2. 01-PHASES-AND-EXIT-GATES.md — milestone sequence and approval gates.
3. 02-LOD-SERVICE-CONTRACT.md — backend service and API boundaries.
4. 03-ALGORITHM-AND-ASSET-PRESERVATION.md — library evaluation and geometry requirements.
5. 04-OPERATIONS-ARTIFACTS-AND-PERSISTENCE.md — scheduler, state, storage, and failure behavior.
6. 05-UI-MAIN-PANEL.md — dedicated panel and essential controls.
7. 06-UI-ADVANCED-FLYOUT.md — advanced settings and component behavior.
8. 07-UI-STATES-INPUTS-AND-MICROINTERACTIONS.md — dynamic states, hover, focus, validation, and layout.
9. 08-RESOURCE-SECURITY-AND-FAILURES.md — resource limits, cancellation, safety, and recovery.
10. 09-FLOWCHARTS.md — end-to-end and UI state diagrams.
11. 10-FINAL-REVIEW-AND-E2E.md — final review and server-backed verification.
12. 11-AGENT-RUNBOOK-AND-SKILL-SELECTION.md — instructions for future implementers.

## Absolute execution rules

- Work on the LOD feature only. Do not implement collision generation, PBR baking, general QA, retopology, UV unwrapping, rigging, mesh editing, asset assembly, batch processing, VFX, engine packaging, or unrelated cleanup under this plan.
- Do not implement multiple milestones together. Complete one milestone, report evidence and limitations, and wait for explicit owner approval before starting the next.
- M0 is read-only. Do not modify source, configuration, dependencies, APIs, UI, tests, or database schema during M0.
- Do not start implementation until M0 has verified the current branch, callers, service/operation patterns, UI component inventory, installed library versions, and persistence path.
- Reuse current API routes where their contract genuinely fits, the scheduler, operation/job lifecycle, workspace context, database authority, artifact helpers, panel registry, shared controls, theme tokens, tooltips, and export entry point.
- Do not create a second scheduler, queue, database, workspace store, artifact system, export entry point, or design system.
- Search for an existing helper/component before proposing a new one. Create a new component only when existing project primitives cannot meet the requirement.
- Do not add, remove, upgrade, or install dependencies. If existing code and installed libraries are proven insufficient, document the gap and obtain explicit approval before any dependency change.
- Do not create repository test/spec files, test directories, or test-only CI jobs. Use existing static CI checks and documented manual validation.
- Do not write raw HTML controls or introduce a parallel component library. All UI controls must use verified project components.
- No duplicate per-LOD download buttons. Mesh export remains owned by the existing Mesh Viewer bottom-dock Export action.
- Keep original source assets immutable. Never report an artifact as ready merely because a request was accepted or a file URL was constructed.
- Do not expose character/skinned-mesh LOD as supported until a separate attribute-preserving character pipeline is designed and verified.
- Do not integrate LOD into the overall Production Pipeline orchestration in this feature branch. That broader integration is postponed until the individual services are complete.
- Keep the existing desktop workspace shell intact; do not create a separate mobile UI.

## Repository baseline

This plan was authored using remote GitHub reads. A local checkout and local working-tree status were unavailable during planning. Future work must establish a local baseline when possible; with remote APIs only, record that limitation and verify exact branch HEAD, parent commit, and blob SHA before every write.

Keep this branch based on the stated dev commit unless the owner approves a base change. Do not force-push, reset, rebase, merge, or cherry-pick under this plan.

## Plan completion

This commit completes only the planning task: plan files and repository navigation references are committed to feature/lod-generation, and Docs/TASKS.md is removed on this branch. It does not implement LOD or make the feature available in the app.

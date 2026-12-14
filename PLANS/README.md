# LOD Generation — Implementation and verification status

**Implementation branch:** `feature/lod-generation`
**Target branch:** `dev`
**Status:** Implementation is present on this branch. Merge does not certify runtime or visual quality; the final server-backed verification gate remains outstanding.

## Read order

1. 00-SCOPE-AND-LOCKED-DECISIONS.md — product scope and binding decisions.
2. 01-PHASES-AND-EXIT-GATES.md — milestones and remaining verification gates.
3. 02-LOD-SERVICE-CONTRACT.md — service and API behavior.
4. 03-ALGORITHM-AND-ASSET-PRESERVATION.md — algorithm and geometry requirements.
5. 04-OPERATIONS-ARTIFACTS-AND-PERSISTENCE.md — scheduler, state, storage, and failure behavior.
6. 05-UI-MAIN-PANEL.md — dedicated panel and essential controls.
7. 06-UI-ADVANCED-FLYOUT.md — advanced settings.
8. 07-UI-STATES-INPUTS-AND-MICROINTERACTIONS.md — dynamic states and interaction behavior.
9. 08-RESOURCE-SECURITY-AND-FAILURES.md — resource limits, security, and recovery.
10. 09-FLOWCHARTS.md — end-to-end and UI state diagrams.
11. 10-FINAL-REVIEW-AND-E2E.md — final review and server-backed verification.
12. 11-AGENT-RUNBOOK-AND-SKILL-SELECTION.md — implementation and review runbook.

## Implemented scope visible in this branch

- Backend service: `backend/services/lod_service.py` and `backend/services/lod_engine.mjs`.
- Adapter and model registration: `backend/adapters/lod/`, `backend/config/models.yaml`, and `backend/config/models/meshoptimizer_lod.yaml`.
- API: `backend/api/routers/mesh_lod.py`, mounted by both API entrypoints.
- Scheduler integration: `backend/core/scheduler/multiprocess_scheduler.py`.
- Workspace UI: `features/workspace/Panels/LODPanel.tsx` and `LODAdvancedFlyout.tsx`, with navigation, workspace state, API client, and export integration.
- Maintained API, architecture, design, changelog, and project reference documentation is updated alongside the implementation.

The current contract is static-mesh LOD generation. The API resolves a persisted workspace source asset and accepts a backend-owned profile, one to three lower levels (LOD0 is the source), and supported quality/preservation options. Generated levels are separate derived artifacts; source immutability, actual output metrics, and quality checks are part of the service contract. Skinned/animated character LOD is not included in this static pipeline.

## Verification status and remaining work

The branch contents and documentation have been inspected remotely. This is not equivalent to executing the application.

Before describing the feature as production-ready, complete the checks in `10-FINAL-REVIEW-AND-E2E.md`: review all changed files and callers, run the current CI-equivalent static checks, start the application on a correctly provisioned host, and exercise real generation, progress, cancellation, failure, retry, persistence, reload, viewer selection, and export. Record each scenario as PASS, FAIL, BLOCKED, or NOT RUN. Do not infer success from route registration, model registration, UI visibility, request acceptance, or a successful static check.

## Execution rules

- Keep work limited to static-mesh LOD. Do not add collision generation, PBR baking, general QA, retopology, UV unwrapping, rigging, mesh editing, asset assembly, batch processing, VFX, engine packaging, or unrelated cleanup.
- Reuse the existing API, scheduler, operation/job lifecycle, workspace context, SQLite authority, artifact helpers, panel registry, shared controls, theme tokens, and export entry point.
- Do not create a second scheduler, queue, database, workspace store, artifact system, export entry point, or design system.
- Do not add, remove, upgrade, or install dependencies without evidence that the existing stack is insufficient and explicit owner approval.
- Do not add repository test/spec files, test directories, or test-only CI jobs. Use existing static CI checks and documented manual validation.
- Do not write raw HTML controls or introduce a parallel component library.
- Mesh export remains owned by the existing Mesh Viewer bottom-dock Export action; do not add duplicate per-LOD download buttons.
- Keep the original source immutable. Never report an artifact as ready merely because a request was accepted or a URL was constructed.
- Do not expose character/skinned-mesh LOD as supported until a separate attribute-preserving character pipeline is designed and verified.
- Do not integrate LOD into overall Production Pipeline orchestration as part of this feature unless separately approved.
- Keep the existing desktop workspace shell intact; reuse its responsive behavior.

## Repository and merge note

The implementation branch diverged from `dev` because `dev` received the earlier plan-only documentation merge. Integrate the current `dev` baseline through the pull request and resolve conflicts without dropping either the plan history or the implementation. Do not force-push or rewrite shared history.

## Completion criteria

Implementation files and feature documentation are present. The feature is not considered fully verified until the final review and E2E evidence above is recorded.
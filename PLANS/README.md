# ForMesh3D LOD Generation Plan

> Status: **LOCKED — PLANNING ONLY**
> Target branch: `feature/lod-generation-plan`
> Base branch: `dev`
> Base commit: `da3c87da64ebb630f0322c7dd4d16d298724f533`
> Scope: one independent LOD generation service and its dedicated Workspace panel.
> This plan does not claim that LOD generation or its UI is implemented.

## Mandatory reading order for every AI agent

Before changing any source code, UI, configuration, dependencies, or runtime behavior:

1. Read the complete root `AGENTS.md`, top to bottom.
2. Read the complete `Docs/MISTAKES.md`. Preserve all historical entries and user bans.
3. Read this complete `PLANS/README.md` and every linked file in `PLANS/` in full. Do not read only the index or headings.
4. Read the current `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, and `Docs/PRD.md`.
5. Perform M0 from `06-PHASES-AND-ACCEPTANCE.md` against the exact checked-out branch and current source. Trace actual callers and runtime behavior before proposing implementation files.
6. Discover available skills, agents, MCPs, and tools. Read and use only those directly relevant to the requested LOD phase. Never claim an unavailable agent, skill, test, or tool was used.

If any source code or this plan disagrees with the current implementation, current code and live API schema are authoritative. Record the evidence and update the plan only when the correction remains inside the LOD scope. Do not silently expand the feature.

## Plan index

| File | Must-read content |
|---|---|
| [00 — Scope and locked decisions](00-SCOPE-AND-DECISIONS.md) | Exact feature boundary, supported asset class, invariants, non-goals |
| [01 — UI and components](01-UI-AND-COMPONENTS.md) | Dedicated panel, main controls, advanced flyout, component reuse, layout |
| [02 — Interaction and state machines](02-INTERACTION-AND-STATE-MACHINES.md) | Function responsibilities, input behavior, hover/help, dynamic states, race handling |
| [03 — Service architecture and flow](03-SERVICE-ARCHITECTURE-AND-FLOW.md) | Request-to-worker flow, Mermaid diagrams, service boundaries and operation lifecycle |
| [04 — Algorithm, attributes and QA](04-ALGORITHM-ATTRIBUTES-AND-QA.md) | Candidate libraries, format support, preservation and geometry-quality gates |
| [05 — API, artifacts and resources](05-API-ARTIFACTS-AND-RESOURCES.md) | Request/result contract, persistence, scheduler ownership, resource and failure safety |
| [06 — Phases and acceptance](06-PHASES-AND-ACCEPTANCE.md) | Ordered implementation milestones, exit criteria and phase gates |
| [07 — Testing and final review](07-TESTING-AND-FINAL-REVIEW.md) | Static verification, server-started E2E, regression, security and final audit |
| [08 — Agent execution contract](08-AGENT-EXECUTION-CONTRACT.md) | Strict task scope, skills, branch safety, no unrelated work |

## One-feature-only scope

Implement only:

- A real LOD generation service for supported static meshes.
- One dedicated LOD specialist panel inside the existing Workspace.
- The minimum API, scheduler/operation integration, QA, persistence and artifact access required by that service.
- Documentation and verification directly required by the LOD feature.

Do **not** implement collision generation, PBR baking, general-purpose mesh editing, rigging, character LOD, Unity/Unreal packaging, workflow graph nodes, batch processing, VFX, a replacement production pipeline, or unrelated cleanup in this task.

The wider Production Pipeline orchestration remains postponed until the individual specialist services are complete. LOD must still use the current scheduler, operation lifecycle and workspace persistence. It must report truthful LOD-operation and QA states; it must not claim that the whole asset is game-ready.

## Locked product and engineering decisions

- LOD is a separate operation on an already selected/persisted mesh. Do not rerun image-to-3D generation to create LODs.
- Add a **new dedicated LOD panel** inside the existing Workspace panel/navigation architecture. Do not create a second workspace shell or a standalone HTML application.
- Keep the main panel compact. Put infrequent tuning controls in an existing project flyout/popover/drawer pattern.
- Use existing project components and tokens for every dropdown, input, slider, toggle, button, tooltip, badge, progress display, panel and flyout. No parallel UI library or raw HTML UI.
- Reuse existing Workspace selection/state, API client, route conventions, scheduler, job/operation lifecycle, SQLite authority, artifact storage and export entry point.
- Original source mesh is immutable. LOD0 is the source level/reference; lower levels are derived artifacts.
- Initial support is static props and static environment meshes only. Skinned/deforming characters are explicitly unsupported until a separate preservation path is verified.
- Do not exceed the existing LOD0–LOD3 artifact contract without a new owner-approved scope decision. The UI count represents total levels including LOD0, subject to M0 confirmation of the existing `lod_count` semantics.
- Every requested lower level must be real, non-empty, validated and have strictly fewer measured triangles than the immediately higher-detail level.
- UV/material/normal/transform/scene preservation is a correctness requirement, not a cosmetic preference.
- SQLite remains authoritative. Filesystem manifests remain projections.
- No new dependency, package upgrade, lockfile edit or runtime install without explaining why current code and installed packages are insufficient and receiving explicit owner approval.
- Do not add repository test/spec files, test directories or test-only CI jobs. Use existing static checks and documented manual/fixture validation.
- No duplicate download actions inside the specialist panel. Mesh export remains owned by the Mesh Viewer bottom-dock Export action.

## Execution rules

- Work in the branch named above. Never write to `dev` or the existing `feature/lod-generation` branch for this plan.
- Work in milestone order. Do not skip a phase or claim a later phase is complete based on an earlier prototype.
- A task request that names one phase authorizes only that phase. A request to implement the complete LOD feature authorizes the ordered LOD milestones, not unrelated features.
- If a required behavior cannot be preserved or verified, fail closed and mark that format/asset class unavailable. Do not silently degrade quality.
- If a scope change is necessary, stop and explain the evidence and smallest alternative before implementing it.
- At the end, run the full review and server-started E2E described in [07 — Testing and final review](07-TESTING-AND-FINAL-REVIEW.md). Do not claim runtime validation if the required server, libraries, asset fixtures or hardware were unavailable.

## Current repository facts to re-verify in M0

The previous read-only audit of `dev` observed:

- The generation request builder already carries `generate_lod`, `lod_preset` and `lod_count`.
- The generation router resolves LOD settings from request/preset data.
- File download selectors recognize `lod0` through `lod3`.
- The request fields and selectors do not prove that real LOD files are generated.
- PyMeshLab is declared in `backend/requirements.txt`; Trimesh is already used; fast-simplification is used by the mesh safety guard; glTF Transform and meshoptimizer packages are declared in the frontend package.
- The current mesh safety guard is not a production LOD service.
- Existing Workspace panels, shared primitives, selection state, scheduler and SQLite-backed operation/artifact lifecycle must be reused.
- The existing export action belongs to the Mesh Viewer bottom dock.

These are audit leads, not permission to assume the current implementation still matches them. Verify exact files, versions, callers, route registration, startup path and behavior on the branch before coding.

## Definition of done

The LOD feature is complete only when:

1. The supported static-mesh format matrix is explicit and verified.
2. The original source remains unchanged.
3. Every requested LOD level is generated and validated with truthful measurements.
4. Required attributes, material references and scene semantics survive supported round trips.
5. Operation state, cancellation, retry, persistence and reload behavior use the existing architecture.
6. The dedicated panel uses existing project components and all visible controls are connected to real behavior.
7. The main panel and advanced flyout work at desktop and small-screen sizes without clipping or unnecessary visible scrollbars.
8. The full final review passes and the server-started E2E result is recorded.
9. Unsupported cases and unperformed hardware validation are stated explicitly.

A button, request field, selector, successful import, placeholder URL, UI badge or triangle count by itself is not proof of a completed LOD feature.

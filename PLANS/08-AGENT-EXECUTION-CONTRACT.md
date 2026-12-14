# 08 — AI agent execution contract

This file is a hard scope guard for future AI agents working on this LOD feature.

## 1. Required read-before-work gate

Read every item in this list completely before changing any file:

- Root `AGENTS.md`.
- `Docs/MISTAKES.md`.
- `PLANS/README.md`.
- Every file from `PLANS/00-SCOPE-AND-DECISIONS.md` through `PLANS/08-AGENT-EXECUTION-CONTRACT.md`.
- `Docs/ARCHITECTURE.md`.
- `Docs/DESIGN.md`.
- `Docs/PRD.md`.

Then inspect the source files and callers required by the exact phase. A heading scan, search snippet or prior agent summary is not a substitute for reading the full required documents and current implementation.

## 2. Scope guard

The only feature authorized by this plan is the LOD Generation Service and its dedicated Workspace panel.

Before each task, write down the exact authorized milestone and its exit criteria. Every file changed must map to that milestone.

Do not:

- Implement collision, PBR baking, retopology, UV, segmentation, rigging, skinning, animation or engine packaging.
- Rewrite image-to-3D generation.
- Build or integrate the overall Production Pipeline.
- Add workflow graph nodes, batch processing or VFX.
- Refactor unrelated modules or perform broad formatting/cleanup.
- Add a second queue, scheduler, database, storage system, workspace or export flow.
- Add new dependencies, upgrade packages or change lockfiles without explicit owner approval.
- Add repository tests/spec files, test directories or test-only CI jobs.
- Modify `dev` or the pre-existing `feature/lod-generation` branch.

If an unrelated defect is discovered, record its file/path and impact. Do not fix it in this task unless it is a direct blocker and the owner authorizes the smallest in-scope change.

## 3. M0 is mandatory

No implementation before M0 is complete.

M0 must:

- Verify current branch and exact HEAD.
- Record local working-tree status; if only remote GitHub access is available, state that limitation and establish exact remote baseline.
- Trace the existing request fields and every caller.
- Inspect actual route registration, request/response schema and OpenAPI where available.
- Trace source selection through the actual Workspace store and Mesh Viewer.
- Inventory real panel, dropdown, form, slider, toggle, flyout, tooltip, badge, progress and responsive components.
- Trace scheduler dispatch, worker lifecycle, cancellation, retry, persistence, artifact selectors and export ownership.
- Verify installed dependency versions and runtime APIs.
- Establish the supported fixture/format matrix.
- Record precise implementation files and all blockers.

Do not infer the current endpoint, component name, file path, installed dependency version, supported format or helper behavior from this plan alone.

## 4. Skill, agent and tool selection

At task start:

1. Discover the skills, agents, MCPs and tools available in the current environment.
2. Select only capabilities directly relevant to the current LOD milestone.
3. Read the complete selected skill instructions before using the skill.
4. Prefer repository-native tools and existing project capabilities.
5. Do not install a skill, tool or runtime dependency to satisfy a preference.
6. Use specialized agents only when they are actually available and the delegated task is clearly bounded.
7. Never claim that a named agent, tool, skill or automated review ran unless the invocation completed successfully.
8. If no relevant specialized capability is available, proceed with direct source inspection and label the review honestly.

Examples: repository code work should use the available GitHub/repository tools; UI implementation should follow the existing project design/component rules; geometry algorithm research should verify official library docs and installed runtime behavior; PDF/document/spreadsheet skills are irrelevant unless the task explicitly creates those artifact types.

## 5. Repository and branch safety

- Target `feature/lod-generation-plan`.
- Confirm the branch HEAD before each write.
- Keep the working tree baseline and preserve pre-existing changes.
- Never force-push or move a ref without expected-SHA protection.
- Do not merge this branch into `dev` unless explicitly requested.
- Use one focused commit per explicitly requested implementation batch where practical.
- Review the parent-to-HEAD diff before pushing.
- Verify the remote branch points to the intended commit after the push.

## 6. Implementation discipline

- Search before adding a function, component, helper, API or state variable.
- Reuse existing code when its behavior is correct.
- Keep API adapters thin; prefer existing upstream processing utilities.
- Keep backend geometry processing off the browser main thread.
- Keep the source mesh immutable.
- Keep scheduler resource ownership intact.
- Validate on the backend even when the frontend validates.
- Do not hardcode secrets, host paths, URLs, ports, algorithm versions or resource limits.
- Do not add a fake fallback, placeholder artifact or optimistic success state.
- Keep every control connected to real behavior. If a setting is not implemented and verified, do not display it as an active control.
- Keep error details safe for users and diagnostic detail in server logs.
- Preserve source and operation lineage end to end.

## 7. Documentation discipline

- This `PLANS/` folder is the canonical LOD feature plan.
- Do not recreate `Docs/TASKS.md`.
- Update these plan files only when implementation evidence proves a contract needs correction; note the evidence and keep the change LOD-scoped.
- Update `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, `Docs/PRD.md` and README only when shipped behavior actually changes and the specific document owns that information.
- Do not claim an unimplemented or unverified feature is shipped.
- Do not compress or truncate documentation to fit an arbitrary line count.

## 8. Phase completion gate

Before moving to the next milestone:

- Show the exact changed-file list and diff scope.
- Show evidence for every phase acceptance item.
- List commands actually run and outcomes.
- List any unavailable host/library/GPU/fixture prerequisites.
- Confirm source immutability and artifact persistence where applicable.
- Confirm no unrelated files or behavior changed.
- Resolve blocking review issues first.
- Do not report a phase complete merely because its code compiles or its UI renders.

## 9. Final stop condition

Stop when the LOD plan is implemented, reviewed and E2E-verified according to `07-TESTING-AND-FINAL-REVIEW.md`.

Do not continue into collision, PBR, general game-ready processing or any other roadmap feature. Those require a separate owner instruction and a separate scoped plan.

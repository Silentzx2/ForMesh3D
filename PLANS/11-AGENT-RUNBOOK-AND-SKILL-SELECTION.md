# Agent runbook and skill selection

This is a strict work boundary for future agents and contributors. It supplements AGENTS.md; it does not override it.

## Before work

1. Read complete AGENTS.md.
2. Read Docs/MISTAKES.md completely. Preserve all durable rules and user bans. The owner explicitly authorized removing Docs/TASKS.md for this feature branch only; do not recreate it here.
3. Read PLANS/README.md and the exact milestone requested.
4. Inspect the exact branch and HEAD; confirm branch base and preserve pre-existing changes.
5. Run git status --short when a local checkout exists. With remote APIs only, state that local working-tree status is unavailable and verify remote HEAD/parent/blob SHAs.
6. State the exact milestone and scope in one sentence.
7. Discover available skills, agents, MCPs, and repository tools; use only directly relevant capabilities.

## One-milestone rule

- Implement only the milestone explicitly approved by the owner.
- Do not automatically begin the next milestone.
- Do not turn a read-only audit into implementation.
- Do not add collision, PBR, retopology, UV, rigging, animation, engine packaging, or general Production Pipeline work.
- If an essential dependency crosses scope, stop and report evidence; request approval rather than expanding scope.
- No unrelated rewrites, renames, formatting sweeps, or speculative cleanup.

## Existing-code-first

Before adding a route, service, hook, component, helper, store, type, schema, or configuration:
- Search the exact target branch.
- Read full implementation and all direct callers.
- Check API schema, operation lifecycle, scheduler, DB, artifact helpers, selected-asset context, and existing panel components.
- Reuse what satisfies the contract.
- If there is a gap, describe it and the smallest extension before writing.
- Keep each responsibility in one canonical location.

## Skill selection

Discover the available skill catalog at each milestone because it can change. Select only skills that directly match the work:
- Backend FastAPI/Python/scheduler/storage: installed backend or Python engineering skill.
- Frontend Workspace panel: installed React/Next.js/UI skill matching the repository's actual version and patterns.
- Mesh processing/formats: installed geometry, glTF, Trimesh, PyMeshLab, or chosen-algorithm skill.
- UI interactions/accessibility: directly relevant accessibility/design-system skill.
- Review/verification: repository audit/QA skill only when it supports permitted static/manual checks.
- Git operations: use available GitHub repository tools and verify every remote write.

Read selected skill instructions before use. Do not install skills, plugins, packages, or tools. Do not select broad/unrelated skills for appearance. If none applies, perform a manual review and label it accurately.

Use a subagent only if that invocation is actually available and useful. The coordinating agent remains responsible. Never claim a tool, agent, scanner, test, build, or runtime action ran without evidence.

## Dependency approval

No add/remove/upgrade/install or package manifest/lockfile change without inspecting current code/platform/installed libraries, proving a concrete gap, explaining alternatives/risks, and receiving explicit owner approval.

## Verification and reporting

- Re-read live CI workflows at implementation time.
- Do not add test/spec files, test directories, or test-only CI jobs.
- Do not repeatedly invoke dev server/build as routine checks. One final controlled E2E server start belongs to M7.
- Static checks, imports, and file URLs are not proof of LOD generation.
- Preserve source immutability and persisted lineage.
- Run the AGENTS.md 10-check review at M7.
- Report exact commands, exit codes, changed paths, manual scenarios, unavailable checks, and remaining risks.
- Never mark a level ready unless real output exists, passes required validation, and is persisted.

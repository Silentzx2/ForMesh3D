# MISTAKES (read before every task, append only)

## What belongs in this log

Record only mistakes that teach a durable rule another agent can apply without knowing the original task:

- **Policy and permission violations:** acting without required user approval (for example, adding/installing a new dependency before explicit confirmation).
- **User corrections and bans:** a user rejects an approach or says not to reintroduce a feature, tool, dependency, or behavior. Mark these as `USER-BAN`.
- **Repeatable process failures:** skipping a required cross-layer check, using the wrong branch as evidence, bypassing authoritative persistence, or introducing unsafe concurrency.
- **General prevention rules:** convert a discovered class of issue into a checklist item (for example, verify required imports, types, call sites, and lockfile consistency before finishing implementation).

Do **not** log one-off code defects as file-specific diary entries (for example, “a particular job file missed an import”). Fix the defect at its root, verify it, and record only the reusable prevention rule if it exposes a broader process gap. Do not include code dumps or long incident narratives.

## Entry format

Append at the bottom, one or two lines maximum:

`- [YYYY-MM-DD] [MISTAKE|USER-BAN] <durable rule or forbidden behavior> -> <prevention / correct action>`

Keep dates for historical entries. Merge duplicates rather than repeating the same lesson. USER-BAN entries are permanent and must not be weakened unless the user explicitly says so.

## Durable lessons

- [2026-12-02] [MISTAKE] Non-idempotent UI actions must not rely only on render-scheduled state to prevent duplicate submissions -> acquire a synchronous action lock and define explicit state transitions.
- [2026-12-02] [MISTAKE] Workspace filesystem access must not rely on caller-supplied paths or IDs alone -> enforce configured authentication and validate the authoritative SQLite workspace record before accessing storage; release DB resources.
- [2026-12-02] [MISTAKE] Task trackers must represent active work, not completed implementation history -> move completed work to the changelog and keep active limitations explicit.
- [2026-12-02] [MISTAKE] Audit findings must be verified against the exact target branch and commit -> never report a code finding based only on default-branch or stale search-index results.
- [2026-12-02] [USER-BAN] Do not reintroduce the removed Mesh Viewer mesh-version selector or its frontend version-history state/UI -> keep the active mesh selection and workspace persistence flow without a version picker.
- [2026-12-02] [MISTAKE] Removing stateful code blocks must preserve surrounding expression delimiters -> inspect enclosing syntax and run the relevant type-check before pushing.
- [2026-12-02] [MISTAKE] Removing shared state or type declarations without a full caller search can break unrelated flows -> search all references across the module and consumers, preserving helpers still used outside the removed feature.
- [2026-12-02] [MISTAKE] Tests must not preserve removed product behavior as an active contract -> remove obsolete behavior-mirroring tests and verify the currently shipped contract instead.
- [2026-12-02] [USER-BAN] Never display workspace Operation IDs as Job IDs in the job HUD or queue -> show only the canonical scheduler Job ID; keep operation IDs internal.
- [2026-12-02] [USER-BAN] Do not introduce parallel or AI-template UI/icon systems for workspace features -> reuse existing project components and icon set; create new components only when existing primitives cannot meet the requirement.
- [2026-12-02] [MISTAKE] A PR diff review does not replace the task lifecycle or 10-check audit -> verify the baseline, all checklist items, and executable checks before marking work complete.

- [2026-12-02] [MISTAKE] Task plans and implementation changes must be committed to the task's feature branch, not the shared integration branch -> verify the target ref and compare its file diff before every repository write.
- [2026-12-02] [MISTAKE] Wiring a viewer action without tracing the active MeshViewer selection path can update only a parallel store -> verify the actual model URL source and use the canonical WorkspaceContext selection lifecycle.
- [2026-12-02] [MISTAKE] Derived asset thumbnails must not fall back to a workspace-level primary-mesh preview -> resolve previews relative to the asset and use a placeholder when no asset-specific image exists.
- [2026-12-02] [MISTAKE] Viewer eligibility must account for multi-file formats and external sidecar resolution -> normalize glTF to a self-contained GLB before using the single-URL viewer loader.

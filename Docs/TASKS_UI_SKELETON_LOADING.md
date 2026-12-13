# Workspace UI Skeleton Loading

**Status:** Implemented on `dev`  
**Scope:** Add loading skeletons only where real asynchronous content currently has a blank or premature empty state. Reuse the existing `components/ui/skeleton.tsx` primitive. No new dependencies or backend changes.

## Implemented

- **Lazy workspace panels and pages:** Replace blank pulse fallbacks with the existing Skeleton component, preserving lazy-import boundaries and panel layout.
- **Viewport module fallback:** Show a small centered placeholder while the MeshViewer module is imported. The MeshViewer's own model-load state and progress UI remain unchanged.
- **Assets panel:** Reuse the existing `isAssetsLoading` context state to show asset-shaped placeholders only during the first history/upload load when no assets are available. Keep the upload tile visible.
- **Job history:** Add a first-load-only state for the jobs list and show row-shaped placeholders until the initial request settles. Background polling does not replace existing rows.
- **Property inspectors:** Replace the plain dynamic-import text fallback with a compact inspector-shaped skeleton.
- **Saved workflows:** Replace the modal's initial list spinner with workflow-row placeholders.
- **Design contract:** Document initial-load-only skeletons, cached-content preservation and purposeful progress feedback in `Docs/DESIGN.md`.

## Existing loading states retained

- Outputs asset grid and Tool Results category queries already use Skeleton.
- Animation preset, saved-clip and bundled-clip libraries already have loading placeholders.
- MeshViewer already owns actual 3D asset loading, including progress, error and reduced-motion behavior.
- Model availability checks, uploads, job execution, streaming log content, recent-job status and resource telemetry retain their existing purpose-built feedback.

## Explicit exclusions

Do not add skeletons to static navigation, command palette, notifications, settings, empty states, upload/execution progress, streaming log content, periodic telemetry refreshes, workflow graph nodes, or cached content during background refetches. Do not add artificial delays or duplicate loading state where a source state already exists.

## Validation

- Audit the current workspace frontend loading states before adding a placeholder.
- Preserve initial-load versus background-refetch behavior; render an empty state only after the first request settles.
- Use accessible status labels and disable animation under reduced-motion preferences for newly added shared skeletons.
- No API, backend, database, scheduler, model, or persistence contracts are changed.
- Frontend type-check runs in `.github/workflows/frontend-ci.yml` on pushes to `dev` using `bun run tsc --noEmit`. Local shell execution is unavailable in this session; the actual workflow result is checked after the push.

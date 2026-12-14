# Final review and server-backed end-to-end validation

Run only after M1–M6 are implemented and approved. This does not authorize a server start during plan authoring.

## Required source review

Review every changed file and direct caller:
- Panel registration/navigation and selected asset identity.
- Form state and backend-supported parameter schema.
- API client and request/response types.
- Authentication/workspace ownership.
- Existing route, scheduler dispatch, worker entry, and installed library.
- Resource admission and cancellation.
- Staging, validation, publication, SQLite records, and manifest projection.
- Artifact selectors, workspace reload, viewer selection, and export.
- Errors/logging, hover/focus, responsive layout, and accessibility.

Search for duplicate helpers, unused imports, dead branches, placeholder metrics, fabricated progress, fallback-to-success code, raw HTML controls, unapproved dependencies, parallel UI primitives, and duplicate export actions.

## Repository-mandated review

Run all 10 post-implementation checks in AGENTS.md in order:
1. Requirement completeness.
2. Code quality, reuse, and single source of truth.
3. New bug introduction.
4. Implicit state-machine audit.
5. Scope control.
6. Cross-layer impact.
7. Error handling, security, and validation.
8. Testing and proof of working.
9. Performance, concurrency, and resource safety.
10. Production readiness and documentation synchronization.

Fix in-scope gaps and re-run affected checks. Do not modify unrelated systems.

## Static validation policy

The repository has an explicit owner constraint: do not add test/spec files, test directories, or test-only CI jobs. Preserve it.

Run exact checks defined by live CI and project instructions. At planning time, documented frontend static validation is bun run tsc --noEmit; backend CI includes Python compilation and shell syntax validation. Re-read workflows at M7.

Do not repeatedly run bun run dev or bun run build as routine checks. One controlled server start for final manual E2E is separate from routine checks. Do not describe static checks as regression coverage.

## Final server start

Only after code review and static checks pass:
1. Confirm environment variables, Redis, backend dependencies, processing libraries, and sample mesh are available on the target host.
2. Start through the documented project entry point: bash scripts/start.sh.
3. Verify actual FastAPI and Studio processes become healthy. Record URLs/ports from live config/logs; do not assume defaults.
4. Exercise the LOD panel through the real Workspace UI.
5. Stop services using bash scripts/stop.sh.
6. If blocked by missing environment, credentials, checkpoints, libraries, or host capability, record the blocker. Do not install packages, alter secrets, or silently change configuration.

## Manual E2E scenarios

Use representative external/sample assets; do not commit fixtures or test/spec files.

### Happy path
- Select a persisted supported static mesh and open LOD Generation.
- Confirm only backend-supported presets/controls appear.
- Generate one, then two/three lower levels.
- Observe real queue/worker updates.
- Verify actual files, measured metadata, preservation, and QA.
- Reload Workspace and verify artifacts/lineage persist.
- Select a generated level through the existing viewer selection path.
- Export through the existing Mesh Viewer bottom-dock Export action.
- Confirm source asset remains unchanged.

### Unsupported and validation
- Select a skinned/animated character and verify clear rejection by the static path.
- Try unsupported format/scene structure, invalid count/targets, empty/corrupt source.
- Confirm no false-ready state or partial artifact publication.

### Lifecycle and concurrency
- Rapid double-click: at most one operation.
- Cancel while queued and while processing; wait for confirmed terminal state and cleanup.
- Exercise a controlled failure; verify no ready artifact.
- Retry without overwriting prior operation artifacts.
- Switch selected source during an operation; verify source identity stays fixed.
- Refresh/reopen during and after processing; verify server-owned state is recovered.
- Exercise concurrent operations within scheduler limits.

### UI and accessibility
- Pointer hover and keyboard focus reveal the same essential help.
- Verify flyout close, Escape, outside click, focus return, dropdown keyboard navigation, and disabled reasons.
- Verify no visible main-panel scrollbar at supported desktop size, no horizontal overflow, and no clipped controls.
- Verify constrained viewport behavior without separate mobile UI.
- Verify reduced motion and theme/contrast behavior.

## Completion evidence

Report exact base/final SHAs, changed files/reasons, commands/exit codes, server start/stop and health evidence, every manual scenario as PASS/FAIL/BLOCKED/NOT RUN, source format/digest/profile/output metrics/quality findings, actual runtime/memory only if measured, remaining unsupported cases, no test/spec additions, and the final 10-check audit.

A green type-check or healthy server alone does not prove LOD works. Production readiness requires real output, validation, persistence, reload, and export evidence.

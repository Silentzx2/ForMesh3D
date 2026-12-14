# 07 — Testing, server-started E2E and final review

## 1. Repository test-file constraint

The repository's owner instruction in `Docs/MISTAKES.md` forbids adding repository test/spec files, test directories or test-only CI jobs. Do not add them for LOD.

Use:

- Existing static CI checks.
- Existing test commands only if test files/targets actually exist and are in scope.
- External or local non-committed mesh fixtures.
- Manual API/worker/Workspace end-to-end validation.
- Reproducible command transcripts and artifact/DB evidence.

Do not claim a test suite passed when no test suite was run. Do not add a new test framework or dependency.

## 2. Static validation

Run the smallest relevant checks first. At final completion, run the applicable existing repository checks and record exact command/output:

- Frontend TypeScript check: `bun run tsc --noEmit`.
- Backend Python compilation/runtime import checks using the repository's actual environment and import convention.
- Existing backend CI Python compilation and shell syntax checks.
- Relevant lint/type checks only when already configured and applicable.

The current owner instruction forbids repeatedly using `bun run dev` or `bun run build` as routine verification. Do not use those repeatedly. The explicit requirement here is to start the application once for final E2E using the existing startup script, not to turn dev/build commands into repetitive health checks.

CPU/static checks do not certify GPU inference, geometry quality or target-runtime performance.

## 3. Required server-started E2E

At M7, start the project on the intended host using the repository's existing documented startup path:

```bash
bash scripts/start.sh
```

Use the existing backend/frontend service topology and configured environment. Do not create an alternative startup mechanism for this feature.

Verify and record:

1. Backend and frontend processes start and remain healthy.
2. The Workspace route opens and the new LOD panel is reachable through existing navigation.
3. The current selected mesh is resolved from the canonical Workspace selection.
4. Unsupported and invalid sources are rejected before operation submission.
5. Valid settings submit exactly one operation with the selected source identity.
6. The scheduler accepts/dispatches work according to its resource plan.
7. Real progress stages are shown; cancellation reaches a server-confirmed terminal state.
8. The worker generates real LOD artifacts for the supported fixture.
9. QA measures actual geometry and attribute integrity.
10. Artifacts are persisted and registered to the correct source/operation in SQLite.
11. Manifest projection agrees with authoritative DB records.
12. Workspace reload restores the same operation and artifact list.
13. Selecting a level loads the retained result in the existing viewer.
14. Export remains available through the existing Mesh Viewer bottom-dock Export action.
15. Unsupported format, invalid request, processing failure, cancellation and retry behave correctly.

After the E2E session, stop the application cleanly through the existing stop script:

```bash
bash scripts/stop.sh
```

If a script, dependency, checkpoint or GPU is unavailable, record the exact missing prerequisite and mark that portion BLOCKED. Do not claim server-started E2E passed if the server was not actually started and exercised.

## 4. Geometry fixture validation

For each supported fixture, record:

- Input asset name/type/format and source SHA-256.
- Source triangle/vertex counts and material/texture/UV inventory.
- Requested preset, total level count and advanced settings.
- Actual output counts and file sizes for every level.
- Actual reduction ratio and its convention.
- Processor/library and exact version.
- Geometry error metric or documented proxy, including units.
- Preservation findings for UVs, normals/tangents, vertex colors, materials, textures, submeshes, transforms and scene hierarchy.
- Visual/silhouette review outcome.
- Wall-clock duration and peak RAM/VRAM if reliably measured.
- Operation ID, asset IDs, DB persistence result and reload result.

Do not store user-provided asset files in Git without permission. External fixture paths must be sanitized in reports if they reveal private locations.

## 5. Failure and race matrix

Exercise or explicitly document why a scenario cannot safely be exercised:

| Scenario | Required outcome |
|---|---|
| No selected mesh | Panel guides user; no request |
| Unsupported character/skinned mesh | Clear unavailable response; no static fallback |
| Unsupported format | Rejected before worker execution |
| Empty/corrupt/non-finite geometry | Blocking validation failure |
| Invalid count or target values | Request rejected; no operation or output |
| Double click/repeated submit | One operation only |
| Worker exception | Failed state; source unchanged; own staging cleaned |
| Cancel before worker start | Server-confirmed cancelled; no published outputs |
| Cancel during simplification | Safe termination/cleanup; source unchanged |
| Cancel racing with publish | One authoritative terminal outcome; no false cancelled display |
| Disk full | No partial published chain; clear failure |
| SQLite commit failure | Existing rollback/reconciliation behavior; no unowned artifact |
| Two operations on one source | No path collision or cross-operation overwrite |
| Retry after failure | New operation ID and isolated staging |
| Refresh during operation | Backend operation survives; UI rehydrates state |
| Asset selection changes | Old operation remains associated with old source |
| Missing texture/material reference | Blocking failure or explicit supported warning according to profile |
| Lower LOD not simpler | Blocking failure; no duplicate-level success |
| Workspace reload | Same persisted lineage and artifacts |

## 6. Final review checklist

Use the complete `AGENTS.md` 10-check audit. In addition, review these LOD-specific dimensions:

### Scope and source integrity
- Every changed file maps directly to an approved LOD requirement.
- Original source hash/metadata are unchanged.
- No collision, PBR, rigging, animation, workflow-node or general pipeline work slipped in.

### Reuse and architecture
- Existing UI, selection, API, scheduler, operation and persistence patterns are reused.
- No duplicate queue, database, state store, export system or design system exists.
- No new dependency was added without prior approval.
- No heavy geometry work runs on the browser main thread.

### UI and accessibility
- Existing design tokens and project components are used.
- No raw HTML widget or parallel UI library was introduced.
- All controls work and are validated.
- Tooltips are available on hover and keyboard focus.
- No hover-only action exists.
- Main panel remains compact; flyout is viewport-bounded; no content is clipped.
- Desktop layout remains intact and small-screen behavior remains usable.
- No duplicate panel-level download controls exist.

### API, data and security
- Backend validates all input and source ownership.
- Paths are canonical and constrained.
- SQLite remains authoritative.
- Artifacts have operation/source lineage and verified hashes.
- Missing/unavailable outputs never receive fabricated URLs.
- Failures and cancellations cannot publish a false-success chain.

### Performance and resource safety
- Scheduler owns admission and device selection.
- Concurrency, memory, timeouts and cleanup are bounded.
- No leaked handles, GPU buffers, temporary files or child processes.
- High-density input cannot starve the scheduler without an explicit policy.

### Regression
- Existing generation, retopology, UV, rigging, animation, workspace selection, asset results, viewport and Export remain unchanged.
- Existing API callers retain compatible semantics.
- No active documentation links point to the deleted `Docs/TASKS.md`.

## 7. Final evidence report

The final completion report must include:

1. Branch and exact base/HEAD commit.
2. Every changed file with one-line scope reason.
3. Supported and unsupported asset classes/formats.
4. Processor/library name and exact version.
5. Static commands run and results.
6. Server-started E2E commands and results.
7. Per-fixture metrics and attribute/visual QA.
8. Persistence, reload, cancellation, failure and retry evidence.
9. GPU/CPU/RAM/VRAM environment and any unverified hardware path.
10. Remaining limitations and explicit BLOCKED items.

Never report a green overall pass when a required item is blocked.

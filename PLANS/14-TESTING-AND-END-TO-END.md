# Testing and end-to-end verification

## Existing repository constraint

Do not add test/spec files, test directories or test-only CI jobs. Use existing tests where present, current CI, permitted static/import checks, temporary uncommitted smoke commands and manual E2E. Do not commit fixtures or user assets.

## Dependency/backend verification

Inside the actual backend worker environment:
- record Python path/version and OS/architecture;
- `python -m pip show coacd trimesh numpy scipy rtree`;
- `python -m pip check`;
- inspect actual CoACD `run_coacd` signature/docstring;
- run a small in-memory triangle-mesh API call;
- validate output hull structure and serialized GLB;
- verify pinned wheel on target host/Docker image;
- if CuACD is evaluated, record GPU model/SM/driver, package version, memory and parity metrics.

An import check alone does not prove geometry output.

## Fixture matrix

Use existing or temporary non-committed fixtures:

| Fixture | Edge case |
|---|---|
| Closed cube/box | Baseline hull |
| Concave L shape/bracket/handle | Actual decomposition |
| Thin walls/small gaps | Overfill/preprocessing |
| Open/non-manifold mesh | Preprocess safety |
| Disconnected components | Component scope |
| Multi-node GLB with transforms | Scene graph correctness |
| Rotated/non-uniform scale | Transform math |
| Dense mesh | Time/memory/capacity |
| Empty/corrupt/degenerate input | Preflight errors |
| Primitive-like shapes | Box/Sphere/Capsule fit |

Record fixture provenance; do not commit proprietary source assets.

## Method acceptance

### Convex Decomposition
- Concave fixture produces multiple convex parts.
- Every part passes structural QA.
- Coverage/overfill/complexity stays within defined limits.
- Seed/version/settings recorded.
- Fast/Balanced/Precise distinctions are measured.

### Single Convex Hull
- Exactly one valid hull.
- Correct transform and coverage.
- Concavity-fill warning shown.

### Primitive Proxy
- Selected shape is actually used.
- Fit orientation and bounds are correct.
- Coverage/overfill metrics justify warning/pass.
- Unsupported primitive types are never selectable.

## Lifecycle scenarios

Generate; double-click; submit before capability loads; invalid parameters; queue; cancel while queued; cancel while native call runs; timeout/native crash; QA failure; serialization/publish failure; regenerate with valid previous artifact; retry; switch source during processing; refresh during processing; reload after completion; two tabs; concurrent jobs; source deletion.

At most one equivalent active operation should be created. Backend source identity must remain pinned.

## Persistence / viewer / export

- Inspect DB rows and exact files.
- Verify artifact SHA against report.
- Reload workspace and resolve artifact from SQLite.
- Confirm source hash and visual URL unchanged.
- Show/hide collision preview without replacing source mesh.
- Switch sources; no stale artifact leakage.
- Export active viewport and workspace archive through existing UI.
- Confirm collision inclusion is explicit and visual export default remains visual.
- Re-open exported GLB and compare its nodes/geometries with QA.

## Frontend checks

Re-read `.github/workflows/frontend-ci.yml`. Follow current root instructions and `bun run tsc --noEmit` where still applicable. Do not repeatedly run `bun run dev` / `bun run build` as routine checks.

## Backend checks

Re-read `.github/workflows/backend-runtime-ci.yml`, Docker and setup CI. Run exact relevant Python compile/import/shell syntax checks. A CPU static check does not certify GPU runtime.

## E2E evidence report

Record branch/commit, Python runtime, package/wheel, host CPU/RAM, GPU/driver only if used, fixture format/size/triangles/digest, method/preset/effective params/seed, elapsed time and peak memory if measured, hull counts and per-part complexity, QA, files/path/hash/size, job/operation/asset IDs, plus PASS/FAIL/BLOCKED/NOT RUN for each scenario.

A green type-check or server health alone is not completion proof.

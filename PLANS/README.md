# Collision Generator — implementation plan

**Status:** Plan only. No implementation is authorized by this documentation task.  
**Target:** `dev`  
**Baseline reviewed:** `cdd24cfba3b7c00477d547e1fcfa03aa5c38cd15`  
**Research date:** 2026-12-14

## Goal

Build a production-ready Collision Generator inside the existing Workspace. It generates physical collision geometry from a persisted mesh, lets the user inspect the result separately from the visual mesh, and persists/reloads/exports it through the current Workspace contracts.

Methods: **Convex Decomposition**, **Single Convex Hull**, **Primitive Proxy**. For methods with real tunable parameters, the main UI offers **Fast / Balanced / Precise** profiles. Advanced exposes every meaningful, safe, verified backend parameter. Editing any value changes the preset to **Custom**; Reset restores the complete selected preset.

## Read in order

1. `00-SCOPE-AND-DECISIONS.md`
2. `01-M0-BASELINE-AND-CODEBASE-AUDIT.md`
3. `02-ALGORITHM-AND-DEPENDENCY-RESEARCH.md`
4. `03-SERVICE-ARCHITECTURE-AND-API-CONTRACT.md`
5. `04-METHODS-PARAMETERS-AND-QUALITY-PRESETS.md`
6. `05-GEOMETRY-PREFLIGHT-QA-AND-ACCEPTANCE.md`
7. `06-WORKSPACE-PERSISTENCE-AND-LINEAGE.md`
8. `07-OPERATION-LIFECYCLE-AND-IMPLICIT-STATES.md`
9. `08-UI-UX-MAIN-PANEL.md`
10. `09-ADVANCED-PANEL-AND-MICROINTERACTIONS.md`
11. `10-VIEWER-EXPORT-AND-ASSET-INTEGRATION.md`
12. `11-RESOURCE-SAFETY-SECURITY-AND-FAILURES.md`
13. `12-PHASES-AND-EXIT-GATES.md`
14. `13-FLOWCHARTS-AND-SEQUENCE-DIAGRAMS.md`
15. `14-TESTING-AND-END-TO-END.md`
16. `15-FINAL-REVIEW-AND-READY-TO-USE.md`
17. `16-AGENT-RUNBOOK.md`

Before implementation, the agent must also read the complete root `AGENTS.md` and `Docs/MISTAKES.md`. They remain authoritative.

## Execution policy

The agent must complete M0 through M8 sequentially. Each phase follows:

**Research current official sources → inspect exact live code and all direct callers → document findings → implement only the current phase → run its checks → review cross-layer impact → pass the exit gate → continue.**

Continue automatically after a phase passes. Do not stop after design, compilation or a visible panel. The final outcome must include real generation, QA, persistence, reload, viewer inspection and export.

Do not ask the owner to choose ordinary implementation details already defined here. Stop only for a genuine owner-only approval, a legal/security issue, a material contradiction in the live code contract, or a missing runtime/credential/hardware prerequisite that prevents proof. Record evidence and the smallest required decision.

## Fixed owner decisions

- Collision generation is a dedicated Workspace tool, not part of image-to-3D generation/postprocess.
- Three methods and Fast / Balanced / Precise profile terminology are fixed.
- Advanced means full control of all meaningful, supported settings; no fake/no-op controls.
- Source mesh is immutable.
- Invalid output is never Ready.
- Failed regeneration never destroys the previous valid artifact.
- Store collision outputs under the workspace root in `collision/`, sibling to `mesh/`.
- Dynamic Physics settings are a separate future tool. No simulation or rigid-body feature in this task.
- Reuse existing API, scheduler, SQLite, storage, UI, viewer and export systems.
- No implementation code, runtime dependency manifest, lockfile or runtime config is changed in this plan-only task.

## Verified starting facts

- `backend/requirements.txt` already declares `coacd>=1.0`, `trimesh==4.12.0`, `numpy==1.26.4`, SciPy and rtree. Do not add a duplicate CoACD dependency.
- CoACD 1.0.14 is the stable release checked for this plan. Pin it only after testing the actual backend worker environment.
- CuACD is a new GPU alternative, but the checked release is 0.1.0 and carries GPU/runtime and LGPL considerations. It is research-only, not the default.
- Existing LOD service/router/adapter/panel are patterns to inspect, not collision implementation.
- Current tree still has legacy collision/physics flags in the old generation/postprocess flow. Audit callers before removing only those obsolete collision-specific paths.
- Current SQLite job/operation and persistence lifecycle is the source of truth.

## Milestone tracker

| Phase | Goal | Exit |
|---|---|---|
| M0 | Exact source/caller/state/storage/export audit | Evidence-based architecture map |
| M1 | Stable algorithm/dependency compatibility | Tested CoACD version/API/install |
| M2 | Method contracts, parameters and presets | Every control is real and validated |
| M3 | Backend service, API and scheduler | Real asynchronous operation |
| M4 | Geometry preflight and QA | Valid output and source immutability |
| M5 | Workspace persistence and lineage | Atomic publish and reload |
| M6 | Main/Advanced UI and explicit state | Complete accessible control surface |
| M7 | Viewer, asset and export integration | Preview/reload/export works |
| M8 | E2E and final audit | Ready-to-use acceptance passed |

## Non-negotiable rules

- Do not route new collision generation through `enable_postprocess`, `postprocess_mode` or old `physics_enabled`.
- No second scheduler, queue, DB, workspace root, asset registry or export path.
- SQLite is authoritative; manifests are projections.
- Job ID and Operation ID are distinct.
- Validate workspace ownership and canonical server-side paths. Never trust client paths.
- Never fabricate progress, metrics, artifact URLs, successful output or Ready status.
- Do not claim CoACD/CuACD native calls are interruptible until tested.
- Do not add test/spec files, test directories or test-only CI jobs (existing owner constraint).
- Do not repeatedly run `bun run dev` or `bun run build` as routine verification.

## Key upstream sources

See `02-ALGORITHM-AND-DEPENDENCY-RESEARCH.md` for the researched version/API caveats. Primary sources: [CoACD](https://github.com/SarahWeiii/CoACD), [CoACD 1.0.14 on PyPI](https://pypi.org/project/coacd/1.0.14/), [CuACD](https://github.com/eliphatfs/cuacd), [Trimesh](https://trimesh.org/), [Khronos glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html).

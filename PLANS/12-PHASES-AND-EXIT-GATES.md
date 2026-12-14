# Ordered phases and exit gates

The implementation agent owns the complete M0-M8 path. Finish and review each phase, then continue automatically.

| Phase | Required work | Research and live audit | Exit gate |
|---|---|---|---|
| M0 — baseline audit | Branch, source/callers, API/OpenAPI, DB, scheduler, storage, viewer/export, legacy flags and implicit states | Root instructions + exact dev tree; search complete code and client call graph | No unknown source identity, state authority or artifact owner |
| M1 — stable backend | Verify CoACD version/wheel/API, install path and native smoke output | Official CoACD README/CLI/PyPI; real Python worker/Docker/CI | CoACD executes in actual worker; exact version/install is reproducible |
| M2 — method contract | Three methods, method-specific schema, Fast/Balanced/Precise and Advanced semantics | Pinned binding introspection; Trimesh docs; fixture benchmark research | Every visible setting is real; profiles measurable and QA-bounded |
| M3 — backend service/API | Source validation, service/adapter, API, route registration, scheduler, job/operation flow and resource handling | FastAPI/Pydantic, current adapter/scheduler/DB and native cancellation docs | One real asynchronous job; dedupe/cancel/error behavior correct |
| M4 — geometry and QA | Scene transforms, preflight, hull/primitive generation, structural and approximation QA | CoACD/Trimesh/glTF docs; representative asset analysis | All supported methods produce validated output; source immutable |
| M5 — persistence | Operation staging, artifact publish, SQLite record, lineage, recovery and deletion | DB/file helpers, archive paths and existing workspace deletion | Reload discovers true result; failed regen preserves prior artifact |
| M6 — UI | Navigation/panel, main controls, schema-driven Advanced, explicit states and accessibility | Existing LOD UI/components, design tokens, current accessibility docs | Complete real-data UI; no fake controls or implicit states |
| M7 — viewer/export | Collision overlay, asset discovery, source-safe selection and existing export | MeshViewer, GLB cache, asset normalizer, export and Khronos glTF docs | Preview/reload/export work using current controls |
| M8 — final E2E | Regression, static checks, manual scenarios, ten-check audit and docs sync | Live CI workflows, AGENTS checklist, current library version docs | Ready-to-use definition satisfied with evidence |

## Mandatory phase loop

Before each phase:
1. Read its full contract and root instructions.
2. Re-check branch/HEAD and working-tree status; state remote-only limitation where applicable.
3. Perform focused web research on current official docs/release/API/security behavior for that phase.
4. Read exact live code and direct callers.
5. Record findings/decisions and allowed file scope.

During phase: minimum scoped change, no future milestone implementation, no speculative cleanup.

At exit: run actual checks, inspect diff/callers and cross-layer impacts, record pass/blockers, then continue automatically when the gate passes.

## Research checklist per phase

- M0: current repository, API/OpenAPI, package/runtime and format contracts.
- M1: CoACD Python binding, PyPI wheel matrix, license, CuACD comparison and Trimesh API.
- M2: parameter semantics/defaults/ranges, primitive fitting and quality metric evidence.
- M3: FastAPI/Pydantic, scheduler operation/cancel/resource contract and subprocess safety.
- M4: Trimesh scene transforms, glTF units/transforms, convex validity and geometric-distance metrics.
- M5: SQLite transaction/persistence, filesystem atomic publish and Workspace recovery rules.
- M6: live component library, React/Radix interaction semantics and accessibility guidelines.
- M7: Khronos glTF, current Three.js/GLTFLoader and repository export behavior.
- M8: current CI, dependency release and known native/runtime issues.

Use primary sources. Search snippets do not authorize API assumptions. Record research date and links per phase.

## Ordering constraints

- Dependency and API verification before UI schema.
- QA contract before Ready state.
- Operation/idempotency before Generate/Cancel.
- DB publish before viewer result discovery.
- Viewer uses persisted artifact identity.
- E2E last; compiling is not proof.

## Stop only for genuine blockers

Stop for unapproved required dependency/license change, security/data-loss risk, material source contract contradiction, or missing hardware/credentials that make a required proof impossible. Report evidence and one smallest owner decision. Do not stop for routine naming/layout choices already covered.

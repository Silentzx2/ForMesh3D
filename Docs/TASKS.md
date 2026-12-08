# ForMesh3D — Model Configuration Refactor: Detailed Execution Task

**Purpose:** Implementation-agent handoff. This file records the agreed architecture, constraints, repository findings, work packages, verification requirements, and definition of done.  
**Repository:** `Silentzx2/ForMesh3D`  
**Target branch:** `dev`  
**Investigated baseline:** `39ea9d810f0a15872a3cbbc2695ffd0232d5f540`  
**Status:** Active execution plan. Baseline revalidated on 2026-12-08; implementation and tests remain pending until proven by commits and CI.

---

## 1. Mission and outcome

Refactor model parameter configuration so each model's isolated YAML is the single source of truth for every supported model-owned parameter: name/path, type, default, validation, bounds, step, options, UI widget, visibility, ownership, and forwarding semantics.

The central registry remains responsible for model discovery and model-level metadata. Each model gets an isolated parameter YAML. Backend, normal generation UI, and workflow editor consume the same schema. Do not maintain parallel model-parameter definitions in Python, TypeScript, or workflow-specific registries.

This is a controlled architecture refactor. It is not permission to rewrite adapters, model algorithms, pipelines, unrelated infrastructure, GPU scheduling, or the project structure.

## 2. Binding rules — must not be violated

### 2.1 Adapter implementation is immutable
- Do not edit adapter implementation source files (`.py` or equivalent).
- Do not rename adapter classes, functions, modules, imports, or public call signatures.
- Do not add adapter wrappers or custom adapter-side parameter translation.
- Adding a documentation-only `README.md` inside the adapter directory is allowed.
- At final review, compare adapter implementation paths against base `dev` and prove none changed.

### 2.2 Direct upstream implementation only
- Continue using the upstream model implementation through the existing adapter.
- Do not create custom pipelines, inference functions, model algorithms, or duplicated upstream logic.
- Verify parameter names/defaults/types/ranges/options against the exact upstream repository revision or dependency version used by this project and the existing adapter call boundary.
- A parameter visible in an old UI or central YAML is not proof that the adapter forwards it.
- If an upstream parameter is not currently supported by the adapter boundary, do not expose it as if it works. Record it as unsupported/blocked. The no-adapter-edit constraint takes priority.

### 2.3 YAML single source of truth
- Each model has one isolated YAML file at `backend/config/models/<model_id>.yaml`; that YAML is authoritative for all model-owned parameter metadata.
- Every isolated model YAML has exactly one top-level `parameters` mapping. Each parameter is defined once inside it, with both runtime/backend contract and UI metadata together (type, default, validation, bounds, step, options, widget, visibility, ownership, description, and forwarding key where required).
- There is no separate `ui_parameters`, `backend_parameters`, `parameter_ui`, or second parameter schema. UI and backend consume the same parameter definition.
- Central `backend/config/models.yaml` keeps model identity and non-parameter metadata and contains only a reference to the isolated parameter YAML; it must not duplicate parameter defaults or UI metadata.
- No duplicate model defaults or parameter metadata in Python, TypeScript, or workflow-specific registries. Any compatibility projection is generated at runtime from the same YAML definition and is never independently maintained.
- Empty-parameter models use `parameters: {}`; do not invent placeholder controls.

### 2.4 Same UI contract in normal generation and workflows
- Normal generation UI and workflow editor must use the same model parameter schema, defaults, constraints, options, widgets, and visibility.
- Keep `ModelAdvancedParams.tsx` generic; no model-specific defaults or model-ID conditionals.
- Workflow nodes must expose the same supported parameter surface as the normal generation panel.
- Workflow save/load/serialization/runtime must preserve values and nested parameter paths.
- No workflow-only parameter schema or fallback registry.

### 2.5 ModelFactory scope
Keep ModelFactory unless a verified blocker requires otherwise. Its responsibility is limited to:
1. Read validated model configuration.
2. Resolve adapter module/class.
3. Dynamically load the adapter class.
4. Instantiate the adapter.

It is not a parameter manager, schema registry, or location for model defaults/validation policy.

### 2.6 State-machine discipline
- Audit implicit state machines implemented using loosely coupled booleans, nullable fields, and hidden transition assumptions.
- Where a real state machine exists, use explicit named states and documented transitions where justified.
- Do not blindly remove legitimate lifecycle/state behavior.
- Inspect callers and side effects before changes.
- Test reset, cancel, retry, failure, completion, and concurrent update paths.

### 2.7 General engineering rules
- Read `AGENTS.md` and all referenced repo instructions before editing.
- Read callers, startup/configuration paths, API contracts, and relevant docs before changing code.
- Update repository `TASKS.md` with the detailed plan before implementation, following repository conventions.
- Minimal, focused diff; no unrelated refactors or new dependencies without justification.
- Do not silently drop unknown or unsupported values.
- Do not use broad `**request.model_parameters` forwarding without schema validation and ownership filtering.
- Preserve existing behavior and API compatibility unless migration is explicitly documented.
- No bare exception swallowing, silent fallback, or unsupported success claims.
- Do not mark work done until checks were actually executed.

---

## 3. Target architecture

### Layer A — existing adapters
Existing adapter implementations remain unchanged. They bridge ForMesh3D to upstream model code.

### Layer B — central registry (`backend/config/models.yaml`)
Keep model catalog information:
- Model ID and feature/category grouping
- Display name, label, description, enabled state
- Adapter module and class
- VRAM/resource requirements and worker limits
- Supported input/output types
- Download/readiness metadata
- Non-parameter capability metadata
- Reference to the isolated parameter YAML

It must not remain a second source of model parameter defaults or parameter UI metadata.

### Layer C — isolated per-model YAML (authoritative parameter contract)
Expected directory pattern:

`backend/config/models/<model_id>.yaml`

Each model YAML contains one and only one top-level `parameters` section. A parameter's UI and backend metadata are co-located in the same parameter entry; do not split them into separate UI/backend sections. Example below is illustrative only; values are not verified defaults and must not be copied without upstream review:

```yaml
schema_version: 1
parameters:
  inference_steps:
    type: integer
    default: 30
    min: 1
    max: 100
    step: 1
    widget: slider
    owner: model
    visibility: visible
    description: Number of inference steps
  guidance_scale:
    type: number
    default: 5.0
    min: 0.0
    max: 20.0
    step: 0.1
    widget: slider
    owner: model
    visibility: visible
  enable_texture:
    type: boolean
    default: true
    widget: toggle
    owner: model
    visibility: visible
  quality_mode:
    type: string
    default: standard
    options: [draft, standard, high]
    widget: select
    owner: model
    visibility: visible
```

The single parameter entry must define and validate the complete shared contract:
- Explicit type (`integer`, `number`, `boolean`, `string`, plus any additional type only if justified)
- Default of the declared type
- `min`, `max`, and `step` where applicable
- Typed `options` list and default membership
- Supported widget from a documented finite set
- Explicit ownership
- Visibility
- Optional description/help text
- One canonical parameter path and, only where required, an explicit adapter argument mapping verified against the existing adapter boundary
- Nested path rules and collision behavior
- Schema version and compatibility policy

Reject invalid defaults, invalid types, `min > max`, invalid options, unsupported widgets, duplicate/conflicting paths, and malformed nested paths at configuration load time. Do not silently coerce types.

### Ownership categories
At minimum distinguish:
- **model-owned:** passed as model inference inputs through the existing adapter contract
- **platform-owned:** storage, scheduling, orchestration, export, or platform behavior
- **post-processing-owned:** mesh/texture processing after inference
- **adapter-owned/internal:** internal values required by adapter but not user-editable model parameters

Do not expose platform/post-processing/internal fields as model-owned just because they appear in a request object.

---

## 4. Repository findings observed at the investigated baseline

These are findings from code inspection at the baseline SHA above. The implementation agent must re-fetch files from current `dev` and confirm them before relying on them.

### 4.1 Central registry
File: `backend/config/models.yaml`

Observed:
- Central registry is grouped by feature/category and contains model entries.
- Entries include adapter module/class targets and model metadata.
- Existing entries include `default_parameters` and some parameter UI metadata under `capabilities.parameter_ui`.
- The registry header describes scheduler injection of `default_parameters` and notes that some UI-owned parameters are intentionally excluded.
- These are legacy parallel sources to be consolidated into each model YAML's single `parameters` section. Do not mechanically classify every old field as model-owned: inspect its consumer, feature request model, adapter call boundary, and upstream contract first.
- Hi3D (`hi3d_v10_mesh_refinement`) is explicitly retained in its current working/enabled state per the user's latest instruction. Do not disable it or downgrade its readiness as part of this refactor; any change requires new verified evidence and explicit scope.

### 4.2 Configuration loader
File: `backend/core/config.py`

Observed:
- Defines model configuration structures (including `ModelConfig`) and loads/normalizes the central registry.
- Handles `alias_of` by merging target model configuration with alias overrides.
- It is a reasonable location to load/validate per-model YAML, provided it remains generic.
- Per-model paths must be restricted to the intended config directory. Reject absolute paths and `..` traversal.
- Alias behavior must be defined and tested: shared schema versus explicitly referenced override schema.

### 4.3 ModelFactory
File: `backend/core/scheduler/model_factory.py`

Observed:
- Resolves adapter module/class from model configuration and dynamically loads/instantiates it.
- Preserve this behavior and narrow responsibility.
- Do not move parameter defaults/validation policy into ModelFactory.

### 4.4 Scheduler
File: `backend/core/scheduler/multiprocess_scheduler.py`

Observed:
- `_build_model_inference_inputs(...)` filters post-processing-only inputs and has special handling for adapter-owned inference-profile values.
- `_inject_default_parameters(...)` currently fills missing/`None` values using `default_parameters`.
- Migration must preserve filtering and adapter-owned behavior.
- Nested defaults need deterministic recursive merge; shallow update is insufficient.
- `false`, `0`, and `""` are explicit values, not missing values.
- Do not forward platform/post-processing fields to upstream inference.
- Validate values before expensive model/GPU execution.

### 4.5 Normal UI
File: `features/workspace/components/ModelAdvancedParams.tsx`

Observed:
- Generic advanced-parameter renderer exists.
- Keep it generic and schema-driven.
- No model-specific parameter defaults or duplicated TypeScript registries.
- UI constraints are usability controls; backend validation is authoritative.

### 4.6 Workflow UI
Files:
- `features/workspace/Workflows/WorkflowEditorPage.tsx`
- `features/workspace/Workflows/WorkflowNodeCard.tsx`
- `features/workspace/Workflows/workflowCore.ts`

Observed:
- Workflow editor imports and uses `ModelAdvancedParams`.
- Selected model is resolved from the selected node's catalog entry/model list.
- Model parameter controls use node `parameters` and `setPathValue`.
- New nodes currently initialize parameters from selected model `default_parameters` or node defaults.
- This is a reusable shared UI path. Make the same schema metadata available in the workflow catalog.
- Define safe default-backfill behavior for old workflows and model changes; avoid overwriting existing user-entered values.

### 4.7 API routers and workflow runtime
Relevant files inspected:
- `backend/api/routers/mesh_generation.py`
- `backend/api/routers/mesh_retopology.py`
- `backend/api/routers/mesh_uv_unwrapping.py`
- `backend/api/routers/mesh_segmentation.py`
- `backend/api/routers/auto_rigging.py`
- `backend/api/routers/motion_generation.py`

Workflow service/catalog and runtime input construction also require inspection.

Observed/cautions:
- Feature endpoints have different request models and boundaries.
- Request objects may mix model-owned, platform, post-processing, and internal fields.
- Do not replace every request schema with an untyped dictionary.
- Do not blindly spread request fields into adapter calls.
- Validate against the schema for the actual selected model.
- Preserve existing adapter call signatures and API compatibility.
- Invalid user input should return clear client errors; invalid server schema/config should fail loudly as a configuration/server error.
- Review generated API types and every caller before changing payload shapes.

### 4.8 CI workflows
Files:
- `.github/workflows/backend-runtime-ci.yml`
- `.github/workflows/frontend-ci.yml`

User requirement:
- Remove only the specific unwanted test-file invocations from CI.
- Keep frontend and backend CI.
- Do not wait for Docker CI.
- Do not delete test source files just because their CI invocation is removed, unless separately authorized.
- Do not disable typecheck, syntax, lint, or build checks as a shortcut.
- Confirm retained frontend/backend workflows execute and report actual status.
- The exact test paths/steps must be checked against the original request and current workflow; do not guess or broadly purge tests.

### 4.9 Documentation state
Observed docs:
- `AGENTS.md`
- `Docs/TASKS.md`
- `Docs/ARCHITECTURE.md`
- `Docs/DESIGN.md`
- `Docs/DECISIONS.md`
- `Docs/MEMORY.md`
- `Docs/CHANGELOG.md`
- `Docs/api-documentation.md`
- root `README.md`

Prior inspection found `Docs/TASKS.md` appeared stale and referenced an older target branch (`feature/hi3d-isolated-service`) and a pending GPU-validation phase. Reconcile it against current `dev`; do not treat stale status as current truth.

---

## 5. Model inventory and upstream audit requirement

The investigated central registry contained 23 entries:

| Feature | Model ID |
|---|---|
| Image to 3D | `hunyuan3d_shape_v21_image_to_3d` |
| Image to 3D | `hunyuan3d_dit_v2_mini_turbo_image_to_3d` |
| Image to 3D | `triposr_image_to_3d` |
| Image to 3D | `triposg_image_to_3d` |
| Image to 3D | `trellis_image_to_3d` |
| Image to 3D | `direct3d_s2_image_to_3d` |
| Image to 3D | `pixal3d_image_to_3d` |
| Image to 3D | `trellis2_image_to_3d` |
| Image to 3D | `taoflowforge_image_to_3d` |
| Image to 3D | `stable_fast_3d_image_to_3d` |
| Mesh painting | `hunyuan3d_paint_v21_image_mesh_painting` |
| Mesh painting | `hunyuan3d_v20_paint_image_mesh_painting` |
| Mesh painting | `triposr_image_mesh_painting` |
| Mesh painting | `trellis_image_mesh_painting` |
| Mesh painting | `trellis2_image_mesh_painting` |
| Mesh painting | `trellis_text_mesh_painting` |
| Segmentation | `partfield_segmentation` |
| Auto rigging | `skintokens_auto_rigging` |
| Auto rigging | `unirig_auto_rigging` |
| Retopology | `triflow_retopology` |
| UV unwrapping | `partuv_uv_unwrapping` |
| Motion generation | `ardy_motion_generation` |
| Mesh refinement | `hi3d_v10_mesh_refinement` |

This inventory is a starting point, not proof that all parameters have been audited.

### Required per-model source audit
For each model:
1. Identify exact third-party repository and pinned revision/dependency version.
2. Inspect upstream public inference API, pipeline entry point, configuration, and parameter definitions.
3. Inspect existing ForMesh3D adapter invocation contract without modifying adapter source.
4. Record every supported parameter's upstream name, type, default, bounds, options, and semantics where verifiable.
5. Map upstream parameter names to current adapter argument names.
6. Classify model-owned versus platform/post-processing/adapter-internal values.
7. Identify upstream parameters not currently exposed by adapter. Do not expose unsupported values.
8. Compare upstream defaults with project defaults and explain intentional deviations.
9. Add only verified and currently supported parameters to YAML.
10. Record repository/revision/file/line evidence in an audit table.

Maintain this audit table:

| Model ID | Upstream repo@revision | Parameter | Upstream contract | Existing adapter arg | YAML path | Evidence/status |
|---|---|---|---|---|---|---|
| `<id>` | `<repo@revision>` | `<name>` | `<type/default/range>` | `<argument>` | `<path>` | verified / unsupported / blocked |

A parameter must not be marked verified solely because it exists in old UI or old `models.yaml`.

---

## 6. Work packages and acceptance criteria

### Commit plan — exactly three commits
1. **Phase 1 — task-plan replacement:** replace the stale `Docs/TASKS.md` on `dev` with this corrected execution plan. No implementation files in this commit.
2. **Phase 2 — backend and YAML foundation:** add isolated per-model YAML files, central registry references, generic schema loading/validation, safe path handling, backend parameter validation/default injection, and relevant backend/API/workflow-runtime integration. Keep adapters unchanged.
3. **Phase 3 — frontend, workflow parity, docs, and verification:** make normal generation and workflow editor consume the same schema, remove duplicate frontend/workflow definitions, update docs/tests/CI only within approved scope, run checks, and complete final review.

The user's direct instruction for three phase commits supersedes the original handoff's single-commit instruction. Do not amend or force-push; preserve the three-commit history.

### WP-0 — Baseline and repository rules
- [ ] Refresh `dev` HEAD and record SHA.
- [ ] Read complete `AGENTS.md` and referenced instructions.
- [ ] Read current tasks, architecture/design/decision docs, root README, API docs.
- [ ] Confirm branch and clean working tree.
- [ ] Inventory adapter implementation paths.
- [ ] Record frontend/backend test, lint, typecheck, and build commands.
- [ ] Record current CI workflows and required checks.

**Exit:** Written baseline and repo-specific rules confirmed.

### WP-1 — Schema design
- [ ] Define supported types, widgets, ownership, visibility, defaults, options, constraints, nested paths, schema version.
- [ ] Put UI and backend metadata together in one parameter definition under one `parameters` section; prohibit separate UI/backend schema sections.
- [ ] Define API representation and nested serialization.
- [ ] Define alias schema behavior.
- [ ] Define saved-workflow compatibility/backfill.
- [ ] Define unknown-key policy and error semantics.
- [ ] Record decisions in `Docs/DECISIONS.md`.

**Exit:** One documented schema contract for backend, normal UI, and workflows.

### WP-2 — Isolated model YAML migration
- [ ] Create one YAML per model entry.
- [ ] Add central registry reference to each YAML.
- [ ] Consolidate each model's supported parameter definitions (runtime and UI metadata together) into the YAML's one `parameters` section.
- [ ] Remove duplicate defaults/UI parameter metadata from central registry.
- [ ] Keep platform/post-processing/internal parameters out of model-owned schema.
- [ ] Use empty `parameters: {}` for models with no exposed parameters.
- [ ] Populate only source-verified parameters.
- [ ] Validate every YAML, default, type, bounds, options, widget, and path.
- [ ] Check all registry references resolve; check for orphan YAMLs.
- [ ] Ensure central registry has no competing parameter schema.

**Exit:** All registry models have a valid isolated schema or documented empty schema.

### WP-3 — Backend schema loader/validation
- [ ] Load per-model YAML through generic config loader.
- [ ] Restrict paths to config directory; reject absolute paths and traversal.
- [ ] Validate schema at startup/config load.
- [ ] Validate defaults against type/range/options.
- [ ] Validate user values before inference.
- [ ] Implement nested-path handling consistently.
- [ ] Explicitly define unknown parameter behavior; no silent discard.
- [ ] Preserve platform/post-processing fields and existing filtering.
- [ ] Keep ModelFactory focused on adapter resolution/instantiation.
- [ ] Integrate scheduler defaults without passing non-model fields upstream.
- [ ] Recursively merge missing defaults without overwriting user values.
- [ ] Preserve explicit `false`, `0`, and `""`.
- [ ] Define/test `None` semantics.
- [ ] Add unit tests.

Security/reliability:
- Reject path traversal and absolute file references.
- Use safe YAML parsing.
- Reject invalid nested keys/collisions.
- Reject NaN/Infinity.
- Enforce numeric bounds server-side.
- Avoid arbitrary request-key forwarding.
- Avoid silent type coercion.
- Avoid logging secrets or entire large payloads.

### WP-4 — API integration
Review all relevant feature routers and runtime paths:
- [ ] Image-to-3D generation
- [ ] Mesh painting
- [ ] Segmentation
- [ ] Auto rigging
- [ ] Retopology
- [ ] UV unwrapping
- [ ] Motion generation
- [ ] Mesh refinement if it has a distinct runtime path

For each:
- [ ] Resolve schema for actual selected model.
- [ ] Identify model-owned vs platform/post-processing/internal fields.
- [ ] Validate model-owned inputs before model execution.
- [ ] Preserve API compatibility and request semantics.
- [ ] Preserve adapter invocation signature.
- [ ] Forward only validated supported inputs.
- [ ] Return clear errors for invalid user input.
- [ ] Test missing/default, false, zero, boundaries, invalid types, enums, nested paths, unknown keys.

### WP-5 — Normal UI
- [ ] Keep `ModelAdvancedParams.tsx` generic.
- [ ] Render widgets/defaults/options/bounds/step/visibility/descriptions from backend schema.
- [ ] Remove model-specific defaults/registries from TypeScript.
- [ ] Preserve types when editing controls.
- [ ] Do not invent fallback defaults if metadata is missing.
- [ ] Preserve values across refresh/model panel updates.
- [ ] Add generic renderer tests.

### WP-6 — Workflow editor/runtime
- [ ] Return same schema metadata in workflow catalog as normal model metadata endpoint.
- [ ] Reuse `ModelAdvancedParams`.
- [ ] Initialize new node parameters from schema defaults.
- [ ] On model changes, merge defaults safely without clobbering user edits.
- [ ] Use identical nested path semantics.
- [ ] Preserve values through save/load/serialization/runtime.
- [ ] Define deterministic old-workflow backfill.
- [ ] Validate workflow inputs against same schema before GPU execution.
- [ ] Ensure no reduced workflow-only parameter schema.
- [ ] Add workflow create/edit/save/reopen/execute tests.

### WP-7 — State-machine audit
- [ ] Search for implicit state represented by unrelated flags/nullable values.
- [ ] Inspect callers and transitions.
- [ ] Replace only justified implicit state with explicit states.
- [ ] Preserve legitimate lifecycle behavior.
- [ ] Test reset/cancel/retry/failure/completion/concurrency.
- [ ] Document changed transitions.
- [ ] Avoid unrelated state-management refactors.

### WP-8 — Documentation deliverables
Required files/updates:

1. **Root `README.md`:** concise feature overview near top; architecture summary; link to model YAML authoring guide; keep install/build/use docs accurate.
2. **`backend/config/models/example.yaml`** (or agreed example location): valid annotated example, step-by-step model/parameter authoring instructions, ownership explanation. Clearly label example values illustrative, not verified model defaults.
3. **Model YAML authoring README:** file naming/layout, schema fields, types/defaults/constraints/options/widgets/ownership/visibility/nested paths, upstream verification procedure, tests, aliases, compatibility.
4. **Adapter directory README:** immutable adapter-source rule, direct upstream use, no custom pipelines/functions, mapping between YAML and existing adapter contract, process for unsupported upstream parameters. Documentation only; no adapter implementation edits.
5. **`Docs/ARCHITECTURE.md`:** registry → per-model YAML → backend validation → UI/workflow → existing adapter/upstream data flow; ModelFactory scope.
6. **`Docs/DESIGN.md`:** generic renderer, workflow parity, ownership, serialization.
7. **`Docs/DECISIONS.md`:** schema/compatibility decisions and tradeoffs.
8. **`Docs/MEMORY.md`:** durable architecture constraints only.
9. **`Docs/CHANGELOG.md`:** record only implemented and verified changes.
10. **`Docs/api-documentation.md`:** schema exposure, validation, error semantics.
11. **`Docs/TASKS.md`:** accurate phases, acceptance criteria, test evidence, blockers; reconcile stale branch/phase references while retaining useful history.

### WP-9 — CI and tests
- [ ] Identify exact test-file invocations the user asked to remove.
- [ ] Remove only those CI invocations; do not delete source tests without separate authorization.
- [ ] Keep frontend and backend CI active.
- [ ] Do not wait for Docker CI.
- [ ] Do not disable typecheck/syntax/lint/build as a shortcut.
- [ ] Run and verify frontend/backend workflows.
- [ ] Record exact commands, results, run URLs/status.
- [ ] Separate code failures from external infrastructure failures (for example, NVIDIA CUDA APT mirror/index-size mismatch). Do not label infrastructure failure a pass.

### WP-10 — Final review and three phase commits
- [ ] Review full diff against current `dev`.
- [ ] Prove adapter implementation files unchanged.
- [ ] Check no unrelated changes.
- [ ] Verify all 23 models have schema or documented empty schema.
- [ ] Verify parameter names against upstream and adapter call contracts.
- [ ] Verify no duplicate parameter registries/defaults remain.
- [ ] Verify normal UI and workflow share metadata/renderer.
- [ ] Run backend tests/static checks.
- [ ] Run frontend tests/typecheck/build checks.
- [ ] Run YAML/schema/API/workflow tests.
- [ ] Review security, error handling, concurrency, compatibility.
- [ ] Create exactly three focused commits on `dev`, never `main`: Phase 1 replaces `Docs/TASKS.md` with this execution plan; Phase 2 implements the backend/schema/YAML migration; Phase 3 completes frontend/workflow integration, documentation, tests, and final verification.
- [ ] Each phase commit must be pushed before proceeding to the next phase; do not force-push or rewrite history.
- [ ] The final two implementation commits must build on the Phase 1 task-plan commit; do not create extra commits.
- [ ] Wait for frontend/backend CI only; do not wait for Docker CI.
- [ ] Verify remote `dev` points to the commit.
- [ ] Report commit SHA, changed files, adapter integrity, tests, CI, and remaining risks.

---

## 7. Explicit anti-patterns

1. Inventing upstream parameter names/defaults/ranges.
2. Exposing UI parameters that existing adapter never forwards.
3. Silently discarding unknown parameters.
4. Blindly forwarding all request keys via `**kwargs`.
5. Replacing typed API contracts with generic unvalidated dictionaries.
6. Shallow-merging nested defaults.
7. Treating `false`, `0`, or empty string as absent.
8. Editing adapter implementation code.
9. Creating custom model pipelines or inference functions.
10. Hardcoding model defaults in React/TypeScript.
11. Creating a separate workflow schema.
12. Moving parameter management into ModelFactory.
13. Loading YAML from arbitrary filesystem paths.
14. Removing broad sets of tests or disabling checks.
15. Performing unrelated cleanup.
16. Claiming tests/CI passed without evidence.
17. Creating more or fewer than the three explicitly requested phase commits, or pushing to `main`.

---

## 8. Required verification matrix

| Area | Required proof |
|---|---|
| YAML | All files parse; all registry refs resolve |
| Schema | Types/defaults/widgets/ownership/bounds/options/path collisions validated |
| Defaults | Missing values filled; supplied values preserved |
| Falsey values | `false`, `0`, `""` preserved |
| Numeric | Min/max/type/NaN/Infinity cases tested |
| Enum | Valid options accepted; invalid options rejected |
| Nested values | Nested and dotted paths behave identically |
| Unknown keys | Explicit policy tested; no silent loss |
| Path security | Absolute paths and `..` rejected |
| Aliases | Alias schema semantics verified |
| ModelFactory | Adapter resolution/instantiation unchanged |
| Scheduler | Existing filtering preserved; defaults correct |
| API | Each feature validates against selected model schema |
| Normal UI | YAML metadata drives controls; no duplicate defaults |
| Workflow UI | Same schema/renderer as normal UI |
| Workflow runtime | Save/load/execute preserve values |
| State | Changed reset/cancel/retry/failure/completion paths tested |
| Adapter integrity | No adapter implementation source changed |
| Backend | Required tests/static checks run and results recorded |
| Frontend | Required tests/typecheck/build run and results recorded |
| CI | Frontend/backend status verified; Docker not awaited |
| Git | Exactly three phase commits pushed to `dev`; remote SHA verified |

---

## 9. Rollback and operational safety

- Keep the work in exactly three focused, reviewable phase commits; each phase is independently inspectable and must preserve a valid branch state.
- Do not modify model weights, download locations, CUDA installation, Docker base image, or GPU scheduling policy unless a verified dependency requires it and explicit approval is obtained.
- Do not use expensive GPU generation as a substitute for unit/integration checks.
- Do not silently rewrite existing saved workflows. Provide deterministic compatibility/backfill and tests.
- If current adapter cannot accept an upstream parameter, mark it unsupported rather than inventing a workaround.
- Update generated API types and docs together if request/response contracts change.
- If tests are blocked by missing GPU, weights, credentials, or external infrastructure, report exactly which checks ran and which remain blocked.

---

## 10. Findings confidence and incomplete work at handoff

At preparation time:
- The `dev` baseline SHA is recorded above, but must be refreshed before implementation.
- Central registry, loader, scheduler, ModelFactory, normal UI, workflow UI, relevant routers, and CI workflows were inspected at a high level.
- The registry contained the 23 model IDs listed in section 5.
- Existing central `default_parameters` and `capabilities.parameter_ui` were observed.
- Scheduler default injection and inference-input filtering were observed.
- Workflow editor was observed using `ModelAdvancedParams` and selected-model defaults.
- A prior preparation attempt created Git blob objects only; it did not create a tree/commit/ref update. Those objects are not part of `dev` and are not completed implementation.
- Full upstream parameter auditing was not completed.
- Complete schema migration/API integration/state-machine audit was not verified.
- Example YAML and authoring/adapter READMEs were not completed.
- No backend/frontend tests or CI results for the proposed refactor were verified.
- No commit was pushed by that preparation attempt.

Treat all of these as investigation notes, not proof. Re-fetch source and verify every assumption.

---

## 11. Final implementation-agent report

When complete, report:
1. All three commit SHAs and confirmation they are on `dev`.
2. Three-commit proof (base SHA → Phase 1 → Phase 2 → Phase 3).
3. Changed-file summary grouped by backend/frontend/YAML/docs/CI.
4. Adapter implementation immutability proof.
5. Model count and count with verified upstream parameter audit.
6. Backend commands and exact results.
7. Frontend commands and exact results.
8. Frontend CI status/run reference.
9. Backend CI status/run reference.
10. Confirmation Docker CI was intentionally not awaited.
11. Unsupported upstream parameters, migration limitations, unresolved risks.
12. Any checks blocked by unavailable GPU/weights/credentials/external infrastructure.

Do not report complete unless all three phase commits are pushed to `dev` and frontend/backend CI has been checked.

## 12. Definition of done

Complete only when:
- Every registry model has an isolated valid parameter YAML or a documented empty schema.
- Exposed parameters are verified against actual upstream revision and existing adapter input contract.
- Central registry references isolated schemas and no longer duplicates parameter definitions.
- Backend loader, validation, defaults, scheduler, API, and workflow runtime use the same schema.
- Normal UI and workflow UI share the same metadata and generic renderer.
- Workflow values survive save/load/execute.
- ModelFactory remains focused on adapter resolution/instantiation.
- Adapter implementation source is unchanged.
- No unsupported custom pipeline/function is introduced.
- State-machine audit is complete and any changes are tested.
- All documentation deliverables are updated.
- Only specifically requested CI test invocations are removed; frontend/backend CI remain.
- Backend and frontend checks have run and results are recorded.
- Exactly three phase commits are pushed to `dev` in order: task-plan replacement, backend/YAML implementation, frontend/workflow/docs completion.
- Frontend/backend CI has completed; Docker CI is not a gating requirement.

**End of task specification.**
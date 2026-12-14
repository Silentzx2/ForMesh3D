# 03 — Service architecture and request flow

## 1. Architecture principle

LOD is a new specialist capability, not a second application pipeline. Reuse the existing Workspace API client, backend route conventions, scheduler, job/operation lifecycle, worker dispatch, workspace asset identity, SQLite persistence, manifest projection and verified download/export path.

The generation request currently has LOD-related fields in the existing request builder/router. That path is an audit target, not proof that an already-selected mesh can be processed independently. The new panel must operate on a persisted selected source mesh and must not rerun image-to-3D inference.

M0 decides whether an existing operation endpoint can support this use case. If not, add only the smallest LOD-specific route/service adapter using established patterns. Do not introduce a second queue, worker manager, database or storage authority.

## 2. Request-to-artifact flow

```mermaid
flowchart TD
    USER[User selects persisted mesh] --> PANEL[Dedicated LOD panel]
    PANEL --> UI_VALID[UI draft validation]
    UI_VALID --> CLIENT[Existing typed API client]
    CLIENT --> API[Existing FastAPI route pattern]
    API --> AUTH[Workspace and asset ownership check]
    AUTH --> VALID[Validate format, class, settings and limits]
    VALID --> OP[Create existing operation/job record]
    OP --> SCHED[Existing scheduler]
    SCHED --> PLAN[Existing resource planner and worker admission]
    PLAN --> WORKER[LOD worker/service]
    WORKER --> LOAD[Load and inspect immutable source]
    LOAD --> GEN[Build requested lower LOD levels]
    GEN --> QA[Validate geometry and preserved attributes]
    QA --> STAGE[Write operation-owned staging artifacts]
    STAGE --> PUBLISH[Atomic publish and SQLite update]
    PUBLISH --> MANIFEST[Update filesystem manifest projection]
    MANIFEST --> STATUS[Existing operation/status API]
    STATUS --> PANEL
    PUBLISH --> VIEW[Existing Workspace asset/viewer selection]
    VIEW --> EXPORT[Existing Mesh Viewer bottom-dock Export]
```

## 3. Service boundaries

### Frontend panel

Owns:

- Reading the current Workspace selection.
- Loading supported capability and default settings through existing contracts.
- Draft control state and immediate validation.
- Submitting one operation.
- Displaying backend-owned operation/progress/QA status.
- Selecting a persisted result for viewport inspection.

Does not own:

- File paths or workspace persistence.
- Geometry decimation.
- QA authority.
- GPU/CPU placement.
- Durable operation/job state.

### API layer

Owns:

- Authentication and workspace/asset authorization.
- Resolving the canonical source asset record.
- Validating source type, supported format, requested levels and algorithm parameters.
- Creating or dispatching through the existing operation/job contract.
- Returning real operation and artifact identifiers.
- Exposing only verified artifact selectors/URLs.

Do not trust a client-provided local path, URL, file size, triangle count or asset class without server verification.

### LOD service/worker

Owns:

- Loading the selected supported source.
- Inspecting mesh/scene structure before modifying geometry.
- Running the selected verified simplification implementation.
- Creating lower-detail levels and measured metadata.
- Preserving required attributes/scene semantics or failing closed.
- Producing a structured result for the existing persistence layer.

Keep the worker thin around existing processing libraries. Do not duplicate generic geometry loaders, file writers, mesh guards or attribute utilities if an existing correct helper is available.

### Scheduler

The existing scheduler remains the sole authority for:

- Worker selection and lifecycle.
- Resource planning and admission.
- GPU/CPU placement.
- Queueing and concurrency.
- Cancellation and worker termination.
- Operation/job progress and terminal state.

The LOD service must not force a device, create its own queue, spawn unmanaged background jobs or bypass the scheduler to get around a resource plan.

### Persistence

Use the existing SQLite-backed workspace asset and operation records. Use the existing canonical workspace storage helpers and artifact registration/resolution path. Manifests are projections, never the source of truth.

## 4. Operation stages

Map these logical stages to the project's existing progress/status contract during M0:

1. `validating_input` — resolve workspace asset and verify ownership, format and class.
2. `queued` — durable operation accepted by the existing scheduler.
3. `loading_source` — load the immutable source and inspect scene/mesh metadata.
4. `generating_lods` — generate each requested lower-detail level.
5. `validating_outputs` — inspect file integrity, geometry, attributes, materials and chain monotonicity.
6. `publishing_artifacts` — commit only validated outputs through the existing persistence helper.
7. `completed` — requested processing and persistence completed.
8. `failed` or `cancelled` — terminal failure/cancellation with operation-owned cleanup completed.

These are logical names, not permission to add a second state machine if the existing lifecycle already represents them. Progress names must reflect real work and must not be faked.

## 5. LOD0 and derived outputs

- LOD0 is the selected source asset and retains its original identity.
- LOD1–LOD3 are derived from the source according to the chosen chain strategy.
- Each output is linked to the source asset and the operation that generated it.
- The output list must not fabricate a URL for an unrequested, missing, empty, failed or unavailable level.
- If any requested lower level fails a blocking validation, do not publish a partial chain as a successful completed LOD operation.
- Keep any diagnostic data in the existing operation/log mechanism; do not add a new preview/discard/keep lifecycle.

## 6. Failure and cancellation flow

```mermaid
flowchart TD
    START[LOD operation running] --> CHECK{Stage succeeded?}
    CHECK -->|Yes| NEXT[Continue to next stage]
    CHECK -->|No| CLEAN[Stop worker and clean own staging]
    NEXT --> CANCEL{Cancellation requested?}
    CANCEL -->|Yes| CLEAN
    CANCEL -->|No| MORE{More requested LODs?}
    MORE -->|Yes| CHECK
    MORE -->|No| QA[Run blocking QA]
    QA --> PASS{QA passed?}
    PASS -->|No| CLEAN
    PASS -->|Yes| COMMIT[Atomically publish and persist]
    COMMIT --> DB{SQLite commit and files valid?}
    DB -->|Yes| DONE[Completed with real artifacts]
    DB -->|No| CLEAN
    CLEAN --> FAIL[Failed or cancelled; source remains intact]
```

Cleanup must be scoped to the current operation's staging/output ownership. Never delete or overwrite the source asset or artifacts belonging to another operation.

## 7. Production Pipeline boundary

The broad Production Pipeline orchestration is intentionally postponed until the individual specialist services are complete.

This LOD feature may use the existing scheduler/operation and persistence contracts to provide a truthful standalone LOD operation. It must not:

- Rewrite the global postprocess dispatcher.
- Enable a placeholder postprocessing mode globally.
- Modify unrelated production readiness or game-ready URL fallbacks.
- Claim full game-ready status merely because LOD generation completed.
- Add collision, PBR, export packaging or workflow graph nodes.

If a shared false-ready behavior blocks truthful LOD operation reporting, document the exact call path and request an owner decision before crossing into global pipeline scope.

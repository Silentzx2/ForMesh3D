# 02 — Interaction, function behavior and state machines

## 1. State ownership

- Workspace selection and active mesh identity remain owned by the existing Workspace asset/selection store.
- Draft control values may live in the LOD panel while the user edits settings.
- The backend operation/job record owns execution state, progress, cancellation result, persistence state and artifact identity.
- Persisted asset metadata and artifact lineage come from the existing Workspace API/SQLite-backed records.
- Do not create a parallel LOD job store or treat a React boolean as authoritative operation state.
- Key local draft state by the selected source asset identity. Clear or reinitialize it when the selected source changes.

## 2. Function responsibility contract

Names below describe responsibilities, not required exported function names. M0 must search for and reuse the closest existing functions before adding any helper.

| Responsibility | Trigger | Required behavior |
|---|---|---|
| Resolve selected source | Panel opens or active asset changes | Read the canonical selected asset identity from the existing Workspace state; do not trust a browser URL/path as authority |
| Load source capability | Selection resolves | Request/read existing asset metadata and supported-format/class information; show loading until verified |
| Validate eligibility | Source/capability data arrives | Reject missing, unsupported, corrupt or incompatible input before submission |
| Initialize settings | Valid source or panel opens | Load server/schema defaults and the existing supported preset list; do not invent values |
| Change preset | Preset dropdown changes | Update the draft settings to that preset's validated defaults; preserve explicit override behavior consistently |
| Change total level count | Count dropdown changes | Show/hide only applicable LOD1–LOD3 tuning controls; clear or ignore values belonging to levels no longer requested |
| Change advanced value | Number input/slider changes | Validate type, range, step and monotonic target relationship; store as a draft only |
| Validate before submit | Generate action | Validate selected asset identity, ownership, preset, level count and all supported parameters; fail before creating an operation for invalid requests |
| Submit operation | Generate action | Use the existing API client and scheduler-backed operation pattern; submit once with canonical source identity and current settings |
| Observe operation | Submission accepted | Use existing status polling/subscription behavior; show backend state and progress without guessing percent complete |
| Cancel operation | User activates Cancel | Call the existing cancellation contract for the exact operation/job identity; show cancel-requested until the backend confirms terminal cancellation |
| Select result | User activates a level row | Load/select the persisted artifact using the existing viewer/asset selection lifecycle; do not mutate the original source |
| Retry | Terminal failure and user activates Retry | Create a new operation using the same source/settings snapshot; never pretend the old operation restarted |
| Restore after reload | Workspace reopens | Read last operation and artifact status from backend state; local draft may be restored only through existing supported persistence behavior |

Do not add redundant helper functions where the same responsibility already exists in the API client, Workspace store, operation hook or asset utilities.

## 3. State machine

```mermaid
stateDiagram-v2
    [*] --> no_source
    no_source --> loading_source: asset selected
    loading_source --> unsupported: unsupported class or format
    loading_source --> invalid: validation fails
    loading_source --> ready: source accepted
    unsupported --> loading_source: different asset selected
    invalid --> loading_source: source refreshed or changed
    ready --> submitting: Generate
    submitting --> queued: operation accepted
    submitting --> ready: request rejected before operation
    queued --> processing: scheduler starts worker
    queued --> cancel_requested: Cancel
    processing --> validating: requested levels generated
    processing --> cancel_requested: Cancel
    validating --> publishing: required QA passes
    validating --> failed: blocking QA fails
    publishing --> completed: artifacts and DB records committed
    publishing --> failed: persistence fails
    cancel_requested --> cancelled: backend confirms cleanup
    queued --> failed: scheduler rejects or worker fails
    processing --> failed: worker fails
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

The diagram is the intended user-visible LOD operation model. M0 must map it to the existing operation/job status vocabulary instead of introducing duplicate status fields. A status may be renamed/mapped only through the existing API contract.

## 4. Transition guards

| Transition/action | Guard |
|---|---|
| no_source → loading_source | A canonical selected asset ID exists |
| loading_source → ready | Source ownership, file existence, asset class, format and geometry checks pass |
| loading_source → unsupported | Asset is a skinned/deforming character or its format/structure is not supported |
| ready → submitting | Settings validate and no active operation exists for this panel action |
| submitting → queued | Backend confirms operation/job creation and returns its identity |
| queued/processing → cancel_requested | The operation is cancellable and the correct backend identity is available |
| validating → publishing | Every required output exists, is non-empty and passes blocking quality checks |
| publishing → completed | Artifact publication and authoritative persistence commit succeed |
| failed → retry | Retry creates a new operation ID; source remains unchanged |
| any active state → source switched | Detach the UI from the old selection without cancelling or corrupting its backend operation |

A browser refresh must not erase an active operation. A stale client must not overwrite the state of a newer operation or selected asset.

## 5. Input validation

### Preset

- Options come from the current backend contract or a verified LOD service schema.
- Unknown presets fail validation.
- The displayed default matches the verified backend default.
- If the user manually changes one advanced value, represent the preset as customized using the existing selection convention; do not silently reset custom values when unrelated inputs change.

### Total LOD levels

- The product model is total levels including LOD0.
- Bounded by LOD0–LOD3.
- M0 must confirm whether existing `lod_count` already means total levels. If it differs, preserve the existing API's wire semantics and implement an explicit, tested UI-to-API mapping; do not silently reinterpret stored settings or older callers.

### Per-level targets

- Only show controls for requested levels.
- Validate finite numeric values, bounds and step according to the selected algorithm/schema.
- Targets must produce a descending detail chain. Exact target semantics (source-relative or previous-level-relative) must be explicit in the API and tooltip.
- Do not accept duplicate or increasing target detail budgets.
- The backend repeats all validation; frontend validation is not a security boundary.

### Required preservation

- Core preservation requirements (UVs, normals/tangents where present, vertex colors, material assignments, texture references, submesh boundaries and scene transforms/hierarchy where supported) cannot be disabled to make an operation pass.
- If a selected format/algorithm cannot preserve a required attribute, reject the request or mark that format/class unavailable.
- Optional algorithm controls may be exposed only after they are verified against actual outputs.

## 6. Duplicate submission, concurrency and retries

- Prevent double-click/multi-click at both UI and backend layers.
- Use the existing synchronous action-lock/idempotency pattern where available; do not rely only on React render timing.
- A second click while submission is pending must not create a second operation.
- Two distinct operations must never write into each other's staging or final artifact paths.
- Concurrent operations on the same source are allowed only if the scheduler and storage model safely isolate them; otherwise reject/queue according to existing behavior.
- Cancellation racing with completion must resolve to one authoritative terminal backend state. Do not display cancelled if publication already committed.
- Retry creates a new operation with lineage to the same immutable source and records its settings snapshot.
- On source selection change, do not cancel a valid server-side operation merely because the panel unmounted or switched asset.

## 7. Progress and messaging

- Show stages that correspond to real worker events: queued, loading/inspection, simplification, per-level generation, validation, persistence/publication and terminal result.
- Use existing operation progress components and backend polling cadence.
- Do not invent percentages, simulate smooth progress or report a stage complete before the worker has completed it.
- Keep user-facing errors concise and actionable. Put tracebacks, filesystem paths and internal implementation details in server logs, not tooltip or alert text.
- Show warnings separately from blocking failures. A warning must never be styled as a clean QA pass.

## 8. Accessibility and hover contract

- Existing tooltip behavior is used for hover and keyboard focus.
- All actions work by keyboard and pointer.
- Focus must remain inside an open modal/dialog if the existing primitive requires focus trapping; popovers/flyouts must close according to the existing primitive contract.
- Escape/close behavior follows the surrounding Workspace panels.
- Hover may highlight a row or reveal explanatory text, but it must never be the only way to activate a control or discover a required warning.
- Do not add custom DOM event handlers or raw HTML controls when an existing project primitive already owns the interaction.

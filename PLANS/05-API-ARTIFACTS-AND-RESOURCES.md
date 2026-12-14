# 05 — API, artifact persistence and resource safety

## 1. API contract discovery

The current generation request builder/router already contains LOD-related fields (`generate_lod`, `lod_preset`, `lod_count`) and artifact selectors include `lod0` through `lod3`. These must be inspected in M0 with all callers and route registrations.

The new panel operates on an already persisted selected asset. It must not invoke the image-to-3D generation endpoint in a way that starts a second generation run.

Reuse an existing specialist operation route if it truly supports a selected workspace asset and the operation lifecycle. Otherwise add the smallest LOD-specific API route following current FastAPI router/auth/serialization conventions. Exact path, HTTP method and schema are intentionally deferred to M0; do not invent them in this plan.

## 2. Logical request fields

The request must identify:

- Canonical source asset identity.
- Workspace identity only where required by the current route contract; the backend must verify asset/workspace association.
- Verified LOD preset.
- Total requested level count including LOD0 (bounded by LOD0–LOD3).
- Optional per-level reduction targets with an explicit ratio convention.
- Only algorithm options that the selected implementation genuinely supports.

Do not accept arbitrary source filesystem paths, URLs, browser Blob URLs, local temporary IDs, client-supplied counts or client-supplied readiness flags.

The backend owns authoritative source resolution, capability checks, validation, operation creation and resource planning.

## 3. Response and status behavior

Use the existing job/operation response type and identifiers. Do not create a parallel status model.

The UI must be able to resolve:

- Accepted operation/job identity.
- Actual operation state and progress stage.
- Execution result and persistence result separately where the existing contract distinguishes them.
- QA status and warnings.
- Real artifact IDs/selectors/metadata for completed levels.
- Clear `unsupported`, `unavailable`, `not_found`, `failed` or validation error responses when relevant.

A successful HTTP submission means only that the operation was accepted. It does not mean an LOD file exists or that QA passed.

## 4. Artifact contract

For each available level:

- LOD0 resolves to the unchanged source asset.
- LOD1–LOD3 resolve only to real, persisted derived files.
- Artifact URL/selector is returned only after the file exists, is non-empty, is registered to the correct workspace and operation, and passes required file validation.
- Missing/unrequested levels return the established not-found/unavailable behavior.
- No generic model URL, raw generation URL or source URL is synthesized into a lower-LOD selector.
- The LOD panel lists only artifacts returned by the backend.

The existing Mesh Viewer bottom-dock Export action remains the only mesh export entry point. Do not add per-level download buttons in this panel.

## 5. Persistence and publication

- Use existing workspace storage roots and helpers.
- Write in an operation-owned staging location beneath the canonical workspace storage boundary.
- Validate the full requested set before publishing.
- Publish atomically using the existing filesystem/SQLite transaction/rollback pattern.
- SQLite remains authoritative for workspace, asset and operation records.
- Update manifest JSON only as a projection of successful authoritative records.
- Retain source asset identity and parent/source lineage.
- Keep different operation staging paths isolated.
- Do not create a new database, table, queue, object store or persistence authority unless M0 proves a direct schema gap and the owner approves the minimal migration.
- Do not reintroduce preview/discard/keep temp files or a second temporary storage subsystem.

If filesystem publication succeeds but DB commit fails, follow the existing rollback/reconciliation strategy. If DB commit succeeds, ensure every published artifact is discoverable after workspace reload.

## 6. Resource ownership and execution placement

- Geometry simplification runs on the backend worker, never synchronously on the browser main thread.
- The existing scheduler/resource planner decides CPU/GPU placement, concurrency, worker choice and admission.
- The service reports its real resource requirements to the scheduler using existing conventions.
- Do not hardcode GPU placement, bypass admission, start unmanaged processes, or silently force CPU-only/GPU-only execution.
- Determine whether the selected library is CPU-bound, GPU-bound or mixed from its actual API/version and measured behavior; do not assume.
- Do not keep unnecessary duplicate copies of full-resolution meshes or textures in memory.
- Release temporary mesh/texture buffers and worker resources on success, failure and cancellation.
- Capture actual elapsed time and peak RAM/VRAM only when reliable instrumentation exists.

## 7. Limits and concurrency

M0/M1 establish safe limits from existing config and representative fixtures. Do not invent arbitrary universal face-count, RAM, VRAM, timeout or concurrency limits in the UI.

The backend must enforce:

- Maximum supported input file size and geometry complexity based on measured host limits.
- Bounded number of requested levels.
- Valid target ranges and finite numeric values.
- Operation timeout and cancellation behavior consistent with scheduler conventions.
- Bounded concurrent LOD jobs according to scheduler admission.
- Safe behavior for concurrent LOD jobs on the same source.
- Disk-space failure handling before or during staging.
- Per-operation output size bounds where the existing storage system supports them.

If resources are insufficient, return a clear queued/rejected/unavailable state; do not silently change settings or overwrite an existing artifact.

## 8. Security and validation

- Authenticate and authorize every new or reused API path.
- Resolve source asset and workspace ownership from SQLite.
- Validate file format, geometry values, size and settings on the backend.
- Normalize and constrain every storage path beneath the configured workspace root.
- Reject traversal, symlink escape and client-controlled path usage.
- Do not expose internal filesystem paths in client responses.
- Avoid leaking tracebacks, secrets or sensitive paths in UI errors/log output.
- Reuse existing rate-limit and request-size policies; do not create a parallel auth model.

## 9. Honest status rules

Execution, persistence, QA and overall production readiness are different facts.

- Processing complete is not the same as QA pass.
- QA pass for LOD does not mean collision, PBR, engine import or full game-ready checks passed.
- An unavailable or unrequested artifact is never represented as completed.
- A warning must be visible and cannot be displayed as a clean pass.
- A failed requested level makes the requested LOD operation fail unless the owner explicitly approves a partial-result contract later.
- Never synthesize `ready` or a game-ready URL from a generic output/source URL.

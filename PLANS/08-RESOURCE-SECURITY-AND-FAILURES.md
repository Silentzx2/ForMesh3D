# Resource, security, and failure policy

## Scheduler ownership

The existing scheduler/resource planner owns worker selection, CPU/GPU placement and admission, worker lifecycle, queue state and canonical Job ID, progress, cancellation, timeout, and terminal status. The LOD service must not override valid placement or create a second queue/resource manager.

## Resource preflight

Inspect source size, vertex/triangle count, scene/object count, texture references, and the chosen algorithm's expected working set before processing.

- Apply existing file/job limits where relevant.
- Estimate memory from the selected algorithm and representative measurements.
- Reject/defer work exceeding verified limits.
- Do not invent universal face-count, RAM, VRAM, timeout, or output-size limits in UI.
- Keep concurrency bounded by the scheduler.
- Avoid unnecessary geometry/texture copies.
- Release native geometry, buffers, and file handles on every terminal path.
- Keep heavy processing off the browser main thread.

A CPU-only algorithm still runs in the scheduler-managed lifecycle. A GPU path must document real memory/admission requirements. Never force CPU/GPU mode as a hidden fallback.

## Workspace and path safety

Resolve through authoritative SQLite and existing workspace helpers. Do not accept arbitrary caller-supplied filesystem paths. Verify workspace access and source lineage. Keep staging inside the canonical workspace root and scope it to the operation. Reject traversal, symlink substitution, unexpected sidecars, and unsupported archive/scene references using existing safety utilities. Never overwrite source or another operation's output. Do not expose absolute server paths in API errors/UI.

## Failure controls

Every long-running operation needs bounded timeout, cancellation and process termination appropriate to the selected library, operation-owned staging cleanup, structured non-secret logs, and clear terminal results for worker exit, serialization errors, invalid geometry, disk-full, process crash, or DB commit failure.

No bare catch/except that hides failure. No retry loop for deterministic invalid input. Retry is idempotent and operation-scoped.

## Atomicity and database failure

Do not expose files before validation and authoritative publication. If file publication succeeds but DB commit fails, use the repository's established rollback/reconciliation behavior. After DB commit, manifest projection must be recoverable and never become a second authority. Failed/cancelled operations must not leave discoverable LOD-ready/game-ready references. Never delete source during cleanup.

## Backend validation

Validate count/targets, profile, asset/workspace/operation identity, supported format/class, file size, geometry counts, finite numbers, indices, required attributes, caller access, and path containment. Never trust client filenames, paths, metrics, or completion flags. Do not store/return secrets in metadata.

## Observability

Capture actual stage duration, input/output size, before/after counts, measured deviation, warnings, and failure reason. Record peak RAM/VRAM only when actually measurable.

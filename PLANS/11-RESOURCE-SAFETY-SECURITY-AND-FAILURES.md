# Resource safety, security and failure modes

## CPU resource management

CoACD is native CPU geometry work. Measure host RSS/time on the target deployment. Do not borrow GPU VRAM estimates from ML models.

- Reuse scheduler/resource planner and worker capacity.
- Bound file size, triangle/component count, hull count, vertices, memory and operation duration based on target-host benchmarks.
- Prevent unbounded simultaneous native operations.
- Never run geometry work on the browser main thread.
- Use current worker supervision/timeouts.
- If native crashes or cannot be safely cancelled inside a shared worker, evaluate operation-owned subprocess isolation.

## Optional GPU backend

CuACD is research-only. If later promoted:
- verify driver and compute capability;
- check upstream SM/PTX support against target hardware;
- measure memory pool and concurrent contexts;
- scheduler owns device admission;
- release context/heap on success, fail and cancel;
- benchmark against CoACD QA on real project assets;
- include nondeterminism in regression tolerance.
A CPU machine must retain a supported CoACD path.

## Cancellation and timeout

A Python thread timeout does not stop native code. Cancellation requested is not Cancelled until worker confirms stop and cleanup. If no safe cancellation hook exists, isolate the operation in a disposable child process using existing process supervision or report delayed cancellation truthfully. Configure finite timeout from measurements. Worker kill/crash must update canonical job/operation status and release capacity.

## Security

- Reuse current auth and workspace authorization.
- Resolve source via SQLite and canonical path helper.
- Reject traversal, symlink escape, cross-workspace assets and client-supplied absolute paths.
- Validate format, file size, geometry counts and all method parameters.
- Prefer direct Python API to subprocess shell commands.
- If subprocess is needed, pass validated argv arrays and controlled paths; never concatenate shell strings with user input.
- Do not expose internal paths/tracebacks or secrets in user response/logs.
- Validate source ownership again before publication if operation can outlive asset changes.

## Error taxonomy

Use existing error response conventions for unsupported source, stale/missing asset, invalid geometry, missing dependency, resource capacity, native error, timeout/cancel, QA failure, serialization failure and persistence failure. Return safe actionable text and a diagnostic Job/Operation identity; detailed traceback stays server-side.

## Cleanup

Staging is operation-owned and under canonical workspace path. Clean only that exact path. Reconcile orphan staging against SQLite after worker restart. Preserve previous good artifacts. Release native/GPU resources, handles, files and DB sessions on every terminal path.

## M3/M8 exit

CPU path is bounded and works without GPU. Failure/cancel/timeout/retry/worker crash are truthful, clean and safe. Optional GPU mode remains disabled unless independently verified.

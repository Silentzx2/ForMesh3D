# Operation lifecycle and implicit state machines

Use one canonical source of truth per lifecycle. Do not create boolean clusters that permit impossible states.

## Reuse canonical backend states

Current DB/scheduler contracts define job states (queued, processing, completed, failed, cancelled), operation states (queued, processing, completed, failed, interrupted, cancelled) and persistence states (not_saved, saving, saved, save_failed). Map UI/progress to these states; do not add parallel collision status enums unless M0 proves the existing contract insufficient.

Transient stages (preflight, preparation, decomposition, QA, serialization, publishing) are progress metadata while the operation is processing, not new terminal states.

## Required state inventory

| Domain | Explicit states | Key guard |
|---|---|---|
| Source readiness | loading, empty, uploading, persisted_ready, unsupported, invalid | Submit only persisted valid source |
| Config | preset, custom, invalid | Preset is complete backend config |
| Submit lock | idle, acquired, accepted, released | Synchronous lock before first await |
| Operation | queued, processing, completed, failed, interrupted, cancelled | Backend/SQLite authoritative |
| Worker stage | preflight, preparing, decomposing/fitting, QA, serializing, publishing, terminal | Report only real stages |
| Cancellation | not_requested, requested, acknowledged, cleanup_complete | Do not claim cancelled before acknowledgement |
| Artifact publish | absent, previous_valid, staging, validated, published, publish_failed | Previous valid stays active until commit |
| Viewer | hidden, loading, visible, unavailable | Preview URL cannot replace source URL |
| Advanced flyout | closed, open, dirty, invalid, committing | Draft keyed to source/method/schema |
| Restore | restoring, ready, failed | Server state reconstructs UI |

Use a discriminated union/reducer or derived-state function. Avoid storing isLoading/isGenerating/isQueued/isFailed/isComplete/isCancelling/hasOutput as separate booleans when they describe one operation lifecycle.

## Submission and idempotency

- Acquire synchronous lock before the first await/render.
- Disable all submit paths while lock/active equivalent operation is held.
- Double click, Enter and repeated dispatch must produce at most one active operation for same source + normalized settings.
- Backend idempotency is required; UI-only lock is insufficient.
- Release lock on all resolved/rejected paths.
- Retry creates a new operation using existing parent lineage semantics.

## Source switch and stale responses

- Every request captures workspace, source asset, method and settings snapshot.
- Source switch invalidates relevant queries and aborts stale capability fetches.
- A queued/processing operation stays pinned to its original source; it must not use whichever asset is currently selected later.
- Completed result attaches to the captured source and refreshes the correct asset record.
- Do not auto-cancel a backend job on source switch unless product semantics explicitly require it.

## Cancellation and native code

CoACD may be a blocking native call without cooperative cancellation. A thread Event does not prove native code has stopped.

M0/M1 must inspect actual binding/GIL behavior, worker supervision and safe process termination. If the call cannot be interrupted safely, display Cancellation Requested until a safe stop is confirmed, or isolate it in an operation-owned child process using current supervision. Do not create a second daemon. Release resource ownership and cleanup staging before reporting Cancelled.

## Advanced draft state

- Local draft only for active editing; key by source + method + schema/preset revision.
- Keep typed draft stable during input; validate on commit/blur/submit.
- Flush valid pending debounce on blur and submit.
- Clear timers on unmount/source/method/preset switch.
- Late callbacks from source A must never write source B settings.
- Preset reset atomically replaces the entire config and draft.
- Close behavior must have deterministic dirty/invalid draft semantics.

## Restore and recovery

- On refresh/reopen, query server state for the selected source's active/latest operations.
- Recover status from DB/job records, not client memory.
- Handle session expiry, network loss, timeout, server restart, stale source and missing artifact without false success.
- Keep Job ID and Operation ID separate; job HUD uses canonical Job ID.

## Required race review

Double click, submit-before-capability, source switch during submit, stale fetch response, queue cancel, processing cancel, native timeout, worker crash, QA fail, publish fail, retry, refresh, two tabs, simultaneous users and source deletion.

## M3 exit

All transitions, triggers and guards are explicit; backend state stays canonical; duplicate submission and source-staleness races are handled; native cancellation behavior is honest and verified.

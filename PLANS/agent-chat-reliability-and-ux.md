# Agent Chat Reliability and Interaction Plan

**Status:** Implementation complete; repository CI and interactive visual verification are separate evidence gates.
**Baseline:** `dev` at `44a13158b19c821f71edcc7ef79250412e4ec323`.
**Commit rule:** This plan, implementation, and documentation are amended into one final commit.
**Scope:** Agent chat frontend/backend contracts and directly owned docs. MCP is excluded.
**Hard boundary:** Never introduce, mount, navigate to, or automatically open a 3D viewer/viewport inside Agent chat. Existing viewer navigation is permitted only on explicit user request.

## Product contract

Agent chat is conversational and workspace-aware. It gathers missing inputs, reuses verified workspace uploads, confirms consequential actions, and reports authoritative operation/job state. It must not imply completion while work is pending, failed, cancelled, or still persisting.

## Findings and acceptance criteria

| ID | Finding | Resolution | State |
|---|---|---|---|
| AC-01 | Incomplete `<agent-options>` markup discarded assistant response tail. | Preserve the full source text and show a plain-text fallback. | Complete |
| AC-02 | Failed/cancelled tool calls appeared complete. | Distinct activity markers, text, and terminal summaries. | Complete |
| AC-03 | Operation/job polling updated todos but left message tool calls pending. | Sync message state and todos from the same terminal callback; persist the updated conversation. | Complete |
| AC-04 | Activity could collapse while tools were pending. | Keep activity open while streaming/pending; keep failure/cancellation detail expanded. | Complete |
| AC-05 | Approval errors hid recovery and could cause unsafe replay. | Server status endpoint reads durable approval and invocation records; frontend reconciles and polls consumed approvals. No blind replay. | Complete |
| AC-06 | Option card could stay disabled after blocked/failed submission. | Await turn-lock acquisition and save outcome; restore selection on rejection; roll back unsent transcript changes. | Complete |
| AC-07 | Composer did not support paired references. | Support one image plus one mesh per turn, matching the backend's single image ID and single asset ID context fields. Extra same-kind files are not silently accepted; references must share one workspace. | Complete |
| AC-08 | No existing-upload picker in Agent composer. | Reuse authenticated `GET /api/v1/file-upload/list`, filter available workspace-owned files, and revalidate workspace identity before use. | Complete |
| AC-09 | Thinking, tool, operation, and terminal states were conflated. | Distinguish active, complete, failed, and cancelled activity; preserve operation/job result cards and authoritative status. | Complete |
| AC-10 | Approval, operation, job, and response transitions were disconnected. | Preserve invocation/operation/job IDs; reconcile approval status and poll until invocation is terminal; persist terminal message state. | Complete |
| AC-11 | Option selection state was local and not restored after reload. | Explicitly define unsubmitted selection as transient; after submit, the user choice is represented by a persisted user message. Failed submission stays retryable. | Complete |
| AC-12 | Workspace switches, attachment previews, and asset references could drift. | Bind image and mesh uploads to one workspace, reject cross-workspace pairs, persist attachment workspace identity, stop/fence active turns on chat/workspace switch, clear drafts, and revoke object URLs on remove/replacement/unmount. | Complete |

## Implementation record

### Conversation and options
- [x] Preserve malformed/incomplete option response text.
- [x] Make option submission await save and stream-lock acceptance.
- [x] Restore option card on rejection and prevent duplicate submission.
- [x] Roll back local transcript/todo changes when persistence or turn acquisition fails.
- [x] Preserve resend semantics and attachment metadata.

### Attachments and context
- [x] Support one image and one mesh together; keep the explicit API limit of one per kind.
- [x] Add existing workspace upload picker with availability and workspace checks.
- [x] Upload image and mesh into the same workspace; persist the workspace ID with the conversation.
- [x] Reject cross-workspace and unscoped multi-reference combinations.
- [x] Clear draft references, stop active streams, and fence late callbacks on conversation/workspace changes; revoke temporary object URLs.
- [x] Restore new attachment arrays and legacy single-attachment records.

### Approval and execution lifecycle
- [x] Add authenticated approval status reconciliation using durable invocation records.
- [x] Reconcile uncertain execute/deny responses before allowing another action.
- [x] Poll consumed approvals until invocation completion/failure; stop polling on terminal status.
- [x] Keep destructive approval fail-closed and single-use.
- [x] Synchronize operation/job terminal states into todos and persisted tool-call messages.
- [x] Replay cancelled tool-call state during conversation hydration.

### UX, accessibility, and scope
- [x] Show truthful active/complete/failed/cancelled activity states and summaries.
- [x] Keep failure/cancellation details expanded.
- [x] Add upload picker labels, pressed states, error/retry states, and visible upload progress.
- [x] Keep current Agent layout; no new dependency or parallel UI system.
- [x] Preserve the no-unsolicited-3D-viewer rule.

## Verification gates

- [ ] GitHub Actions frontend TypeScript workflow passes on the final amended commit.
- [ ] Backend import/route and database behavior verified in a runnable checkout.
- [ ] Browser verification: upload image+mesh into one workspace, existing-upload picker, cross-workspace rejection, remove/replacement/unmount cleanup, and workspace/chat switch.
- [ ] Browser verification: option submit failure/turn lock, approval pending/expired/denied/consumed/running/completed/failed, operation/job terminal updates, reload and resend.
- [ ] Keyboard/focus/screen-reader/contrast/narrow viewport/reduced-motion review.

No test files or test-only CI jobs were added, following the repository rules. This GitHub-only editing session cannot execute the local Bun toolchain or a browser; those checks must not be represented as passed until their actual results are available.

## Explicit non-goals

- No 3D viewer/viewport in Agent chat as an initiative.
- No MCP code, tools, auth, routes, proxy, or docs.
- No new dependencies, broad persona redesign, or unrelated workspace refactor.
- No optimistic success, invented progress, or blind retry of one-time destructive approvals.

## Change log

- 2026-12-22: Implemented AC-01 through AC-12 within the existing Agent UI/backend contracts. Static source review performed; CI and interactive runtime checks remain verification gates.


## Agent UX refinement — 2026-12-29

- [x] Add a unified execution timeline using only real message, plan, tool-call, operation, and job states. Do not invent QA or progress events.
- [x] Surface live workflow node completion/running/queued/failed counts on the existing Agent Workspace canvas.
- [x] Present operation/job output asset IDs and warnings as distinct artifact and warning sections.
- [x] Improve tool disclosure header wrapping for narrow chat widths while preserving keyboard-operable disclosure controls.
- [x] Remove the Workspace Assets resource-management drawer from Agent chat; keep the Agent Workspace focused on workflow composition and run state.
- [x] Exclude memory inspector and memory-management UI from this change.
- [ ] Run frontend typecheck and browser verification in a runnable checkout; this GitHub-only edit session cannot claim these checks passed.


### Workflow canvas execution flow — 2026-12-29

- [x] Animate only the edge entering a node whose latest backend attempt is running.
- [x] Highlight the active node and show its current execution label in the canvas status strip.
- [x] Distinguish completed and failed path segments; normalize pending/processing/success/interrupted statuses.
- [x] Select the latest per-node attempt by attempt_number so a retry does not leave an older terminal state visible.
- [x] Respect prefers-reduced-motion for animated edge flow and active-node pulse.
- [ ] Verify visual behavior in a running browser and run frontend typecheck; not executable from this GitHub-only edit session.

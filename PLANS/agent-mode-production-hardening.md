# Agent Mode Production Hardening Plan

> **Superseded:** Current Agent chat implementation and verification status are tracked in [Agent Chat Reliability and Interaction](./agent-chat-reliability-and-ux.md). Retain this file as the original production-hardening design record; do not use its unchecked items as the current task list.

> Scope: ForMesh3D Agent Mode only. The separate MCP service, MCP routes, MCP tools, MCP authentication, and MCP documentation are out of scope.
> Base: `dev` at `dc433db00927ad9ff38abf07440b3331da38fa34` (recheck the branch head before every write).
> Workflow: publish this plan first, implement and verify each item, then replace the plan-only commit with one amended final commit. Do not create intermediate implementation commits.

## 1. Product outcome

Agent Mode should behave as a reliable, guided assistant for 3D generation and workspace operations. It must gather missing inputs, discover existing uploads, ask for consequential choices, execute only validated actions, and report real progress and terminal outcomes.

Example conversation:
1. User: "I want a mesh."
2. If no usable image is known: ask the user to upload an image or provide an existing uploaded image file ID. Offer to list existing uploads when that is easier.
3. If an image is already attached or a valid image ID is in context: identify it and ask for confirmation only when identity or intent is ambiguous. Do not ask for an ID the Agent already has.
4. Ask only for choices that materially affect the requested result. Offer a compact, dynamic selection UI for relevant options such as retopology, LODs, collision, texture/bake options, or export target. Do not show unrelated options or force every user through an advanced questionnaire.
5. Summarize the selected generation plan and obtain confirmation before starting expensive or destructive work. Respect explicit user choices and do not silently enable optional processing.
6. Start the appropriate tool, track the returned operation/job using canonical identifiers, stream honest progress, and distinguish request accepted, queued/running, completed, failed, and cancelled.
7. On completion, report the actual output asset and available next actions. On failure/cancellation, preserve enough state to retry safely without duplicating work.

## 2. Engineering constraints

- Keep Agent Mode separate from MCP. Do not edit MCP code or contracts.
- Reuse existing workspace components, design tokens, icon system, upload picker, operation/job state, and API client. No parallel UI framework or new dependency.
- Keep changes small and focused. No broad refactor unless required to remove a proven correctness defect.
- SQLite remains authoritative for persisted workspace, asset, job, and operation state.
- Treat model output, tool arguments, IDs, and user-provided content as untrusted. Enforce authorization, validation, and destructive-action approval on the server.
- Keep API keys and provider credentials server-side. Do not log secrets or raw sensitive tool arguments.
- Preserve compatibility with existing Agent API clients unless a verified contract defect requires a coordinated change.
- Do not claim provider/GPU behavior is verified without a real provider and generation run.

## 3. Phase A — Baseline and contract map

- [x] Rechecked live `dev` HEAD at the plan commit; no competing branch update was observed.
- [x] Read repository instructions and the Agent-specific mistakes log; scope is Agent Mode only.
- [ ] Map every Agent API route, request/response schema, prompt builder, tool registry, executor, operation/job endpoint, conversation persistence path, frontend hook, panel, settings modal, and tool/todo renderer.
- [ ] For every registered Agent tool, compare the model schema, executor mapping, backend endpoint schema, permissions, response shape, and UI event handling.
- [ ] Identify existing upload, selection, dynamic option, todo, operation progress, cancellation, and reasoning-effort components before changing UI.
- [ ] Record which earlier audit observations are confirmed, disproved, or still require runtime evidence. Do not carry forward an assumption as a defect.

**Exit gate:** one authoritative tool/operation contract map and a list of evidence-backed defects, with MCP excluded.

## 4. Phase B — Production safety and state integrity (P0/P1)

- [~] Enforce workspace/asset scope at the Agent trust boundary: active-workspace asset validation, upload ownership checks, and job ownership checks are enforced. Full per-user ownership cannot be established because the current API authenticates with one shared API key and has no user/session identity model; do not claim multi-user isolation until that auth contract exists.
- [x] Enforce destructive-tool approval in the server execution path. Approval is persisted, bound to the exact tool/arguments/workspace/conversation/request, expires, and is atomically consumed once; replay and stale approval fail closed.
- [ ] Make context updates explicit: changing workspace clears incompatible active asset/image references; omitted fields and explicit null must have documented, tested semantics.
- [ ] Ensure stale asset/image IDs are revalidated against the active workspace before generation or processing.
- [x] Add durable at-most-once idempotency for mutating Agent tools using a stable per-user-message request ID and SQLite invocation records; scheduler operation creation retains its existing active-operation deduplication.
- [x] Separate tool invocation from operation/job state. Operation IDs and scheduler job IDs remain distinct; accepted operations are polled to terminal state.
- [x] Make cancellation truthful. Stop aborts the response stream and separately requests cancellation for known active operation/job IDs; UI reports cancellation only when the backend confirms it.
- [x] Make conversation state safe across API workers using SQLite conversation leases and rehydrating the latest persisted transcript before each turn.
- [x] Serialize saves in the frontend and use SQLite optimistic conversation versions; upsert, compact, delete, and turn execution use cross-worker leases.
- [x] Recursively validate nested object/array schemas, required keys, enums, patterns, numeric/string/item bounds, and reject unknown top-level properties by default.
- [ ] Verify endpoint configuration and health checks do not report a configured provider/model as reachable or loaded without evidence. Validate configurable endpoint destinations against SSRF/DNS-rebinding risks at connection time.

**Exit gate:** all feasible P0/P1 fixes are verified with existing non-test checks; blocked security controls remain explicitly listed, not represented as complete.

## 5. Phase C — Orchestration and API tool calling

- [ ] Use one shared turn/orchestration path for streaming and non-streaming requests, or prove with tests that any retained paths implement identical lifecycle and policy behavior.
- [ ] Redesign the system prompt around explicit intent classification, required-input discovery, tool selection, confirmation boundaries, and truthful reporting.
- [ ] Make tool availability dependency-aware. If the prompt requires model discovery/parameter lookup before generation, those prerequisite tools must actually be available for that turn. Avoid keyword-only filtering that hides required tools or misreads negation.
- [ ] Teach the Agent to ask for a missing image, offer existing uploads, and reuse an already-known valid image without asking the user to repeat its ID.
- [x] Build a structured dynamic option-selection UI. Prompt options are limited to tools attached for the current turn; the UI renders multi/single-select choices and submits explicit selected/unselected IDs.
- [x] Require model-level plan confirmation before expensive generation and server-enforced one-time approval for destructive tools.
- [x] Keep canonical tool result fields separate for invocation/call ID, operation ID, job ID, workspace/asset identity, summary, and error; operation IDs are never used as job IDs.
- [x] Add durable per-message idempotency for mutating tools; duplicate completed calls return the stored result, in-flight/uncertain retries fail closed, and scheduler operation creation retains active-operation dedupe.
- [ ] Keep prompt context within the provider's actual context limits; prefer provider-reported token usage/capability metadata when available over character-count estimates.
- [ ] Verify reasoning-effort options against the selected provider/model capabilities. Do not advertise unsupported controls as effective.
- [ ] Verify provider structured tool-call parsing, malformed arguments, multiple tool calls, tool errors, and streaming disconnect/reconnect behavior.

**Exit gate:** a plain-language generation request can complete the guided flow end-to-end using the actual API tool-calling contract; unavailable tools are never requested by the model.

## 6. Phase D — Frontend state, todos, progress, and visual UX

- [ ] Trace the complete UI lifecycle: user message → assistant clarification → option selection → confirmation → tool call → operation/job progress → completion/failure/cancellation → persisted conversation.
- [x] Keep the frontend turn mutex and add a SQLite cross-worker lease for backend turns, saves, compaction, deletion, and approval execution.
- [x] Prevent stale snapshots from overwriting newer versions with optimistic concurrency; serialize local saves and reject writes during an active cross-worker turn.
- [x] Update matching todos from tool results and terminal operation/job polling, including cancellation; pending approval remains in-progress.
- [ ] Distinguish assistant thinking, tool invocation, queued/running operation, and terminal operation states in the UI. Progress must come from real events/status, not invented percentages or activity text.
- [x] Stop now calls the canonical operation/job cancellation endpoint for known active work and reports only backend-confirmed cancellation.
- [x] Render dynamic option controls with existing project tokens/components; submitted option IDs are restricted to the current attached tool set by the prompt and actual tool registry.
- [ ] Ensure attachment previews, image IDs, workspace switches, and active asset selection cannot drift apart. Revoke temporary object URLs when no longer used.
- [ ] Make reasoning effort controls reflect provider capability and persist/submit the selected value consistently.
- [ ] Fix verified responsive, keyboard, focus, contrast, overflow, loading, empty, error, and disabled-state defects without changing the established desktop layout or creating a separate mobile UI.
- [ ] Check history navigation on narrow screens and ensure dialogs/flyouts have clear close/back behavior.
- [ ] Replace hardcoded visual values only where they demonstrably conflict with the project's current tokens; avoid cosmetic redesign.

**Exit gate:** no misleading completion/cancellation state; todo and progress reflect the same operation lifecycle as the backend; primary Agent flow works at desktop and narrow viewport sizes.

## 7. Phase E — Verification and regression

- [ ] Do not add test/spec files or test-only CI jobs: the current owner rule prohibits them. Use existing non-test static checks and inspect relevant GitHub Actions instead.
- [ ] Manually inspect the prompt/tool matrix for: "I want a mesh", image attached, existing upload ID, missing image, ambiguous image, negated destructive request, retopology requested, optional LOD/collision choices, and provider without reasoning support.
- [ ] Manually trace multiple tool calls, tool errors, provider timeout, malformed model output, SSE disconnect, retry, duplicate submit, refresh, and stale workspace context. Do not report these as runtime-tested.
- [ ] Run repository-required checks from `AGENTS.md` and current CI definitions. Follow current user bans and project test policy; do not add test files or dependencies if prohibited by current repository rules.
- [ ] Run the permitted type checks and static checks. Inspect exact exit codes and logs. Do not claim runtime, GPU generation, or provider integration passed unless actually run.
- [ ] Review the final diff for scope, secrets, debug output, stale comments, dead imports, API contract drift, and unintended MCP changes.
- [ ] Update only the owning Agent documentation and relevant plan status. Do not edit unrelated docs.

**Exit gate:** all allowed non-test checks pass; runtime/provider/GPU behavior that cannot be executed here is explicitly UNVERIFIED.

## Implementation notes (continued)

- [x] Tool argument validation now recursively enforces nested object/array types, required keys, enums, numeric/string bounds, patterns, and explicit additional-property rules in the registered schema.
- [x] Operation IDs are no longer populated from scheduler job IDs; Agent tool results poll the authoritative SQLite operation endpoint and update matching todos from terminal operation status.

## Implementation notes (2026-12-22 continuation)

- [x] Destructive approvals are stored in SQLite, bound to exact arguments and workspace, expire, and are atomically consumed once. The Agent UI restores pending approvals after conversation reload.
- [x] Mutating tool invocations use stable per-message request IDs and durable SQLite at-most-once records. Completed results are replayed; running or uncertain outcomes fail closed instead of launching duplicate work.
- [x] Cross-worker conversation leases cover streaming/non-streaming turns, compaction, deletion, upserts, and approval execution. Each turn reloads SQLite transcript state; optimistic versions reject stale conversation snapshots.
- [x] Upload deletion and job cancellation verify the target belongs to the active workspace before execution.
- [x] Dynamic structured option blocks render as selectable UI; selected/unselected choices are returned to the Agent before optional tools run.
- [x] Operation and generation-job polling update matching todos on terminal states. Stop now calls backend cancellation for known accepted operations/jobs and reports only confirmed cancellation.
- [ ] Provider connectivity, GPU generation, browser interaction, and visual responsive behavior remain UNVERIFIED because no live provider/GPU/browser run was available. Existing CI will be checked after the final commit.

## 8. Commit and branch procedure

1. Publish this plan as the first commit on `dev`, after confirming the exact expected HEAD.
2. Implement fixes in working changes without creating intermediate commits.
3. Before finalizing, re-fetch `dev` and ensure it still points to the plan commit. If another writer moved it, stop and reconcile; never overwrite unknown work.
4. Create the final tree and a replacement commit whose parent is the plan commit's parent, then update `dev` with an expected-SHA lease. This replaces the plan-only commit with one final amended commit containing the plan and implementation.
5. Verify the remote `dev` ref, final commit parent, changed-file list, and CI status. Report the final SHA and exact checks.
6. If the GitHub branch policy refuses the required history update, do not bypass protection or force-push. Stop and report the blocker; the one-commit amend requirement cannot be honestly claimed as complete.

## 9. Non-goals

- No MCP code, tools, auth, routes, proxy, or docs.
- No new provider, model, generation pipeline, or post-processing capability.
- No broad Agent persona redesign or decorative UI overhaul.
- No new dependencies without explicit approval.
- No production deployment or GPU-quality claims without an actual deployment/inference validation.

## 10. Completion report

For every item, record: status (DONE / PARTIAL / BLOCKED / UNVERIFIED), changed path(s), root cause, verification command/result, and remaining risk. Final report must include final branch SHA, proof that the plan and fixes are in the same final commit, and explicit confirmation that MCP was untouched.


## Implementation notes (2026-12-22)

- [x] Plan published first on `dev` as `3e2330d9a25d12dcadac2428156b307be6cd3050`.
- [x] Prompt tool inventory now derives from the exact per-turn tool schemas; generic mesh intent exposes upload/model discovery prerequisites.
- [x] Workspace context merge clears stale image/asset references on workspace switch and respects explicit null fields.
- [x] Agent conversation saves are serialized in the frontend; activity todos are deduplicated; failed tools have a distinct todo state.
- [x] Stopping an SSE response now separately requests backend cancellation for known operation/job IDs and reports only confirmed cancellation.
- [x] SSE EOF without a terminal `done` event is treated as interrupted/error, not success.
- [x] Reasoning-effort controls are hidden until the selected provider returns its actual supported effort options; stale provider options are cleared while capability data reloads.
- [x] Agent asset operations now validate supplied asset IDs against the active workspace; image/mesh upload IDs are checked for file type and workspace, and upload discovery requires and filters by the active workspace.
- [x] Server-enforced destructive confirmation, durable cross-worker idempotency/conversation coordination, authoritative operation/job polling, and dynamic selectable option UI are implemented in the continuation commit. Runtime/provider/GPU behavior remains unverified.

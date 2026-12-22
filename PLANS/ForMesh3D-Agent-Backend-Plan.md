> **Superseded (2026-12-22):** The local llama.cpp runtime described in this historical plan was removed. The shipped Agent uses a hosted OpenAI-compatible HTTPS API only, with model/context metadata resolved from the provider and configuration persisted in SQLite `agent_settings`. See `Docs/ARCHITECTURE.md`, `Docs/api-documentation.md`, and `Docs/DECISIONS.md` for the current contract.

# ForMesh3D Agent Backend Implementation Plan

**Status:** Proposed implementation plan  
**Scope:** Backend-only implementation. The Studio UI is out of scope except for the final API integration contract.  
**Target:** Current `dev` branch  
**Model baseline:** Qwen3-0.6B-Instruct, GGUF Q4_K_M  
**Runtime:** Native host process using `llama.cpp` server; no Docker  
**Public API:** One endpoint, `POST /api/v1/agent/chat`  
**Idle unload:** 300 seconds (5 minutes)

> This is an implementation contract, not a claim that the feature is already implemented. Before coding, re-check the live `dev` tree, read the complete `AGENTS.md` and `Docs/MISTAKES.md`, inspect existing download/setup/process-management utilities, and establish the working-tree baseline.

---

## 1. Product contract

The Agent is a conversational orchestrator for existing ForMesh3D capabilities. It does not generate or process meshes itself. It interprets the user's request, selects from registered Agent actions, executes approved actions through existing backend services, and explains results.

### Required behavior

1. The Studio sends chat messages to one public FastAPI endpoint:
   - `POST /api/v1/agent/chat`
2. The first valid chat request starts the isolated inference runtime if it is not running.
3. The model is loaded lazily. Do not load it during normal FastAPI startup.
4. Concurrent chat requests share one managed model runtime; they must not start duplicate model processes.
5. The model is unloaded after 300 seconds of true inactivity.
6. Active generations and tool-execution cycles prevent idle unload.
7. The model runtime runs natively on the host, outside Docker.
8. FastAPI remains the trusted gateway. The browser never connects directly to the model server.
9. The Agent uses ForMesh3D's own typed action/tool registry. This is not an MCP implementation and must not add MCP as an Agent dependency.
10. Existing domain services, workspace persistence, operation lifecycle, and scheduler APIs remain authoritative.

### Non-goals

- No new mesh-generation pipeline.
- No duplicate implementations of existing workspace, job, asset, or mesh operations.
- No direct browser-to-llama-server requests.
- No public model-server port.
- No model load during application startup.
- No separate Agent GPU allocator that bypasses the ForMesh3D scheduler.

---

## 2. Architecture

```text
Next.js Studio
      |
      | POST /api/v1/agent/chat
      v
FastAPI Agent Router
      |
      +--> Existing API authentication / request validation
      |
      v
Agent Orchestrator
      |
      +--> Conversation / prompt assembly
      |
      +--> Typed Agent Tool Registry
      |          |
      |          v
      |     Tool Executor
      |          |
      |          v
      |     Existing ForMesh3D services and APIs
      |
      v
Inference Client
      |
      | private loopback transport or Unix socket
      v
Agent Runtime Supervisor
      |
      +--> lazy start / health / timeout / restart
      +--> active-request accounting
      +--> 300-second idle timer
      +--> graceful unload and process cleanup
      |
      v
Native llama.cpp server process
      |
      v
Qwen3-0.6B Q4_K_M GGUF
```

### Isolation boundary

The Agent runtime is a separately supervised host process. It has its own process identity, logs, model directory, configuration, health checks, and shutdown path. It must not be imported into the FastAPI process as a long-lived GPU model object.

FastAPI communicates with the runtime over a private local transport. Prefer a Unix domain socket if supported cleanly by the selected runtime/client; otherwise use loopback only, with no public bind and with a private per-process credential where practical. The exact transport must be verified against the pinned llama.cpp build.

The inference server must not be exposed through Next.js, reverse-proxy public routes, or host-wide network binding.

### GPU ownership

ForMesh3D's scheduler is the authority for GPU admission, placement, VRAM accounting, and workload coordination. The Agent runtime must request/obtain an explicit resource grant before loading onto GPU. It must release that grant after unload.

If the scheduler cannot safely grant the required memory while a 3D workload is active, the Agent must wait, return a clear busy/retry response, or use an explicitly configured CPU mode. It must not silently seize VRAM.

The initial implementation must inspect the existing scheduler interfaces and resource model before choosing the exact grant/release integration. Do not invent a parallel VRAM reservation system.

---

## 3. Proposed backend layout

Final paths must be reconciled with current repository conventions before implementation.

```text
backend/
├── api/
│   └── routers/
│       └── agent.py                  # The single public chat route
│
├── services/
│   └── agent/
│       ├── __init__.py
│       ├── orchestrator.py           # Model/tool loop and response assembly
│       ├── inference_client.py       # Private runtime client
│       ├── runtime_manager.py        # Lazy start, readiness, unload lifecycle
│       ├── runtime_process.py        # Spawn, signal, wait, process identity
│       ├── tool_registry.py          # Typed allowlisted action definitions
│       ├── tool_executor.py          # Validate, authorize, dispatch actions
│       ├── prompt_manager.py         # System prompt and compact context
│       ├── conversation_manager.py   # Bounded conversation context
│       ├── schemas.py                # Pydantic request/response models
│       └── exceptions.py             # Explicit Agent/runtime error types
│
├── config/
│   └── agent.yaml                    # Runtime/model/context/idle configuration
│
└── ...                               # Reuse existing config, storage and scheduler
```

Host-managed runtime assets, not Python source:

```text
<configured-agent-runtime-root>/
├── bin/
│   └── llama-server
├── models/
│   └── qwen3-0.6b-q4_k_m.gguf
├── downloads/
│   └── partial and temporary download files
├── logs/
│   └── inference.log
└── state/
    └── runtime metadata / verified manifest
```

The runtime root must be configurable and must not be hardcoded to a developer's home directory. Model binaries and weights must not be committed to Git.

---

## 4. API contract

### Public route

`POST /api/v1/agent/chat`

This is the only Agent route the Studio needs for normal chat. Do not expose separate public load, unload, status, model-download, or tool-execution routes in the first implementation.

### Request shape (proposed)

```json
{
  "message": "Generate a low-poly version of the selected mesh",
  "conversation_id": "optional-stable-id",
  "workspace_id": "optional-workspace-id",
  "context": {
    "active_asset_id": "optional-asset-id",
    "active_tool": "optional-tool-id"
  }
}
```

The server must validate workspace and asset ownership from authoritative backend records. Never trust browser-supplied filesystem paths, tool names, permissions, or claims that an asset belongs to a workspace.

### Response shape (proposed)

```json
{
  "conversation_id": "stable-id",
  "message": "I started the LOD operation.",
  "state": "completed",
  "tool_calls": [
    {
      "tool": "existing_registered_action",
      "status": "completed",
      "operation_id": "backend-operation-id"
    }
  ]
}
```

The exact schema must be finalized against current frontend API conventions and existing operation/job response types.

### Streaming decision

Keep the route count at one. The implementation may support streaming responses from this same endpoint if the existing frontend/API transport supports it safely. Streaming is not a second endpoint. If streaming adds substantial complexity, ship a bounded JSON response first and preserve a compatible path to streaming later.

### Authentication and request protection

- Reuse the existing FastAPI authentication dependency and same-origin proxy pattern.
- Do not add a second unrelated Agent secret if the existing API security model already covers the route.
- Apply request-size limits, input validation, rate limiting, and bounded conversation history.
- Enforce configured CORS/origin policy; Origin is not authentication.
- Never return internal runtime URLs, local paths, process arguments, environment secrets, or raw stack traces.
- Keep the inference listener private to the host.
- Tool authorization must be checked server-side for every invocation.

---

## 5. Runtime lifecycle and 5-minute idle unload

The runtime manager must implement an explicit state machine.

```text
UNLOADED
   |
   | first valid chat request
   v
STARTING
   |
   | process ready + model loaded
   v
READY
   |
   | request / tool cycle
   v
BUSY
   |
   | all active work complete
   v
READY
   |
   | 300 seconds with no active work
   v
STOPPING
   |
   | graceful exit / process reaped
   v
UNLOADED
```

Failure transitions:

```text
STARTING -- startup timeout/crash --> FAILED
READY/BUSY -- process exits unexpectedly --> FAILED
STOPPING -- grace timeout --> force terminate owned process --> UNLOADED or FAILED
FAILED -- explicit next request / controlled recovery --> STARTING
```

### Race and concurrency requirements

- Use one process-wide runtime manager per FastAPI deployment instance, with an inter-process lock if the deployment can run multiple API workers.
- Prevent duplicate starts when simultaneous first requests arrive.
- Track active inference requests and the complete model/tool cycle, not just the HTTP generation call.
- Cancel or invalidate the pending idle-unload task whenever new work begins.
- An unload is allowed only when the active-work count is zero and the idle deadline has elapsed.
- Use a monotonic clock for idle duration.
- Use a generation/epoch token or equivalent guard so a stale idle task cannot terminate a newly restarted runtime.
- Never unload while a tool cycle still needs another model turn.
- Apply bounded startup, inference, graceful-shutdown, and forced-shutdown timeouts.
- Reap child processes and verify that the exact owned process exited. Do not use broad `pkill -f` patterns.
- On API shutdown, stop accepting new Agent work and gracefully stop only the Agent runtime owned by that supervisor. Do not kill unrelated model or scheduler processes.

### Meaning of idle

The 300-second timer begins only after the full chat turn is finished: inference, tool execution, tool-result follow-up, and final response assembly. A long-running tool operation that has already been submitted to the existing scheduler does not necessarily need the LLM resident while it runs; the orchestrator should retain the conversation state and only keep the model loaded while another model turn is actively required.

---

## 6. Model and runtime installation

### Initial model baseline

- Model: Qwen3-0.6B-Instruct GGUF.
- Quantization: Q4_K_M.
- Context: start at 8,192 tokens.
- Thinking: disabled for normal tool-oriented chat.
- Runtime: pinned llama.cpp build with verified chat-template and tool-call support.
- GPU layers: configurable, not hardcoded as universally safe.
- KV cache type, batch size, micro-batch size, and thread count: configurable and benchmarked on supported hardware.

The 8K context budget includes system prompt, tool schemas, conversation history, user input, model output, and tool results. Send only relevant tool definitions and compact workspace state for each turn.

### Download manager requirements

Implement or reuse one backend-owned download mechanism for the model and runtime binary:

1. Resolve a pinned source and immutable revision/release asset.
2. Download to a temporary `.part` file.
3. Support resumable downloads only when the server's range/ETag behavior is verified.
4. Verify expected SHA-256 before promotion.
5. Atomically rename the verified file into its final location.
6. Reject truncated, empty, unexpected, or checksum-mismatched files.
7. Use explicit connect/read timeouts and bounded retries with backoff.
8. Avoid concurrent duplicate downloads using a lock.
9. Preserve the last known-good runtime/model when an update fails.
10. Never execute a downloaded binary before verification.
11. Do not log access tokens or authenticated download URLs.
12. Expose progress through setup logs; do not create a second public download API for the Studio.

Do not assume a checksum exists for every upstream asset. If the upstream does not publish a trusted checksum, pin the exact artifact and record a locally computed digest in the install manifest, while clearly distinguishing this from upstream-authenticated integrity.

### Setup integration

Extend the existing setup workflow only after inspecting its current dependency and environment-manager behavior.

Proposed setup responsibilities:

- Detect supported host OS/architecture.
- Check available disk space before downloading the GGUF and runtime.
- Install or provision the pinned native `llama-server` binary.
- Download and verify the configured GGUF.
- Write a runtime manifest containing versions, source revision, artifact names, and SHA-256 values.
- Create model/runtime/log/state directories with restrictive permissions.
- Validate that the binary starts and reports a healthy runtime without loading the model permanently.
- Validate configured GPU visibility and runtime compatibility.
- Print actionable errors and a clear setup summary.

Do not add the inference runtime to Docker images or Docker Compose. Do not make normal application startup download multi-hundred-megabyte assets silently.

### Dependency approval gate

The repository's `AGENTS.md` requires explicit owner approval before adding, installing, upgrading, or removing dependencies or changing manifests/lockfiles. Therefore:

- First audit whether the current codebase already has a suitable HTTP client, process utility, download helper, and configuration pattern.
- Prefer existing dependencies and standard-library process management where adequate.
- If a new Python package, native runtime dependency, or package-manifest change is required, present the reason and exact proposed change for approval before implementation.
- Pin the selected llama.cpp release/commit and verify its actual CLI flags and tool-call template support. Do not rely on unverified command examples.

---

## 7. Agent orchestration and tool execution

### Model interaction loop

1. Validate request and resolve authoritative workspace/asset context.
2. Ensure the runtime is ready, obtaining scheduler resource admission first if GPU loading is requested.
3. Assemble system prompt, compact conversation history, and only relevant tool schemas.
4. Request a model completion with tool calling enabled.
5. If the model returns a tool call:
   - Parse structured arguments.
   - Validate the tool name against the allowlist.
   - Validate arguments against the registered schema.
   - Check workspace ownership and authorization.
   - Execute through the existing backend service/API boundary.
   - Return a compact, typed result to the model.
6. Repeat within a strict maximum tool-round limit.
7. Produce the final user-facing response.
8. Persist conversation state only through the selected persistence policy.
9. Release active-work accounting and begin the 300-second idle timer.

### Tool registry rules

- The registry is code-owned and allowlisted. The model cannot create or register tools.
- Tool definitions must describe real existing backend capabilities.
- Use existing service functions and route contracts; do not duplicate business logic.
- Do not expose arbitrary Python execution, shell commands, SQL, filesystem paths, or generic HTTP fetch tools.
- Separate read-only actions from mutating actions.
- Require explicit confirmation for destructive or irreversible actions unless the existing product flow already provides an approved confirmation mechanism.
- Make mutating actions idempotent where possible, or use operation/request IDs to prevent duplicate submissions.
- Bound tool output size and redact secrets/internal paths before returning results to the model.
- Treat model-produced tool arguments as untrusted input.

### Conversation context

- Define a maximum history/token budget.
- Summarize or trim old turns deterministically.
- Never send the full workspace database, all assets, or every tool schema by default.
- Resolve active workspace and selected asset from server-side state when possible.
- Do not assume a conversation ID grants access to a workspace.

---

## 8. Configuration

Proposed `backend/config/agent.yaml`:

```yaml
agent:
  enabled: true

  runtime:
    backend: llama_cpp
    host: 127.0.0.1
    port: 0                 # Runtime manager selects/reserves a private port if TCP is used.
    startup_timeout_seconds: 120
    shutdown_timeout_seconds: 15
    request_timeout_seconds: 120

  model:
    id: qwen3-0.6b-instruct
    file: qwen3-0.6b-q4_k_m.gguf
    context_size: 8192
    gpu_layers: auto
    thinking: false

  lifecycle:
    lazy_load: true
    idle_unload_seconds: 300
    max_parallel_requests: 1
    max_tool_rounds: 5

  resources:
    device: auto
    require_scheduler_admission: true
    cpu_fallback: false

  conversation:
    max_history_tokens: 4096
    max_tool_result_bytes: 16384
```

This is a proposed schema. Validate it against the repository's existing YAML/config conventions before implementation. `port: 0` is only valid if the selected transport/runtime supports safe dynamic port allocation; otherwise use a private Unix socket or a securely allocated loopback port.

---

## 9. Logging and observability

Record structured lifecycle events:

- runtime start requested / start succeeded / start failed
- model load duration
- runtime ready / busy / idle
- idle unload scheduled / cancelled / completed
- process exit code and restart reason
- scheduler resource grant / denial / release
- inference latency and token counts when available
- tool name, duration, outcome, and operation ID

Never log full prompts by default, secrets, bearer tokens, raw user files, or unredacted tool payloads.

Expose operational details through existing server logs and internal diagnostics. The initial UI contract does not require a separate Agent status endpoint.

---

## 10. Phased implementation

### Phase 0 — Repository audit and design lock

**Goal:** Confirm the actual integration points before writing code.

Tasks:
- Read complete `AGENTS.md` and `Docs/MISTAKES.md`.
- Inspect both FastAPI entrypoints and router registration.
- Inspect authentication dependencies, same-origin frontend proxy, rate limiter, and API response conventions.
- Inspect scheduler resource admission, GPU accounting, and multi-worker behavior.
- Inspect setup/start/stop scripts, environment manager, logging, PID/process supervision, and existing download/checksum helpers.
- Search for existing agent/chat/action registries and avoid duplicating them.
- Confirm whether single-worker and multi-worker modes can both support one shared runtime supervisor.
- Produce a final path map and dependency approval request, if needed.

**Exit gate:** No unresolved ownership conflict for GPU admission, process supervision, authentication, or setup integration.

### Phase 1 — Runtime provisioning and download manager

**Goal:** Install the native runtime and model safely.

Tasks:
- Pin llama.cpp source/release and supported host architecture.
- Verify the selected build's actual CLI flags, chat template, and tool-call support.
- Implement/reuse atomic, checksum-verified downloads.
- Install the binary and GGUF outside Docker.
- Add configuration and runtime manifest.
- Add setup validation and clear failure diagnostics.
- Keep existing runtime/model intact if an update fails.

**Exit gate:** Setup can install/verify assets reproducibly; no model is loaded as a side effect of normal FastAPI startup.

### Phase 2 — Isolated runtime supervisor

**Goal:** Manage the native inference process safely.

Tasks:
- Implement process start/health/stop with exact PID ownership.
- Add lazy loading and duplicate-start protection.
- Add bounded startup/shutdown timeouts and crash handling.
- Add active-request accounting and race-safe 300-second idle unload.
- Integrate scheduler admission/release before GPU model load.
- Keep the runtime listener private.
- Support both API deployment modes without duplicate runtime processes.

**Exit gate:** Concurrent first requests start one runtime; idle unload happens only after 300 seconds with no active Agent work; no unrelated process is terminated.

### Phase 3 — Inference client and Agent orchestration

**Goal:** Produce reliable chat and structured tool calls.

Tasks:
- Implement the private inference client.
- Implement compact prompt and conversation assembly.
- Register typed, allowlisted ForMesh3D actions.
- Implement schema validation, authorization, execution, and tool-result feedback.
- Add bounded tool rounds and context budgets.
- Reuse existing backend services and operation IDs.
- Add explicit handling for invalid tool calls, timeouts, unavailable runtime, and scheduler denial.

**Exit gate:** A chat request can call a safe read-only tool and a safe mutating tool in a controlled test environment, then return a grounded final response.

### Phase 4 — Single FastAPI endpoint and security

**Goal:** Make the Agent consumable by the Studio through one route.

Tasks:
- Add `POST /api/v1/agent/chat`.
- Reuse current auth, validation, rate-limit, and same-origin proxy patterns.
- Validate workspace/asset ownership server-side.
- Add request size, timeout, and history limits.
- Keep runtime transport private and credentials server-side.
- Ensure errors do not expose local paths, command lines, secrets, or stack traces.
- Keep all model management and tool execution routes private/internal.

**Exit gate:** The Studio can send one chat request and receive a response/tool result through the single endpoint; direct browser access to the inference process is impossible.

### Phase 5 — Setup/start/stop integration and recovery

**Goal:** Make the feature operational as part of ForMesh3D.

Tasks:
- Integrate optional Agent runtime installation into the existing setup flow.
- Add explicit configuration for enabling/disabling Agent support.
- Ensure normal `start.sh` does not eagerly load the model.
- Ensure `stop.sh` stops only the Agent process owned by the project supervisor.
- Handle API restart while the runtime is alive, stale PID files, process crashes, partial downloads, and missing weights.
- Document manual install/update/recovery commands.
- Keep Docker startup behavior unchanged.

**Exit gate:** Clean start/stop/restart cycles work in both supported backend runtime modes; no orphaned Agent process remains.

### Phase 6 — Verification and handoff

**Goal:** Verify correctness, resource safety, and UI integration readiness.

Required checks:
- Python import/compile checks from the backend working directory.
- Route registration and generated OpenAPI verification.
- Authentication and unauthorized-request checks.
- Tool schema and authorization checks.
- Simultaneous first-request test.
- Active-request versus idle-unload race test.
- Exactly-300-second idle unload test using a controllable clock or isolated lifecycle test.
- Startup timeout, process crash, missing model, corrupt model, checksum mismatch, and failed-download tests.
- Scheduler denial while a 3D workload is active.
- GPU load/unload verification on actual supported hardware.
- Single-worker and multi-worker lifecycle verification.
- Verify `stop.sh` does not terminate unrelated processes.
- Verify no runtime/model artifacts are committed.

**Exit gate:** Report exact commands and outcomes. CPU-only checks do not certify GPU memory behavior or inference performance.

---

## 11. Acceptance criteria

The backend is ready for UI integration only when all are true:

- [ ] One public Agent route: `POST /api/v1/agent/chat`.
- [ ] UI never connects directly to llama.cpp.
- [ ] Native host runtime; no Docker dependency.
- [ ] First chat lazily starts and loads the model.
- [ ] Concurrent requests cannot spawn duplicate runtime processes.
- [ ] Model unloads after 300 seconds of true inactivity.
- [ ] Active model/tool turns cannot be interrupted by idle unload.
- [ ] Scheduler remains the authority for GPU admission and resource placement.
- [ ] Model/runtime downloads are pinned, atomic, and integrity-checked.
- [ ] Setup handles missing runtime/weights with actionable errors.
- [ ] Tool calls are allowlisted, schema-validated, authorized, and bounded.
- [ ] Existing ForMesh3D services and persistence remain authoritative.
- [ ] Runtime logs and process cleanup are isolated from unrelated services.
- [ ] Single-worker and multi-worker deployment behavior is verified.
- [ ] OpenAPI, security, lifecycle, and failure-path checks pass.

---

## 12. Risks and decisions to resolve during Phase 0

| Risk | Required control |
|---|---|
| Scheduler and Agent both allocate GPU memory | Scheduler-owned admission grant before model load; no independent allocator. |
| Multiple FastAPI workers start duplicate model servers | One shared supervisor/lock across the deployment. |
| Idle timer races with a new request | Active-work counter plus generation/epoch guard and monotonic clock. |
| Tool call repeats a mutating operation | Idempotency/request IDs and operation lifecycle reuse. |
| Model downloads are corrupt or interrupted | Temporary file, checksum verification, atomic promotion. |
| Runtime binary is incompatible with host | Pinned architecture/build and setup-time health check. |
| Context overflow from tool definitions | Relevant-tool filtering and explicit token budgets. |
| Model hallucinates action names or arguments | Strict allowlist and Pydantic/schema validation. |
| Existing app shutdown kills unrelated processes | Exact process ownership; no broad process-name killing. |
| New dependencies violate project policy | Audit first; obtain explicit approval before dependency changes. |

### Decisions intentionally not hardcoded yet

- Exact scheduler API for reserving/releasing Agent VRAM.
- Exact llama.cpp release/commit and host binary artifact.
- Exact private transport (Unix socket versus loopback).
- Whether the current multi-worker topology requires a dedicated shared supervisor process.
- Whether the final single endpoint streams or returns a bounded JSON response.
- Exact model download URL and trusted checksum source.

These must be verified in the repository and against upstream runtime artifacts during Phase 0/1. Do not guess them during implementation.

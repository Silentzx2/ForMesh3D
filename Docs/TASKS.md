# ForMesh3D MCP Server — Python / FastMCP Implementation Handoff

> **Document type:** Detailed execution plan for a new implementation agent  
> **Project:** `Silentzx2/ForMesh3D`  
> **Intended branch:** `dev` (user-approved integration target; the MCP implementation is maintained here)  
> **Status:** Source-level audit fixes are included in the amended `dev` commit; automated CI, MCP client interoperability, clean Docker build, and GPU/backend runtime checks remain unverified until their documented checks pass.  
> **Last prepared:** 2026-12-08  
> **Primary implementation directory:** `mcp/formesh-mcp/`

---

## Current implementation record — 2026-12-08

- Phase 0 source audit completed against the then-current `dev` baseline; the user directed implementation to continue.
- Commit 1: Python 3.10 FastMCP 3.4.13 skeleton, simple personal Bearer-token verifier, environment validation and dependency declarations.
- Commit 2: allowlisted discovery, workspace/job status, workflow validation/run/cancel and bounded asset tools.
- Commit 3: process lifecycle hooks, same-container Compose/Docker exposure, header connection guide and documentation synchronization.
- Commit 4 (current `dev`): header Generate/Copy/Rotate, atomic mode-0600 `.env` persistence, immediate verifier reload, and 404 masking for missing/invalid MCP credentials.
- Explicitly deferred: direct image-to-3D submission and direct mesh mutation until idempotency is verified; large-file signed handoff; browser viewport snapshot.
- Not yet verified in the project runtime: package resolution, test suite, client interoperability, clean Docker build, start/stop/restart behavior and GPU/backend regression tests. Do not mark the service production-ready based only on source review.


## Current implementation overrides — 2026-12-08

The following decisions supersede older proposal/acceptance statements elsewhere in this handoff where they conflict:

- `FORMESH_MCP_ENABLED=false` is an **access lock**, not a process-stop flag. The supervised MCP listener starts in locked mode so an unauthenticated request to `/mcp` receives HTTP 404. Generate Token writes `true` and the new token; disabling it rejects all callers while leaving the small listener available to return 404.
- The header MCP card generates or rotates one 256-bit personal Bearer token. Plaintext is returned only by the mutation response and cleared when the dialog closes; status never returns it. The MCP verifier reads root `.env` for every auth check so the previous token stops working on the next request.
- This personal-use deployment intentionally has no user-login system. The token-manager endpoint's same-origin checks are CSRF mitigation, not authentication; anyone who can reach the ForMesh3D UI can rotate the token. Keep the web UI private. This is not a public multi-user deployment design.
- CI on the parent `dev` commit already failed the two `safe_error` redaction assertions in `mcp/formesh-mcp/tests/test_discovery.py`; those failures are baseline issues and are not caused by token management. The changed token/auth tests must still pass on the final commit.

## 0. How the next agent must use this document

This file is the implementation handoff and scope reference for the ForMesh3D MCP Server. Read it completely before changing the repository.

The first action is a repository audit. Do not immediately start writing the server, install dependencies, edit Docker configuration, or change the frontend.

The agent must:

1. Read the repository's current `AGENTS.md`, `Docs/MISTAKES.md`, architecture/product/API/design documentation, current task list, and relevant changelog.
2. Verify the current `dev` branch, commit SHA, working tree state, package/dependency management, Docker configuration, and process lifecycle.
3. Compare the actual implementation with the historical findings recorded in this document. Treat old route names, paths, security observations, process scripts, and commit hashes as audit leads—not as guaranteed current truth.
4. Produce the Phase 0 audit report and capability matrix before implementation.
5. Preserve all existing user work, permanent engineering rules, active tasks, backend behavior, and GPU pipeline behavior.
6. Implement only the approved scope, in the stated phases, with evidence from tests and source inspection.
7. Report exactly what was changed, tested, not tested, and left unresolved. Never mark an unverified feature as complete.

Do not ask the user to re-decide the architecture choices explicitly settled in Section 2. Ask only about decisions that remain open after the audit and have a real implementation impact.

## 1. Product goal

Build a secure remote MCP Server that lets an MCP-compatible AI client operate a user's self-hosted ForMesh3D instance through a controlled, typed tool interface.

The agent should be able to discover available ForMesh3D capabilities, inspect models and their supported parameters, submit supported 3D operations, check job progress, manage workspaces and assets, run supported workflows, retrieve outputs, and inspect bounded diagnostics.

The MCP Server is an integration/control layer. It is not a second ForMesh3D backend, a model runner, a scheduler, a database, or a replacement for the existing UI/API.

### 1.1 Intended user outcome

A user connects an existing MCP-capable AI application to their ForMesh3D server. The AI client can then discover and call the tools exposed by ForMesh3D, subject to authentication, tool permissions, input validation, workspace ownership, and backend availability.

Example user intent:

- “Show me the models currently available and which ones are ready.”
- “Generate a 3D model from this supported image in my selected workspace.”
- “Check whether that generation job has finished.”
- “Show the assets created by that operation.”
- “Run the retopology or UV operation on this existing asset.”
- “Show the workflow definitions and run this validated workflow.”
- “Explain why the last operation failed using the relevant bounded logs.”

These are product examples, not proof that every operation or input format is currently supported. Phase 0 must verify each operation against the live repository contracts.

## 2. Confirmed architecture and product decisions

The following decisions were explicitly selected by the user and are authoritative unless the user changes them later.

### 2.1 Implementation language and framework

- Implement the MCP Server in **Python**.
- Use **FastMCP** as the MCP framework.
- Do not hand-implement the MCP protocol when FastMCP provides the required supported capability.
- Verify the currently supported FastMCP release, its Python compatibility, protocol compatibility, authentication capabilities, and dependency graph before pinning or installing it.
- Do not copy examples blindly. FastMCP APIs and major versions may change; implementation must target the version actually selected after the dependency audit.

### 2.2 Shared Python environment

- The MCP Server uses the **existing ForMesh3D backend Python environment**.
- Do not create a separate virtual environment for MCP.
- Do not add a second Python installation or a parallel environment manager only for MCP.
- The MCP process is a separate process, but it runs with the same Python interpreter/environment used by the backend.
- The exact package/dependency manifest to update must be determined during Phase 0 by inspecting the repository's current package-management convention.
- Keep the FastMCP dependency footprint minimal. Do not upgrade unrelated backend, CUDA, PyTorch, model, or GPU dependencies just to make FastMCP install.
- Resolve dependency conflicts before implementation. If the selected FastMCP release conflicts with the existing environment, stop and document the conflict and viable options; do not silently upgrade or downgrade core runtime packages.

### 2.3 Same Docker container

- MCP runs **inside the existing ForMesh3D Docker container**.
- Do not create a second MCP-only Docker container.
- Do not add a separate MCP Compose service that creates another container unless the user explicitly changes this decision.
- The existing image/build remains the deployment unit. MCP-specific source and configuration live in the MCP directory, and only the minimum necessary references are added to existing Docker/startup configuration.
- Same container does not mean the same process. MCP must be a separately supervised process with its own listener, health state, logs, and lifecycle.

### 2.4 Process isolation and independent lifecycle

The MCP Server must be independently manageable without stopping or restarting the FastAPI backend.

Required behavior:

- MCP can be enabled or disabled independently.
- MCP can be started, stopped, restarted, and health-checked independently.
- FastAPI can continue running when MCP is stopped or disabled.
- MCP failure must not crash FastAPI, the scheduler, workers, or the frontend.
- MCP must not start once per FastAPI worker or be launched from a FastAPI lifespan hook that executes in every worker.
- Existing deployment/process management must supervise the MCP child process safely. Do not invent a second competing process supervisor without auditing the existing scripts first.
- If MCP is disabled, the app must start normally and no MCP listener should be created.

### 2.5 Required directory location

All MCP-owned implementation files must be grouped under:

```text
mcp/formesh-mcp/
```

This includes the MCP Python package, MCP-specific configuration examples, tests, scripts, documentation, and any MCP-owned deployment/supervision templates.

The next agent must preserve the repository's existing naming and packaging conventions where possible. The sample layout in Section 6 is a target shape, not permission to create unnecessary boilerplate.

Some minimal integration references may be required outside this directory—for example, one dependency declaration in the existing backend dependency manifest, a small startup hook in an existing process script, or a frontend import where the existing UI lives. Such references must be minimal, documented, and removable without deleting or damaging core ForMesh3D behavior. Do not duplicate MCP source/configuration outside the required directory.

### 2.6 Initial client strategy — build the server first

- Do **not** build a custom ForMesh3D MCP Client in the initial project phases.
- First build and stabilize the ForMesh3D MCP Server.
- Test it using existing MCP-compatible clients that support the chosen remote transport and authentication behavior.
- Verify each target client's actual current compatibility before publishing client-specific setup instructions. Do not assume every agent application supports remote HTTP MCP or the same authentication flow.
- A custom ForMesh3D desktop/web MCP Client is a **future product direction**, not part of the current server acceptance criteria. Reconsider it only after the server is stable and real usage reveals a concrete need.

### 2.7 Initial transport

- Initial remote transport: **Streamable HTTP**.
- Remote use must be protected by HTTPS and authentication.
- Do not build the deprecated legacy HTTP+SSE transport as a separate implementation.
- Within this server repository, local STDIO support, desktop installers, per-client plugins, and connector bridges are deferred; the optional local STDIO consumer bridge is maintained separately in `Silentzx2/ForMesh3D-mcp`.
- At implementation time, verify the FastMCP release's support for the current MCP protocol and backward compatibility with the actual clients chosen for testing.

### 2.8 Existing backend remains the source of truth

- FastAPI remains the owner of business logic, validation, model selection, scheduling, job/operation lifecycle, and persistence.
- Existing scheduler/workers remain the sole authority for GPU allocation, model loading, inference execution, and resource placement.
- SQLite remains authoritative for jobs, workspaces, assets, and operations as currently implemented.
- Existing YAML model configuration remains authoritative for model identities, defaults, and parameters. Historical paths identified in the previous audit were `backend/config/models.yaml` and `backend/config/models/<model_id>.yaml`; verify these paths in the current tree.
- MCP must use existing authenticated FastAPI API contracts. It must not duplicate the pipeline or access internal storage directly.

## 3. Scope boundaries

### 3.1 In scope

1. Python FastMCP server implementation.
2. MCP tools/resources needed to expose approved ForMesh3D capabilities.
3. A typed internal HTTP client that communicates with the existing FastAPI service.
4. Authentication and authorization for remote MCP requests.
5. Safe mapping of MCP inputs/results to existing API schemas.
6. Job/operation submission and polling through existing backend APIs.
7. Workspace and asset discovery/retrieval, within verified API boundaries.
8. Bounded logs and system diagnostics where existing APIs safely support them.
9. Optional, explicit browser-to-MCP support for a live viewport snapshot, only if a secure browser bridge is proven feasible.
10. A small MCP Connection Manager/Guide in the existing ForMesh3D UI.
11. Same-container process supervision and independent enable/disable/start/stop behavior.
12. Tests, security controls, deployment documentation, recovery instructions, and rollback/uninstall behavior.

### 3.2 Not in the initial scope

- A custom ForMesh3D MCP Client application.
- A second Docker container dedicated to MCP.
- A separate Python virtual environment for MCP.
- A separate MCP database or duplicate job/workspace/asset storage.
- Direct imports of model adapters or internal generation pipeline modules from the MCP package.
- Direct GPU/CUDA/PyTorch/model execution from the MCP process.
- Direct SQLite access from MCP.
- Direct writes to workspace or asset folders from MCP.
- Arbitrary API/URL proxy tools.
- Arbitrary filesystem, shell, terminal, process, clipboard, or remote-desktop tools.
- Broad destructive administration tools.
- A generic plugin marketplace or per-agent installer system.
- Local STDIO bridge or desktop connector shipped by this server repository in the initial milestone (the optional consumer bridge is maintained separately in `Silentzx2/ForMesh3D-mcp`).
- Replacing existing FastAPI routes, frontend flows, scheduler, Redis, workers, or data storage.

## 4. Architecture overview

### 4.1 Main request flow

```mermaid
flowchart LR
    A[Existing MCP Client] -->|HTTPS / Streamable HTTP| B[ForMesh3D MCP Server]
    B -->|Authenticated internal HTTP| C[Existing FastAPI API]
    C --> D[Existing validation and business logic]
    D --> E[Existing scheduler / queue]
    E --> F[Existing workers and model adapters]
    F --> G[Existing workspace and asset persistence]
    C --> H[Existing SQLite job / operation state]
    B -->|Structured MCP result / status| A
```

### 4.2 Deployment/process flow

```mermaid
flowchart TB
    subgraph Container[Existing ForMesh3D Docker Container]
        FE[Existing Next.js frontend]
        API[Existing FastAPI process]
        MCP[Separate Python FastMCP process]
        SUP[Existing startup / process supervision]
        DB[(Existing SQLite storage)]
        REDIS[(Existing Redis service/configuration where used)]
        WORKERS[Existing scheduler and worker processes]
        SUP --> API
        SUP -->|Only when enabled| MCP
        API --> DB
        API --> REDIS
        REDIS --> WORKERS
        API --> WORKERS
        FE --> API
        MCP -->|Loopback/private API URL| API
    end
    CLIENT[Remote MCP-compatible client] -->|HTTPS| PROXY[Existing or verified TLS ingress]
    PROXY --> MCP
```

The diagram is conceptual. Phase 0 must inspect the actual container entrypoint, startup/stop scripts, Compose configuration, proxy, process manager, and backend topology before deciding the exact listener and process command.

### 4.3 Trust boundaries

There are two distinct request boundaries:

1. **Remote client → MCP Server:** authenticate the MCP caller, apply per-tool authorization, validate the HTTP transport boundary, and enforce request limits.
2. **MCP Server → FastAPI:** authenticate the internal service request independently, use a private/loopback endpoint, and apply the backend's own authorization/validation.

Never reuse or forward the remote client's bearer token as the backend service credential. Never assume that a request is trusted merely because it originated inside the same container.

### 4.4 Separation of responsibilities

| Component | Owns | Must not own |
|---|---|---|
| MCP client application | User interaction, model reasoning, tool selection, client-side MCP protocol handling | ForMesh3D GPU execution or data persistence |
| MCP Server | MCP protocol, tool schemas, auth boundary, request mapping, result shaping, safe diagnostics | Model logic, GPU placement, SQLite/workspace persistence |
| FastAPI backend | API validation, business rules, operation creation, job and workspace APIs, persistence coordination | MCP client application logic |
| Scheduler/workers | Scheduling, model execution, GPU placement, worker lifecycle | MCP protocol or MCP authentication |
| SQLite and existing storage | Authoritative records and existing persisted data | MCP-specific duplicate state |
| Existing frontend | ForMesh3D user interface and MCP connection management UI | A separate, duplicate workspace shell |

## 5. Non-negotiable engineering rules

1. **API-first integration.** MCP calls existing FastAPI routes through a typed internal client. Select routes only after examining current OpenAPI, routers, request/response models, auth dependencies, and real callers.
2. **No internal pipeline imports.** The MCP package must not import model adapters, inference pipelines, GPU modules, scheduler internals, or database repositories to bypass the API boundary.
3. **No direct storage access.** No SQLite queries, raw workspace traversal, manual asset writes, or inferred filesystem paths from MCP tools.
4. **No generic proxy.** Never expose a tool that accepts an arbitrary URL, method, path, or arbitrary API body and forwards it to FastAPI.
5. **Allowlisted tools.** Every tool must map to a known, reviewed backend capability.
6. **Dynamic model schema.** Do not hardcode model IDs, YAML defaults, parameter lists, or model readiness in Python or TypeScript. Discover them through the existing backend model/schema endpoints.
7. **Preserve existing validation.** Do not silently drop unknown parameters, coerce unsupported formats, or claim a model is ready based only on listing/enabled state.
8. **Preserve identifiers.** Keep Job ID, Operation ID, Workspace ID, Asset ID, and other canonical IDs distinct. Do not pass one ID type where another is required.
9. **Async GPU operation pattern.** A long-running generation call submits to the existing backend and returns promptly with the canonical operation/job references. Later calls poll the existing backend state.
10. **Idempotency.** Retrying an MCP tool request must not accidentally launch duplicate inference. Use backend-supported idempotency/request keys where available; if unavailable, document the limitation and design a safe duplicate-submission strategy.
11. **Minimal dependency changes.** Do not install multiple MCP libraries, a new database, a new scheduler, or another auth framework without demonstrated need and approval.
12. **Preserve project instructions.** All permanent rules in `AGENTS.md` and `Docs/MISTAKES.md` remain binding. In particular, preserve existing export ownership rules, telemetry polling behavior, no-duplicate-UI rules, model adapter restrictions, and existing task work.
13. **No hidden side effects.** Read tools must remain read-only. Write tools must clearly describe what they create or modify.
14. **Fail clearly.** Unsupported actions, invalid state transitions, unavailable browser context, backend unavailability, and authentication failures must return accurate actionable errors.
15. **No false completion.** A submission accepted by FastAPI is not the same as a completed generation job. Report the actual backend state.

## 6. Proposed directory structure

All MCP-owned files belong under `mcp/formesh-mcp/`. The agent must align the final structure with the repository's existing conventions and avoid creating empty or unnecessary layers.

```text
mcp/
└── formesh-mcp/
    ├── README.md
    ├── pyproject.toml                 # Only if this fits the repo's package-management model
    ├── .env.example                   # Names/placeholders only; never real secrets
    ├── src/
    │   └── formesh_mcp/
    │       ├── __init__.py
    │       ├── server.py              # FastMCP app construction and transport entry
    │       ├── config.py              # Validated MCP runtime configuration
    │       ├── lifecycle.py           # Startup/shutdown hooks if needed
    │       ├── backend/
    │       │   ├── client.py          # Typed internal FastAPI client
    │       │   ├── errors.py          # Backend error normalization
    │       │   └── schemas.py         # Only MCP-side request/response mapping models
    │       ├── auth/
    │       │   ├── policy.py          # Authorization policy and scopes
    │       │   └── ...                # Add only if the chosen auth flow needs modules
    │       ├── tools/
    │       │   ├── discovery.py
    │       │   ├── generation.py
    │       │   ├── jobs.py
    │       │   ├── workspaces.py
    │       │   ├── assets.py
    │       │   ├── mesh_operations.py
    │       │   ├── workflows.py
    │       │   └── diagnostics.py
    │       ├── resources/              # Only if read-only MCP resources add value
    │       └── logging_config.py
    ├── tests/
    │   ├── unit/
    │   ├── contract/
    │   ├── integration/
    │   └── security/
    ├── scripts/
    │   ├── check_environment.py
    │   └── ...
    ├── deploy/
    │   └── ...                        # MCP-owned process config/templates only
    └── docs/
        ├── SECURITY.md
        ├── CLIENT_SETUP.md
        ├── OPERATIONS.md
        └── CAPABILITY_MATRIX.md
```

### 6.1 Structure constraints

- `src/formesh_mcp/` is a suggested source layout, not an instruction to add a package manager the repository does not use.
- A nested `pyproject.toml` is acceptable only if it integrates cleanly with the existing dependency strategy and does not create a separate environment. If the repo uses a central requirements/pyproject/lock, update the existing authoritative manifest instead and keep MCP source files in this directory.
- Do not create `.venv/`, `venv/`, a separate conda environment, a separate Dockerfile, or a separate image for MCP.
- Do not commit `.env`, real bearer tokens, API keys, private certificates, or production endpoint credentials.
- Keep the initial implementation smaller than the proposed tree if only a few modules are needed. Split modules when they have distinct responsibilities, not merely to create folder symmetry.
- Avoid a giant `server.py` containing every tool, backend call, schema, and auth rule.
- Avoid excessive generic abstractions, plugin registries, dependency-injection frameworks, or adapters around one-line calls.

## 7. Runtime configuration and environment

Phase 0 must inspect how ForMesh3D currently loads configuration and secrets. Reuse the established mechanism where safe.

Candidate configuration values to assess (names are illustrative and must be aligned with repository conventions):

| Setting | Purpose | Required handling |
|---|---|---|
| `FORMESH_MCP_ENABLED` | Independently enable/disable MCP | Default disabled until setup is validated; disabled means no MCP process/listener |
| `FORMESH_MCP_HOST` | Bind address | Prefer loopback behind a verified TLS ingress unless deployment requires otherwise |
| `FORMESH_MCP_PORT` | MCP listener port | Choose after checking current port map and conflicts |
| `FORMESH_MCP_PATH` | MCP endpoint path | Use a single documented endpoint; exact path selected during implementation |
| `FORMESH_MCP_PUBLIC_BASE_URL` | Public HTTPS URL used in connection guide/auth metadata where required | Validate URL and proxy configuration; never infer public address |
| `FORMESH_MCP_ALLOWED_ORIGINS` | Browser origin allowlist | Explicit list; no wildcard in production |
| `FORMESH_MCP_BACKEND_URL` | Internal FastAPI base URL | Private/loopback/container-local only; verify actual backend bind/network |
| `FORMESH_MCP_BACKEND_API_KEY` | Separate internal credential if required by the backend auth model | Secret source only; redact; do not expose to client |
| Auth provider/client settings | Chosen MCP auth integration | Store through existing secret mechanism; no committed secrets |
| Request/time/response limits | Bounded execution and output controls | Conservative defaults based on payload types and backend limits |

Configuration rules:

- Validate settings on startup and fail closed when required security settings are missing or contradictory.
- Never log secrets or complete authorization headers.
- Do not let a public request select a backend URL or override internal credentials.
- Do not store long-lived secrets in browser local storage or return stored plaintext secrets to the frontend.
- Keep production configuration separate from `.env.example`.
- Do not add config keys that are not consumed by the implementation.

## 8. Process lifecycle and same-container deployment

This is a core user requirement and must be treated as a release-critical area.

### 8.1 Process model

- FastAPI remains one or more existing processes exactly as currently deployed.
- MCP starts as a separate Python process using the shared backend Python interpreter/environment.
- The MCP process has its own bind/listener and a clearly identified PID/process handle under the existing supervisor strategy.
- MCP must not be instantiated once per FastAPI worker.
- MCP must not share a blocking event loop with the main API process.
- MCP shutdown must not terminate active FastAPI requests, scheduler work, or GPU worker processes.
- MCP restart must not purge workspace data or cancel already accepted backend jobs.

### 8.2 Startup behavior

The implementation agent must inspect `scripts/start.sh`, `scripts/stop.sh`, `scripts/setup.sh`, Dockerfile, Compose files, container entrypoint, and any supervisor configuration before making deployment changes.

Required behavior:

1. Existing ForMesh3D startup remains unchanged when MCP is disabled.
2. When enabled, the current process manager starts the MCP process after the minimum required environment/configuration is available.
3. Startup records the actual MCP process status and logs startup failures without falsely reporting the service as healthy.
4. If MCP fails to start, existing FastAPI/frontend services remain available.
5. Startup must not create multiple MCP processes after repeated start commands.
6. A missing optional MCP folder/config should not break the base app unless the user explicitly enabled MCP and setup is invalid.

### 8.3 Stop/restart behavior

- Stop only the MCP process when the MCP stop action is invoked.
- Use a bounded graceful shutdown and terminate only the exact process started/owned by the MCP supervisor.
- Do not use broad `pkill python`, kill all `uvicorn`, or terminate arbitrary matching processes.
- Check stale PID files/process reuse before sending signals.
- Restart must be idempotent and must not launch duplicate listeners.
- Do not confuse service stop with cancellation of backend jobs. Accepted ForMesh3D jobs continue under the existing backend scheduler unless the user explicitly cancels them through the existing API.

### 8.4 Container and port behavior

- No second Docker container is created for MCP.
- Existing Docker build remains the single deployment artifact unless a future user-approved architecture change says otherwise.
- Expose only the MCP endpoint required by the chosen deployment. Keep FastAPI's internal port private and do not expose it as an alternate MCP entry point.
- Inspect the reverse proxy and current ingress before selecting a new listener port/path.
- Do not publish a raw unauthenticated MCP listener to the internet.
- Ensure container health checks distinguish FastAPI health from MCP health; one service's failure must not produce misleading health reporting for the other.

## 9. Internal FastAPI client design

The MCP package communicates with ForMesh3D through a typed, narrow HTTP client.

### 9.1 Responsibilities

- Set a fixed internal FastAPI base URL from validated server configuration.
- Attach the separate backend service credential only when required by the verified backend auth contract.
- Define connection, read, write, and total request timeouts appropriate to each operation.
- Normalize backend errors into safe, structured MCP errors without leaking internal stack traces, secrets, or filesystem paths.
- Parse response models defensively and reject unexpected response shapes.
- Enforce response size limits and safe pagination.
- Preserve canonical IDs and backend state labels.
- Support cancellation/timeout propagation where the backend endpoint and HTTP client support it.
- Emit request correlation IDs or trace IDs where the existing backend supports them.

### 9.2 Prohibited behavior

- No arbitrary path or URL passed from tool arguments.
- No arbitrary headers supplied by the remote client.
- No forwarding of the remote caller's authorization header to FastAPI.
- No automatic redirect to a different host without an explicit safe policy.
- No unbounded response download into memory.
- No silent retry of non-idempotent job-creation requests.
- No hidden fallback to a public FastAPI URL.

### 9.3 Error mapping

At minimum, distinguish:

- Invalid MCP arguments.
- Authentication required/invalid.
- Authenticated caller lacks the required tool scope.
- Workspace or asset does not exist / is not accessible.
- Unsupported model, operation, or parameter.
- Backend validation error.
- Backend unavailable or timeout.
- Conflict / operation cannot transition from its current state.
- Rate limit or concurrency limit reached.
- Upload/download too large or unsupported media type.
- Browser bridge unavailable (if relevant).
- Internal unexpected error with a correlation ID and safe public message.

Do not convert every backend failure into “unknown error” or a successful-looking empty response.

## 10. MCP tool design principles

Tool catalog must be narrow, clear, discoverable, and based on actual backend capabilities.

### 10.1 Naming and descriptions

- Use stable, descriptive, action-oriented tool names.
- One tool should perform one logical operation.
- Use explicit argument schemas and useful field descriptions.
- Separate read tools from mutation tools.
- Include required workspace/asset/model/job identifiers explicitly.
- Avoid ambiguous names such as `process`, `execute`, `run_anything`, or `call_api`.
- Document side effects, expected latency, idempotency behavior, and whether an action starts an asynchronous job.

### 10.2 Structured results

Prefer a structured result with fields such as:

- `status`
- `message`
- `workspace_id`
- `asset_id`
- `job_id`
- `operation_id`
- `operation_type`
- `created_at` / `updated_at` where provided by the backend
- `progress` where available and meaningful
- `result_refs` / canonical download URLs where supported
- `error_code` / safe `error_message`

Only include fields actually provided or reliably derived from the API. Do not invent progress percentages or state transitions.

### 10.3 Tool discovery and dynamic schemas

- Expose discovery tools for model list, readiness, supported operations, supported formats, and parameter schema.
- Model parameters must be sourced from the backend's current YAML-derived schema/API output.
- If the current backend schema is not exposed cleanly, recommend a minimal backend API addition only after proving that no existing endpoint can provide the required information.
- Include schema/version metadata if the backend exposes it.
- Do not cache dynamic schemas indefinitely. Define safe cache behavior and invalidation based on actual model configuration change mechanisms.

## 11. Candidate capability catalogue

This is the planned capability direction. The Phase 0 audit must verify the exact API route, schema, auth behavior, current UI caller, side effect, and suitability of every candidate before a tool is exposed.

| Group | Candidate capabilities | Default safety stance |
|---|---|---|
| Discovery | List capabilities/models; inspect model readiness; get model parameter schema; list supported input formats | Read-only |
| Generation | Submit image-to-3D generation using a workspace and supported model/parameters | Mutating; asynchronous job submission |
| Texture | Submit image/text mesh painting or texture operation if currently supported | Mutating; asynchronous |
| Refinement | Submit refinement for an existing supported asset/operation | Mutating; asynchronous |
| Retopology | Submit remesh/retopology operation | Mutating; asynchronous |
| Segmentation | Submit semantic segmentation operation | Mutating; asynchronous |
| UV | Submit UV unwrap operation | Mutating; asynchronous |
| Rigging | Submit auto-rigging operation | Mutating; asynchronous |
| Motion | Submit supported motion generation operation | Mutating; asynchronous |
| Workspaces | List/get workspace and inspect safe metadata | Read-only initially |
| Assets | List/get asset metadata, source-scoped outputs, thumbnails and safe download references | Read-only initially; upload is a separately reviewed mutation |
| Jobs/operations | List/get job and operation state; inspect result/error; cancel valid active jobs | Read plus controlled cancellation |
| Workflows | Read workflow catalog/list/get; create/update/import/export/validate/run/status/retry/cancel only where exact API contracts support them | Mixed; separate read and mutation tools |
| System | Health/readiness, scheduler status, CPU/RAM/disk/GPU/VRAM status | Read-only and bounded |
| Logs | Bounded recent log/tail/stream inspection with redaction | Read-only |
| Export | Request or retrieve workspace archive through existing APIs | Mutating or data transfer; verify limits/ownership |
| Browser assistance | Request a live viewport snapshot through an explicit browser bridge | Deferred until prototype and security review |

### 11.1 Initial minimum tool set

Do not expose the entire catalog in the first MCP milestone. Prove the architecture with a small safe set first:

1. `get_server_health` — MCP process and backend connectivity/readiness, without leaking infrastructure secrets.
2. `list_models` — current model list from the backend.
3. `get_model_schema` — current YAML-derived parameter schema for a specific supported model.
4. `get_model_readiness` — runtime/weights/readiness detail when the backend exposes it.
5. `list_workspaces` / `get_workspace` — only if safe API contracts exist.
6. `submit_generation` — only after auth, workspace scoping, idempotency, and async result semantics are verified.
7. `get_job_status` / `get_operation_status` — preserve the correct identifier type.
8. `cancel_job` or `cancel_operation` — only the valid backend cancellation contract; do not provide both if the backend uses only one canonical state machine.

The exact first milestone may be smaller if Phase 0 finds contract/security blockers. Health/discovery alone can prove transport and configuration before mutating tools are added.

### 11.2 Job and operation lifecycle

- Long-running GPU work must be submitted to the current FastAPI endpoint and existing scheduler.
- A submission tool returns as soon as the backend has accepted/rejected the request. Do not hold the MCP call open for an entire inference run.
- Return canonical `job_id` and `operation_id` only when the backend actually supplies them.
- Follow-up polling tools use the backend's actual state endpoints and state machine.
- Do not create a second queue or duplicate long-running work scheduler inside MCP.
- MCP-native background task support is optional and must not replace the ForMesh3D job/operation lifecycle. Only add it if current FastMCP support and target-client interoperability are proven to add value. The backend job remains authoritative.
- Never transparently resubmit generation after a timeout unless the original submission is proven not to have been accepted or a safe idempotency key guarantees deduplication.

## 12. Workspace, assets, binary data, and exports

### 12.1 Workspace ownership

- Use existing workspace APIs and canonical workspace IDs.
- Confirm caller authorization and workspace ownership at the backend boundary.
- Do not trust a workspace ID merely because the caller supplied it.
- Never build or return a workspace filesystem path.
- Do not write generated output to a new MCP-managed temporary directory.
- Preserve the existing workspace and asset ownership model.

### 12.2 Asset discovery

- Return metadata through existing API responses.
- Return canonical asset identifiers and safe backend-provided download URLs/handles.
- Use backend-generated thumbnails where available.
- Do not infer missing asset metadata from folder names or file extensions alone.
- Preserve source/operation lineage where the API exposes it.

### 12.3 Uploads

Uploads require a separate audit and explicit design because they can be expensive and security-sensitive.

Verify:

- Existing upload route and accepted media types.
- Maximum body size and reverse-proxy/container limits.
- Content-type validation and actual file signature validation.
- Workspace ownership checks.
- Filename normalization and path safety in the existing backend.
- Streaming behavior and memory use.
- Request timeout and cleanup behavior.
- Whether the MCP client and FastMCP transport can transfer the required file payload without encoding huge files into model context.

Do not expose an upload tool until these gates pass. Never accept arbitrary URLs for remote downloads without an explicit SSRF-safe design.

### 12.4 Downloads and archives

- Prefer authenticated API download URLs or backend-supported file handles.
- For small files, evaluate bounded MCP content/resource delivery.
- For large meshes, textures, or archives, use a short-lived authenticated download flow if compatible with the client and backend.
- Do not base64-encode large binary assets into an ordinary text tool result.
- Enforce byte, file-count, time, and concurrent-download limits.
- Never expose absolute container paths or arbitrary file-serving tools.

## 13. Screenshot and browser interaction policy

The previous audit described an important distinction that must be retained and rechecked:

- `MeshViewer.tsx` reportedly owns a browser-side `takeViewportSnapshot` event that captures the WebGL canvas to a browser-local download.
- Backend thumbnails reportedly exist, but they are not the same as a live viewport screenshot.
- The previous audit did not find a backend live viewport screenshot endpoint.

These are historical findings, not a current source verification. Phase 0 must inspect the current `MeshViewer.tsx`, browser event flow, API, and frontend state.

Rules:

1. If the backend exposes a thumbnail API, expose that as a thumbnail—not as a live viewport screenshot.
2. A live viewport snapshot is possible only when a specific authorized browser session is connected and explicitly responds to a short-lived request.
3. A browser bridge must bind the snapshot request to the requesting user, workspace, browser session, and expiry.
4. Enforce image type, size, timeout, replay, and disconnect limits.
5. If no authorized browser is connected, return a clear `browser_unavailable`/unsupported result.
6. Never claim to capture the VPS desktop, arbitrary browser tabs, OS screen, clipboard, or remote desktop.
7. Do not add shell/process/desktop-control tools as a workaround.
8. Keep viewport screenshot support deferred until the bridge is prototyped, threat-modeled, and tested.

## 14. Logs and diagnostics

The previous audit reported centralized logging at `logs/master.log` and read/tail/stream APIs, and also reported log mutation controls. Verify all of this in the current branch.

Initial MCP diagnostics should be read-only.

Permitted only after API verification:

- Bounded health/readiness result.
- Bounded scheduler status.
- CPU/RAM/disk/GPU/VRAM telemetry returned by existing APIs.
- Recent logs or bounded log tail/stream.
- Structured job/operation failure explanation based on safe error metadata.

Requirements:

- Allowlist log sources; do not let the caller choose an arbitrary filesystem path.
- Bound line count, byte count, time window, pagination, and response size.
- Redact bearer tokens, API keys, cookies, private credentials, private input data, and sensitive absolute paths.
- Do not return full environment variables, secrets, complete request headers, or unbounded stack traces.
- Do not expose clear-log, change-log-level, delete-log, scheduler shutdown, storage cleanup, or destructive operations in the initial tool set.
- Ensure log streaming has clear cancellation, idle timeout, and output limits.

## 15. Authentication, authorization, and remote security

Remote MCP is a network-facing control surface. Authentication is mandatory before any remote tool execution.

### 15.1 Authentication design is not yet finalized

The exact authorization model must be selected after:

1. Inspecting the current FastMCP release's supported authentication facilities and documented integration points.
2. Inspecting the MCP authorization specification version supported by that release.
3. Identifying the first real MCP clients and testing their remote transport/auth capabilities.
4. Checking whether ForMesh3D's current user/authentication model can safely serve as the identity provider or whether a dedicated authorization flow is required.

Prefer standards-based OAuth 2.1 authorization where the selected clients and deployment can support it correctly. A simpler personal access-token option may be considered only after proving client header support, safe storage, revocation, scope enforcement, and compatibility. Do not label a custom static bearer token flow as OAuth.

Do not invent or implement a half-complete OAuth server. If the selected auth capability requires a dedicated authorization server, clearly identify the external component and user/deployment cost before committing to it.

### 15.2 Token and credential handling

If a personal token flow is explicitly selected and is compatible with the protocol/client:

- Generate high-entropy cryptographically secure tokens.
- Show the plaintext token only once at creation.
- Store only a strong hash/verifier representation, not plaintext.
- Support revoke, rotate, expiry, and last-used metadata.
- Apply least-privilege scopes.
- Compare secrets safely and rate-limit invalid attempts.
- Never put tokens in URL query parameters.
- Redact credentials from logs, exceptions, telemetry, analytics, and UI state.
- Never fetch or redisplay an existing plaintext token from the frontend.
- Protect token-management endpoints/UI independently.

### 15.3 Tool scopes and authorization policy

Separate at minimum:

- Discovery/read-only access.
- Workspace and asset read access.
- Job submission/generation access.
- Mesh operation access.
- Workflow mutation/run access.
- Cancellation access.
- Diagnostics/log access.
- Any future destructive admin scope.

The actual scope model should remain proportionate to a personal deployment. Do not build enterprise multi-tenant RBAC unless the user requests it. Still enforce workspace and asset isolation and prevent a token from calling tools outside its granted scope.

### 15.4 FastAPI internal authentication

The MCP remote token is not the backend service credential.

- Inspect current FastAPI authentication dependencies and how `P3D_API_KEY` and `security.api_key_required` actually behave.
- Verify authentication on every candidate route, including read/status/workspace/file metadata/download routes.
- Use a separate internal service credential where required.
- Fail closed if the backend auth prerequisite is missing or misconfigured.
- Restrict MCP-to-FastAPI communication to loopback/private container networking.
- Do not expose FastAPI port `7842` publicly merely because MCP is enabled. The historical port finding must be rechecked.

### 15.5 Streamable HTTP and network protections

- Validate `Origin` and `Host` as appropriate for the selected FastMCP version and deployment topology.
- Explicitly configure allowed browser origins; do not use a wildcard origin policy in production.
- Validate reverse-proxy forwarded headers and trust only known proxy hops.
- Prevent DNS rebinding and host-header confusion.
- Use TLS for every remote bearer-token connection.
- Apply firewall rules and expose only the intended MCP ingress.
- Set request body, response, file size, timeout, connection, and concurrency limits.
- Rate-limit authentication attempts and mutating tools.
- Never permit arbitrary outbound URLs; SSRF risk applies to any tool that accepts URLs.
- Avoid leaking internal container addresses, sensitive paths, stack traces, or service topology in public errors.

### 15.6 Threats that must be tested

- Unauthenticated remote tool call.
- Invalid, expired, revoked, or malformed credential.
- Valid user/token without required tool scope.
- Cross-workspace asset/job access (IDOR).
- Path traversal and symlink escape through filenames or identifiers.
- SSRF through arbitrary URLs or redirects.
- Oversized JSON request, upload, download, or tool output.
- Malicious content type or mismatched file extension/signature.
- Origin/Host spoofing and DNS rebinding.
- Duplicate generation caused by timeout/retry.
- Concurrent cancellation and completion race.
- Secret leakage through logs, errors, tracing, and screenshots.
- MCP stop/restart while a backend job is running.
- Multiple FastAPI workers attempting to launch MCP.

## 16. MCP Connection Manager UI

Add an MCP entry point to the existing ForMesh3D UI only after the server's real status and lifecycle APIs are defined.

The UI should reuse the existing shell, header, dialogs, components, icon conventions, and design tokens. Do not create another workspace shell or introduce a duplicate UI system.

### 16.1 Entry point

- Add a distinct **MCP** button in the existing top header (`TopHeader.tsx` was identified in the previous audit; verify the current file/path).
- Open an MCP Connection Manager/Guide dialog or existing panel pattern.
- Use the existing dark/gold visual language and spacing/components.
- Ensure keyboard and touch interaction work.

### 16.2 Manager information

Show only verified state:

- MCP enabled/disabled state.
- Process status and version.
- MCP endpoint and transport.
- Backend connectivity/readiness.
- Authentication status and token/authorization state (never plaintext secret).
- Last successful connection/use if safely recorded.
- Start/stop/enable/disable controls if the deployment architecture can implement them safely.
- Connection test result.
- Copyable generic remote connection configuration.
- Setup guide and security warning for remote access.

### 16.3 Token UI

- Generate/show a new secret only if the selected auth method needs it.
- Show it exactly once, with a clear warning that it cannot be viewed again.
- Provide a copy action and truthful copy-success feedback.
- Provide revoke/rotate controls if supported.
- Never return previously stored plaintext credentials to the frontend.
- Do not expose token management through an unauthenticated public interface.

### 16.4 UI correctness

- Every action must call a real backend/service action.
- Do not display success before the operation completes and reports success.
- Include loading, offline, disabled, validation, permission-denied, and error states.
- Avoid false online status based only on frontend state.
- Do not expose internal FastAPI URL or backend service credentials.
- The generic client setup should be accurate and protocol-neutral until a specific client has been verified.

## 17. Phased execution plan and gates

Implementation must be incremental. Each phase has deliverables and an exit gate. Do not skip Phase 0.

### Phase 0 — Full repository and dependency audit (NO CODE CHANGES)

**Goal:** establish the current source-of-truth architecture and identify the smallest safe integration points.

Tasks:

1. Verify current repository, branch, HEAD SHA, uncommitted changes, and active task files.
2. Read full `AGENTS.md`, `Docs/MISTAKES.md`, architecture docs, API docs, PRD, design docs, task list, and relevant changelog.
3. Inspect the actual backend dependency manifests and lock files. Record Python version, interpreter path, relevant installed package versions, and current constraints.
4. Verify FastMCP's current stable release, Python requirement, required transitive dependencies, licensing, supported transport, supported MCP protocol revisions, and authentication facilities.
5. Create a dependency compatibility report before installing anything. Confirm that FastMCP can coexist with current FastAPI, Pydantic, Starlette/ASGI, HTTP client, and any shared dependencies without unwanted upgrades.
6. Identify how the existing Docker image installs Python dependencies and verify that adding the MCP package will not trigger unwanted CUDA/model dependency rebuild behavior.
7. Map every backend router and mounted prefix. Inspect exact request/response models, auth dependencies, error formats, upload/download constraints, and generated OpenAPI.
8. Inspect frontend callers for every proposed route. A missing UI caller does not automatically make a route unused; check scripts/external callers where evidence exists.
9. Map job/operation state machines and identify canonical job, operation, workspace, and asset identifiers.
10. Inspect model YAML structure and the existing API that exposes model schema/readiness.
11. Inspect workflow APIs and their validation/run/retry/cancel behavior.
12. Inspect logs/diagnostics APIs, including all mutating controls and redaction behavior.
13. Inspect asset thumbnails, exports, downloads, and the current screenshot/browser event implementation.
14. Inspect current auth configuration, `P3D_API_KEY`, `security.api_key_required`, `verify_api_key`, user auth, file read routes, and deployment binding/firewall behavior.
15. Inspect `scripts/start.sh`, `scripts/stop.sh`, `scripts/setup.sh`, Dockerfile, Compose files, entrypoint, process manager, health checks, ports, and reverse proxy.
16. Verify how one additional Python process can be supervised in the same container without starting once per FastAPI worker.
17. Identify the correct internal FastAPI base URL and service authentication method from actual deployment configuration.
18. Verify actual remote-client compatibility for Streamable HTTP and the shortlisted auth pattern. Do not write setup guides for untested clients.
19. Prepare a capability matrix with exact API paths/schemas, UI callers, auth status, current limits, side effects, ID types, and status values.
20. Classify each candidate as `DIRECT`, `NEEDS HARDENING`, `BROWSER BRIDGE`, `DEFERRED`, or `UNSUPPORTED`.
21. Provide a risk register and the smallest recommended first milestone.

**Required Phase 0 deliverables:**

- Current repository baseline (branch, commit, working tree status).
- Current Python environment/dependency compatibility report.
- Verified MCP/FastMCP version and protocol compatibility notes.
- Feature-to-API/UI capability matrix.
- Authentication and network exposure audit.
- Same-container process lifecycle design.
- Proposed final folder/package integration plan.
- Exact unresolved decisions with evidence and recommended options.
- Tests and files to be touched in Phase 1.

**Exit gate:** User reviews the findings/recommendation. No source code or deployment changes are made during Phase 0.

### Phase 1 — Dependency integration and minimal Python skeleton

**Goal:** create the smallest runnable FastMCP service in `mcp/formesh-mcp/` using the existing Python environment.

Tasks:

1. Add only the required FastMCP dependency to the repository's authoritative dependency-management location, after confirming compatibility and approval rules.
2. Pin a tested compatible version using the repo's existing version/lock policy. Avoid floating production dependency versions.
3. Do not create a new virtual environment or separate container.
4. Create the minimum MCP package/configuration files under `mcp/formesh-mcp/`.
5. Add strict config validation and safe startup diagnostics.
6. Construct a FastMCP server with the selected Streamable HTTP transport.
7. Add a minimal health/readiness tool or endpoint consistent with the selected framework and protocol.
8. Add a typed backend client with one safe health/readiness call, if supported by a currently verified API route.
9. Add graceful shutdown and clean resource closure.
10. Add structured logging with secret redaction and correlation identifiers where practical.
11. Add unit tests for configuration, server registration, health behavior, and backend-client errors.
12. Add no generation, destructive, filesystem, or broad proxy tools in this phase.
13. Keep the process inert when MCP is disabled.
14. Prove that importing the MCP package does not initialize CUDA, load model code, or start backend workers.

**Exit gate:** the MCP process starts in the existing environment/container, supports the selected protocol over the chosen transport, authenticates/blocks according to the Phase 0-approved policy, returns accurate health, and shuts down cleanly. FastAPI behavior remains unchanged.

### Phase 2 — Process integration and lifecycle controls

**Goal:** make MCP a separately managed optional process in the existing container.

Tasks:

1. Add the minimal MCP startup reference to existing process supervision.
2. Add independently scoped start/stop/restart/status behavior using existing conventions.
3. Ensure MCP starts only when explicitly enabled.
4. Prevent duplicate MCP processes and stale PID mistakes.
5. Implement graceful termination with a bounded timeout.
6. Make MCP startup failure non-fatal to FastAPI and the frontend.
7. Ensure FastAPI restarts do not spawn duplicate MCP processes.
8. Ensure container stop shuts down MCP and existing services cleanly.
9. Add separate MCP health/readiness reporting without conflating it with FastAPI health.
10. Document environment configuration and recovery steps.
11. Test disabled, enabled, failed-start, restart, stop, and container-restart cases.

**Exit gate:** MCP can be started/stopped independently; FastAPI continues working when MCP is disabled, stopped, or unhealthy; no duplicate MCP listener occurs.

### Phase 3 — Discovery and core API tool integration

**Goal:** expose verified discovery and basic job/workspace capabilities without duplicating backend logic.

Tasks:

1. Implement model list, model readiness, and model schema tools from existing API contracts.
2. Add feature/capability discovery if the backend provides a trustworthy source.
3. Add workspace list/get only after ownership and auth contracts are verified.
4. Add typed job/operation status tools using canonical IDs.
5. Add generation submission only after idempotency, request validation, workspace association, and auth are proven.
6. Return job/operation references and structured status; do not wait for inference completion.
7. Add status polling and safe cancellation according to the existing backend state machine.
8. Add contract tests using mocked FastAPI responses and real API integration tests where a safe environment is available.
9. Verify tool discovery and invocation from at least one existing MCP client.
10. Document client setup only for the client actually tested.

**Exit gate:** an authenticated client can discover tools/models/schema, submit an approved job, retrieve its status, and see accurate backend results without duplicate inference or direct storage access.

### Phase 4 — Additional mesh operations and workflows

**Goal:** expand the tool catalog across verified ForMesh3D operations.

Candidate operations:

- Texture.
- Refinement.
- Retopology/remeshing.
- Semantic segmentation.
- UV unwrap.
- Auto-rigging.
- Motion generation.
- Workflow catalog and read operations.
- Workflow create/update/import/export/validate/run/status/retry/cancel where verified.

For each operation:

1. Inspect the exact backend route/schema and its callers.
2. Identify required input asset/workspace/model IDs.
3. Confirm the backend authorization and state-transition rules.
4. Confirm its output and lineage semantics.
5. Define a narrow MCP tool schema.
6. Preserve backend validation and aliases.
7. Add structured error handling and tool tests.
8. Add integration/client interoperability tests.
9. Add the tool to the capability matrix and user docs.

**Exit gate:** every exposed operation has an evidenced API contract, appropriate authorization, correct state semantics, and passing tests. Unsupported operations remain clearly unavailable rather than being approximated.

### Phase 5 — Assets, uploads, downloads, thumbnails, and exports

**Goal:** allow an agent to retrieve and transfer actual ForMesh3D outputs safely.

Tasks:

1. Add read-only asset listing/metadata tools using canonical API records.
2. Add backend thumbnail access, clearly labeled as thumbnails.
3. Design small-file binary/content delivery.
4. Design large-file authenticated download handoff.
5. Verify supported formats, byte limits, streaming, timeouts, and cleanup.
6. Add upload only after file type, size, ownership, path-safety, and streaming checks pass.
7. Add workspace archive export only through the existing backend export API.
8. Preserve export ownership rules and existing output lineage.
9. Add cross-workspace/IDOR and oversized-transfer tests.

**Exit gate:** a client can safely discover and retrieve permitted outputs without raw filesystem paths, unbounded payloads, unauthorized workspace access, or excessive context encoding.

### Phase 6 — Browser viewport snapshot prototype (optional/deferred)

**Goal:** determine whether a secure browser-to-MCP snapshot workflow is worth implementing.

Tasks:

1. Re-audit the current viewport snapshot event and the exact browser-to-backend interactions.
2. Prototype a short-lived authenticated request from MCP to a connected browser session.
3. Bind the response to the correct user/workspace/session.
4. Add replay protection, request expiry, maximum image size, format validation, and disconnect handling.
5. Test browser refresh, multiple tabs, multiple users, expired requests, and absent browser session.
6. Compare the complexity with simply returning backend thumbnails.

**Exit gate:** only implement a production tool if the bridge is secure, useful, and testable. Otherwise document the limitation and keep the feature deferred.

### Phase 7 — MCP Connection Manager UI

**Goal:** expose understandable configuration and service control within the existing ForMesh3D UI.

Tasks:

1. Add the MCP header entry using existing UI composition.
2. Add the Connection Manager/Guide.
3. Display real MCP process status and backend connectivity.
4. Add enable/disable or start/stop controls only if safely supported by the actual deployment control plane.
5. Add endpoint/transport display and copyable generic connection setup.
6. Add authentication/token creation/revoke/rotate UI only for the selected auth flow.
7. Show a newly created secret once only.
8. Add a real connection test and truthful success/error/loading states.
9. Add keyboard/touch accessibility and consistent responsive layout.
10. Avoid a duplicate workspace shell or a new design system.

**Exit gate:** UI controls operate actual service actions, accurately reflect service state, do not expose secrets, and pass relevant frontend tests.

### Phase 8 — Security, deployment, documentation, and production acceptance

**Goal:** prove the service can be safely operated and removed without harming ForMesh3D.

Tasks:

1. Complete authentication and authorization tests.
2. Complete Origin/Host/TLS/proxy and request-limit tests.
3. Complete workspace/asset authorization tests.
4. Complete logging/secret-redaction checks.
5. Complete timeout, retry, cancellation, duplicate-submission, and concurrency tests.
6. Verify same-container process supervision under the real deployment path.
7. Verify backup/rollback and uninstall behavior.
8. Verify the MCP-disabled path in the production Docker image.
9. Verify FastAPI/GPU pipeline regression tests are unchanged.
10. Update all relevant documentation and examples.
11. Record exact tested versions, commands, test results, and remaining risks.
12. Mark the service production-ready only after all acceptance gates are met.

**Exit gate:** see Section 25. No release is production-ready merely because the server starts or an MCP client can list tools.

## 18. Testing strategy

Testing must cover the protocol, service, backend integration, lifecycle, security, and regression behavior.

### 18.1 Environment and dependency tests

- Verify the MCP process uses the existing backend Python interpreter.
- Verify no new virtual environment is created.
- Verify dependency resolution does not upgrade or downgrade unrelated backend/GPU packages.
- Verify FastMCP and all pinned transitive packages are recorded according to project policy.
- Verify a clean image/build installs the exact dependency set successfully.

### 18.2 MCP protocol and transport tests

- MCP initialization/discovery behavior for the protocol revisions supported by the selected FastMCP version.
- Tool listing and invocation.
- Structured output schema correctness.
- Streamable HTTP request/response behavior.
- Version negotiation/backward compatibility for tested clients.
- Invalid method, malformed JSON, malformed tool arguments, and unknown tool behavior.
- Origin/Host rejection and permitted-origin acceptance.
- Authentication challenge and invalid credential handling.
- Request-size and response-size limits.
- Client disconnect and request cancellation behavior.
- Graceful server shutdown.

Do not assume a feature exists because the latest protocol or another SDK supports it. Verify FastMCP's exact implementation and target-client behavior.

### 18.3 Backend contract and integration tests

- Model list and readiness response mapping.
- Dynamic YAML-derived schema mapping.
- Generation submission and accepted/rejected response handling.
- Correct job/operation identity mapping.
- Polling while operation is queued/running/succeeded/failed/cancelled.
- Invalid cancellation/state-transition handling.
- Duplicate submission and retry safety.
- Workspace access isolation.
- Asset metadata/thumbnail/download limits.
- Workflow schema and validation mapping.
- Error normalization without secret/path leakage.

Use mocked backend contracts for deterministic tests. Run real backend integration tests only when a safe test environment is available. Do not claim GPU generation quality from mocked/unit tests.

### 18.4 Lifecycle tests

- MCP disabled: no MCP process/listener; base app starts normally.
- MCP enabled: exactly one MCP process/listener.
- Repeated start: no duplicate process.
- Stop MCP: FastAPI continues to serve requests.
- Restart MCP: FastAPI and existing jobs remain unaffected.
- MCP process crash: backend services continue operating.
- FastAPI worker restart: MCP is not duplicated.
- Container shutdown: all owned processes stop cleanly.
- Missing optional MCP configuration: base app remains functional when MCP is disabled.
- MCP uninstall: only MCP-owned files/hooks are removed; existing user data is untouched.

### 18.5 Security tests

Include the threat cases in Section 15.6, plus tests that credentials do not appear in captured logs, test reports, screenshots, API errors, or UI responses.

### 18.6 Regression tests

- Run the repository's relevant backend tests and frontend checks.
- Preserve existing scheduler/worker behavior and GPU resource ownership.
- Preserve current telemetry polling behavior (the previous audit noted a 5-second system/GPU telemetry cadence; re-check the current code before changing anything).
- Avoid routine dev-server/build commands where repository instructions prohibit them. Follow the actual current `AGENTS.md` and project workflow.
- Do not change model adapters, GPU pipelines, CUDA installation, generation algorithms, or database schemas as part of MCP work unless a separate audited defect requires explicit approval.

## 19. Performance and reliability requirements

- MCP tool handlers should remain lightweight and primarily perform authenticated API calls and result mapping.
- Do not keep an HTTP request open for long model inference if the backend returns an asynchronous job reference.
- Apply bounded HTTP connection pools and timeouts.
- Avoid blocking CPU work in the MCP event loop.
- Avoid downloading or parsing large assets in memory without explicit size limits and streaming design.
- Limit concurrent expensive API calls per caller/token where appropriate.
- Avoid excessive polling frequency; use backend-supported update semantics and reasonable client-visible polling guidance.
- Make retries explicit and operation-aware.
- Preserve request correlation across MCP → FastAPI → backend logs where feasible.
- Do not introduce a second Redis queue or task database for generation. The existing backend job model is authoritative.
- A framework-native MCP background task may be explored only as a transport/client-facing enhancement, not as a duplicate job engine.

## 20. Observability and operations

Record only the data needed to operate and audit the server.

Useful fields include:

- Timestamp.
- MCP service version.
- Request/correlation ID.
- Tool name.
- Authenticated principal/token identifier (never the secret itself).
- Workspace/job/operation IDs when safe and relevant.
- Backend route category or operation name (not arbitrary raw URL input).
- Duration, outcome, and safe error code.
- Rate-limit/concurrency decision.

Do not record:

- Bearer tokens or API keys.
- Complete authorization headers/cookies.
- Full uploaded image/mesh content.
- Private user prompts or sensitive request bodies unless explicitly approved and redacted.
- Full environment variables.
- Unbounded stack traces or raw filesystem paths in client-facing errors.

Document:

- How to check MCP status.
- How to inspect MCP logs.
- How to restart MCP without restarting FastAPI.
- How to rotate/revoke credentials.
- How to verify HTTPS/endpoint connectivity.
- How to disable MCP safely.
- How to roll back the MCP integration.

## 21. Rollback and uninstall requirements

The base ForMesh3D application must remain functional without the MCP feature.

A rollback/uninstall procedure must:

1. Stop only the MCP process.
2. Disable MCP startup.
3. Remove only MCP-owned process configuration and optional startup references.
4. Remove the MCP package/directory if uninstall is requested.
5. Reverse only the MCP-specific dependency declaration/lock change when safe and approved.
6. Preserve FastAPI, frontend, scheduler, workers, GPU runtime, SQLite data, workspaces, assets, models, logs, and user files.
7. Avoid destructive cleanup of shared Python packages that are still required by the backend.
8. Verify the base app starts and passes its relevant tests after rollback.

Because the environment is shared, uninstalling a Python package is not automatically safe. Check all dependency consumers before removing a shared package.

## 22. Future direction — custom ForMesh3D MCP Client

A custom ForMesh3D MCP Client is intentionally deferred.

The current product is the MCP Server. Existing compatible clients are used to connect and test the server. Building a custom client now would duplicate substantial client-host responsibilities and expand scope before server capabilities and real workflows are proven.

A future client project may be considered after:

- The MCP Server is production-ready.
- Tool catalog and auth behavior have stabilized.
- Real users have tested several existing client applications.
- Concrete gaps are documented (for example, setup complexity, missing UI for file transfer, poor browser workflow, or client-specific limitations).
- A separate product scope and architecture are approved.

Potential future directions, not current commitments:

- A ForMesh3D web-based agent workspace that connects to the MCP Server.
- A desktop companion/connector for local files and local model-agent applications.
- A guided connection manager for supported AI applications.
- Client-side mesh preview and output handoff.
- Multi-server profiles for users who operate more than one ForMesh3D instance.

Do not add custom client code, client database tables, or client-specific installers to the current server project unless the user explicitly reopens this scope.

## 23. Open decisions the next agent must resolve with evidence

Do not treat these as settled simply because one implementation is convenient.

| Decision | What must be checked | Required output |
|---|---|---|
| Exact FastMCP version | Current stable release, Python requirement, FastAPI/Pydantic/Starlette compatibility, protocol support | Version recommendation and dependency diff |
| Dependency manifest | Existing backend package management and lock conventions | Exact file(s) and minimal dependency change |
| Authentication | FastMCP support, MCP authorization spec, real client compatibility, existing user auth | Chosen design, limitations, deployment needs |
| Internal backend credential | Actual `verify_api_key`, `P3D_API_KEY`, and config behavior | Verified internal auth contract |
| Process supervisor | Actual startup/stop/entrypoint behavior | Minimal safe lifecycle integration |
| Listener/port/path | Existing ports, bind addresses, proxy routes, TLS setup | One documented MCP endpoint |
| Allowed origins/hosts | Actual frontend and remote-client/browser topology | Explicit allowlist and proxy trust config |
| First MCP clients | Their current remote Streamable HTTP and auth support | Tested client matrix and setup notes |
| File transfer | MCP client payload support and backend upload/download limits | Safe binary transfer contract or documented deferral |
| Browser snapshot bridge | Current MeshViewer implementation and session model | Prototype decision or defer with rationale |

The agent should present these choices after Phase 0 with a recommendation and rationale. It must not ask the user to revisit decisions already confirmed in Section 2.

## 24. Previous audit findings — historical leads requiring re-verification

The uploaded planning baseline contained the following repository observations. They are useful starting points, but they are not a substitute for inspecting the current branch.

### 24.1 Previously reported repository structure and runtime

- Repository: `Silentzx2/ForMesh3D`.
- Intended branch: `dev`.
- Previously reported audit baseline: `f8e4a998eb0c6f538c6fe5c1948da5279e700067` (reported for 2026-12-08). Re-check the current branch and HEAD; do not use this SHA as an assumption about current state.
- Previously reported tracked-path count: 560.
- Previously reported stack: Next.js/React frontend, FastAPI backend, SQLite for jobs/workspaces/assets/operations, Redis-backed queue in multi-worker mode, existing scheduler/workers for GPU placement and model execution.
- Previously identified instruction/reference files: `AGENTS.md`, `Docs/MISTAKES.md`, `Docs/ARCHITECTURE.md`, `Docs/PRD.md`, `Docs/DESIGN.md`, and `Docs/api-documentation.md`.

### 24.2 Previously identified backend feature areas

The prior plan listed route families for:

- Image-to-3D generation: `/api/v1/generate`.
- Texture/image or text mesh painting: `/texture`.
- Refinement: `/refine`.
- Retopology: `/retopo`.
- Segmentation: `/segment`.
- UV unwrapping: `/unwrap`.
- Auto-rigging: `/rig`.
- Motion generation: `/motion`.
- Workflow catalog/CRUD/validate/run/status/retry/cancel: `/workflows`.

These may be router-relative paths rather than complete mounted paths. Inspect the actual mounted route prefixes and OpenAPI before writing any client methods.

The previous plan also identified API areas for image/mesh uploads, model list/readiness/parameter schema, scheduler/system/GPU status, job history/status/cancel/download/thumbnail, workspace state, workspace operations, source-scoped outputs, file metadata/download/thumbnail, and workspace archive export.

### 24.3 Previously identified frontend surfaces

The previous audit listed Generate, Texture, Refine, Remesh/Retopo, UV, Segmentation, Rigging, Animation, Workflows, Assets, Jobs, Logs, Export, and Settings.

It identified `WorkspaceShell.tsx` and `TopHeader.tsx` as shell components, `MeshViewer.tsx` as viewport owner, and UI primitives/tokens under `components/ui`, `components/premium`, and `app/globals.css`.

All names/paths must be checked in the current tree before changes.

### 24.4 Previously identified model configuration behavior

The prior audit reported YAML-driven model parameters and a system model endpoint for parameter schema/readiness. It listed `backend/config/models.yaml` and `backend/config/models/<model_id>.yaml` as the likely authoritative configuration.

The implementation must preserve the current semantics and verify the exact paths and endpoints. A model being listed/enabled is not proof that its weights/runtime are ready or that output quality has been validated.

### 24.5 Previously identified logs and screenshot behavior

The prior audit reported:

- Centralized log file: `logs/master.log`.
- Read/tail/stream APIs with bounded/configured behavior.
- Additional log API mutation controls such as clear-log/change-log-level, which should not be exposed initially.
- A browser-side `takeViewportSnapshot` event in `MeshViewer.tsx`.
- Backend thumbnails, but no backend live viewport screenshot endpoint.

Verify the current implementations and never expose destructive log controls by default.

### 24.6 Previously identified security concerns

The prior audit reported:

- `backend/config/system.yaml` defaulted `security.api_key_required` and rate limiting to disabled.
- `backend/core/config.py` loaded `P3D_API_KEY`, but presence of that key alone did not necessarily force API key enforcement when user auth was disabled.
- Some read/status/workspace routes and file metadata/download reads did not consistently declare `verify_api_key`.

These findings require a route-by-route current audit. Do not assume the current branch has the same behavior. Never expose FastAPI publicly as an alternative to a secure MCP ingress.

### 24.7 Previously identified deployment behavior

The prior audit reported Docker Compose mappings for frontend `3000` and FastAPI `7842`, plus `scripts/start.sh` and `scripts/stop.sh` supervising the existing services.

Verify all actual deployment files and any changes since the old baseline. The MCP process must integrate with the current mechanism and must not create a second container.

### 24.8 Previous audit limitation

The source baseline explicitly stated that the earlier review was a remote source/docs architecture audit, not a line-by-line audit of every tracked file or a live VPS/GPU test. No local checkout state had been verified at that time.

Therefore, the new agent must independently complete Phase 0 before claiming route-level, deployment-level, or security findings as current facts.

## 25. Definition of done — production acceptance checklist

The MCP Server can be called **PRODUCTION READY** only when all applicable items below are evidenced.

### Architecture and code

- [x] Python + FastMCP implementation is in `mcp/formesh-mcp/`.
- [x] Existing backend Python interpreter/environment is used.
- [x] No separate MCP virtual environment is created.
- [x] MCP runs in the existing Docker container; no extra MCP container exists.
- [x] MCP is a separate process, not a FastAPI worker/lifespan side effect.
- [x] MCP contains no direct GPU/model inference logic.
- [x] MCP has no direct SQLite or workspace filesystem access.
- [x] All tools use reviewed and allowlisted existing API contracts.
- [x] Model parameters/readiness are sourced dynamically from backend APIs/YAML.
- [x] Job/operation IDs and state transitions are preserved correctly.
- [x] No generic arbitrary API proxy exists.

### Security

- [x] Remote authentication is mandatory and verified.
- [x] One personal Bearer token gates the MCP transport; per-user scopes/RBAC are intentionally not part of this personal-use design.
- [ ] Internal FastAPI authentication is separate and verified.
- [ ] FastAPI is not unnecessarily exposed publicly.
- [ ] TLS, Origin/Host, proxy, and firewall configuration are documented and tested.
- [ ] Workspace/asset ownership and cross-workspace isolation are tested.
- [ ] Path traversal, SSRF, IDOR, oversized input/output, and duplicate submission defenses are tested.
- [ ] Secrets are not present in source, logs, errors, test fixtures, screenshots, or frontend state.
- [ ] Destructive operations are excluded or have explicitly approved scopes and confirmation behavior.

### Lifecycle/deployment

- [x] MCP access is locked by default; the supervised listener may run in locked mode and `/mcp` returns 404 until a token is generated.
- [x] Enabling MCP starts exactly one process.
- [x] Disabling access locks MCP without stopping base services; `bash scripts/stop_mcp.sh` stops only MCP.
- [ ] MCP restart does not terminate backend jobs or touch user data.
- [x] MCP startup failure does not crash the base application.
- [ ] Container shutdown and restart are clean.
- [ ] Rollback/uninstall removes only MCP-owned integration and preserves all ForMesh3D data.

### Integration and tools

- [ ] At least one real existing MCP client connects using the published setup instructions.
- [x] Tool list and tool calls work over the selected transport.
- [ ] All exposed tool schemas and outputs are tested.
- [x] Generation submission returns correct canonical IDs and does not wait for GPU completion.
- [ ] Job/operation status and cancellation reflect actual backend state.
- [ ] Assets/downloads/exports respect ownership and transfer limits.
- [x] Unsupported features are clearly reported and not falsely advertised.

### UI and documentation

- [ ] MCP Connection Manager reflects actual service state.
- [ ] UI actions operate real start/stop/auth/test functions.
- [ ] Token secrets are shown once and never redisplayed.
- [ ] All UI states are accessible and truthful.
- [ ] Generic client setup guide works for a tested client.
- [ ] Client-specific instructions are verified against current official client docs.
- [x] README, operations/security docs, and task status match actual implementation.

### Test evidence

Verified on commit `b96b1857f9a18d27d9d1a2e9062509b11767e46b`:

- `pytest -q mcp/formesh-mcp/tests` — 51 passed.
- `pytest -q backend/tests/test_workflows_api.py backend/tests/test_batch2_storage_and_identity.py::test_upload_mesh_attaches_to_existing_workspace` — 7 passed.
- `PYTHONPATH=backend pytest -q backend/tests/test_resource_planner.py` — 3 passed.
- `PYTHONPATH=backend pytest -q backend/tests/test_model_manifest_contract.py backend/tests/test_default_parameters_injection.py backend/tests/test_model_param_precedence.py backend/tests/test_batch1_regressions.py::test_scheduler_adapter_uses_manifest_settings_without_a_second_registry backend/tests/test_batch1_regressions.py::test_runtime_probe_inventory_includes_enabled_specialist_adapters` — 16 passed.
- Backend Python compile, project shell syntax, and deterministic setup-mode tests — passed.
- Frontend TypeScript, workflow graph, model-driven parameter, and MCP token-management checks — passed.
- Docker production-image build — pending; this is not a runtime smoke test.

- [x] Unit tests pass.
- [x] Contract tests pass.
- [x] MCP transport/protocol tests pass.
- [x] Authentication/authorization tests pass.
- [ ] Lifecycle tests pass.
- [x] Relevant backend/frontend regression checks pass.
- [ ] Real deployment/container smoke test passes.
- [x] GPU/model quality is not claimed based on mocked tests.
- [x] Exact test commands and outcomes are recorded.
- [x] Remaining known limitations and accepted risks are documented.

## 26. Required implementation-agent reporting format

At the end of each phase, report in this structure:

```text
Phase: <number and name>
Status: COMPLETE / PARTIAL / BLOCKED
Branch and HEAD:
Working tree before/after:
Files changed:
Architecture decisions applied:
Tests run:
Test outcomes:
Manual verification:
Security checks:
Unverified items:
Known risks/blockers:
Rollback notes:
Next phase recommendation:
```

Additional rules:

- Use `COMPLETE` only when the phase exit gate is met.
- Use `PARTIAL` when implementation exists but one or more acceptance checks remain.
- Use `BLOCKED` when a real dependency, security, API, or deployment constraint prevents safe progress.
- Distinguish tests run from tests not run.
- State whether verification used mocks, a live backend, a real Docker image, or a live VPS.
- Never claim the feature is fixed, secure, compatible, or production-ready without evidence.

## 27. Official references to re-check during implementation

The following are starting references, not substitutes for checking the current installed release and exact APIs.

- [FastMCP official documentation](https://gofastmcp.com/) — framework, server setup, clients, authentication, middleware, testing, and deployment.
- [FastMCP installation / quick start](https://gofastmcp.com/) — verify the exact current installation command and Python requirements before modifying dependencies.
- [FastMCP release notes and version guidance](https://github.com/jlowin/fastmcp/releases) — verify the selected stable version and breaking changes.
- [MCP official specification](https://modelcontextprotocol.io/specification/) — verify the protocol revision supported by the selected FastMCP release and target clients.
- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) — verify the current transport behavior and network protections.
- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) — verify OAuth/resource-server requirements for the selected protocol revision.

At document preparation time, official FastMCP documentation described FastMCP 4 as generally available and supporting the 2026-07-28 MCP protocol while retaining compatibility with older client protocol versions. Re-check this before pinning a dependency; do not assume every MCP client supports every protocol feature. See the [FastMCP 4 GA announcement](https://blog.gofastmcp.com/3mufbh2vcv22o) and the [MCP 2026-07-28 release announcement](https://blog.modelcontextprotocol.io/posts/2026-07-28/).

---

## 28. Agent-First MCP Orchestration Contract (2026-12-09)

This section corrects earlier composite-tool and VRAM suggestions. The server remains a typed MCP adapter over the existing FastAPI API. It does not become a second scheduler, does not run inference, and does not hide a complete GPU job inside one long MCP call.

### 28.1 Goals and boundaries

- Expose focused composite tools for supported mesh chains.
- Allow agents to call multiple MCP tools in one turn when their client supports it.
- Run independent read-only discovery/status calls concurrently; keep dependent operations and writes sequential.
- Return canonical backend IDs and explicit states. Never claim inference completion when a workflow/job is only queued.
- Use backend model readiness and YAML parameter schemas.
- Report remote scheduler VRAM as advisory context; never use the agent machine's local VRAM as remote capacity.
- Keep the local STDIO consumer bridge and its installer in the separate `Silentzx2/ForMesh3D-mcp` repository; neither is required to make this server's MCP tools work. That consumer repo currently provides bridge setup and agent registration only; it does not ship a skills bundle, slash commands, or an `--install-skills` option.

### 28.2 Composite tool contract

All eight composite tools are implemented in `mcp/formesh-mcp/src/tools/composite.py` and registered by `src/tools/register.py`.

| Tool | Backend operation | Result contract |
|---|---|---|
| `generate_mesh_tool` | Validate and submit image-to-3D workflow with optional retopo/texture/rig/refine stages | Workflow `run_id` |
| `texture_mesh_tool` | Validate and submit texture workflow | Workflow `run_id` |
| `auto_rig_mesh_tool` | Validate and submit rig workflow | Workflow `run_id` |
| `retopologize_mesh_tool` | Validate and submit retopology workflow | Workflow `run_id` |
| `refine_mesh_tool` | Validate and submit image-conditioned refinement | Workflow `run_id` |
| `unwrap_uv_tool` | Validate and submit UV workflow | Workflow `run_id` |
| `segment_mesh_tool` | Validate and submit segmentation workflow | Workflow `run_id` |
| `generate_motion_tool` | Submit to the existing motion API | Scheduler `job_id` and optional `operation_id` |

Seven mesh tools build the workflow, validate it using the live backend catalog and node-keyed `runtime_inputs`, then submit it with a deterministic idempotency key. They return immediately after submission. They do not upload the source file, poll inference, or return a completed mesh/download URL.

The agent performs the lifecycle with multiple MCP calls:

1. Upload image/mesh if needed; retain the returned canonical File ID and Workspace ID.
2. Submit the appropriate composite tool.
3. Poll `get_workflow_run(run_id)` until a terminal state.
4. Read the completed attempt's `output_asset_id`.
5. Call `get_workspace(workspace_id)` to resolve that Asset ID to the canonical `file_id`.
6. Use metadata/download tools with the File ID.

Motion is different: it submits to `POST /api/v1/motion`, returns a scheduler Job ID and optional Operation ID, and uses the matching job/operation status tools.

### 28.3 Multi-tool orchestration rules

- Independent read-only calls may run in parallel: examples include `backend_health`, `list_features`, `list_models`, `get_model_parameters`, `get_resource_status`, and unrelated status reads.
- Dependent operations remain sequential: upload → submit → poll → resolve output → download.
- Do not run concurrent writes against the same workspace or asset.
- Prefer composite tools for supported chains. Use `validate_workflow` followed by `run_workflow` for custom DAGs.
- Do not submit a duplicate mutation while the first request may still be accepted or running.
- After an ambiguous timeout, inspect workflow/job/workspace state before retrying. Workflow retries must reuse the same idempotency key.

### 28.4 Model selection and parameter rules

- Discover feature and model IDs using `list_features` and `list_models`; never hardcode IDs or aliases.
- A model is selectable only when backend metadata reports `enabled=true`, `status="ready"`, and `weights_available=true`.
- Prefer one unique ready model marked `default_for_feature`. If there is exactly one ready model, it may be selected. If multiple ready models remain without one unique default, ask for an explicit model ID.
- Explicit model IDs are subject to the same readiness checks.
- Use `get_model_parameters(model_id)` before supplying model-specific parameters. Composite tools accept parameter dictionaries and backend workflow validation checks them against the live YAML schema.
- Omit unspecified values so YAML defaults remain authoritative. Do not hardcode polycount, resolution, inference steps, sampler, checkpoint, or stage-specific parameter defaults.
- Do not clamp user parameters against guessed ranges. Backend validation returns the actual allowed range and diagnostics.

### 28.5 Remote VRAM and scheduler ownership

- `get_resource_status` reads `resources.gpu_capacity` from `GET /api/v1/system/scheduler-status`.
- Each GPU entry reports `id`, `name`, `total_mb`, `free_mb`, and `available_mb`.
- `available_mb` is computed by the backend GPU monitor after its memory buffer and tracked allocations. It is a snapshot, not a reservation.
- Never compare the MCP client's local GPU/VRAM with the remote server and never send local VRAM as an MCP argument.
- The backend scheduler owns admission, single-/multi-GPU placement, CPU offload, and worker allocation. MCP must not force a GPU index or offload mode.
- ResourcePlanner order is now: single-GPU fit → declared multi-GPU strategy → declared low-VRAM/offload strategy → best-effort single-GPU overcommit. Overcommit is the final fallback, not an early return that bypasses supported placement modes.

### 28.6 Workflow inputs and identity

- MCP arguments named `image_file_id` and `mesh_file_id` are File IDs. Workflow runtime bindings use `{"file_id": "..."}`, not `asset_id`.
- Image-conditioned refinement receives both the generated mesh edge and the original source-image edge.
- Motion's `input_asset_id` is an Asset ID and remains distinct from File IDs.
- Keep Workspace IDs, File IDs, Asset IDs, Workflow Run IDs, scheduler Job IDs, and Operation IDs distinct.
- A transport success or queued status is not completed inference.

### 28.7 Skills and slash commands

- No `skills/formesh3d/commands/` directory or automatic skill installer is shipped by this server.
- MCP initialize instructions provide the tool-selection, multi-call, model-readiness, VRAM, workflow, and ID rules to compatible clients.
- The separate consumer bridge does not currently ship slash commands or a versioned skill bundle; `fm3d --install-skills` is not an available CLI option. Do not advertise those capabilities unless a future approved scope adds the bundle and client-specific installation tests.
- Do not create a custom MCP client in this server phase; use existing MCP clients for interoperability checks.

### 28.8 Verified implementation changes

- [x] Mesh composite tools validate workflows and submit asynchronously with deterministic idempotency keys.
- [x] Composite results expose canonical Workflow Run IDs, not Job IDs.
- [x] Model readiness checks require enabled, ready, installed weights.
- [x] Each enabled stage receives its own canonical model ID.
- [x] Stage parameter dictionaries are checked by backend YAML workflow validation; unspecified values are omitted.
- [x] Runtime file bindings use `file_id`.
- [x] Refinement receives mesh and source image inputs.
- [x] Motion sends `workspace_id` and selected `model_preference`.
- [x] Remote scheduler capacity is exposed through `get_resource_status`.
- [x] MCP initialize instructions explain parallel independent reads, sequential dependent writes, remote VRAM, and ID namespaces.
- [x] ResourcePlanner tries multi-GPU and low-VRAM/offload paths before overcommit fallback.
- [ ] Run the full CI matrix on the resulting commit and record the exact result.
- [ ] Run authenticated `initialize`, `tools/list`, resource query, and one workflow against a live deployment.
- [ ] Run real GPU inference for each composite family with installed weights.
- [ ] Verify OpenCode, Claude Code, and Cursor end-to-end against the live server.
- [ ] Complete the separate consumer-repository skills/slash-command work only if that scope is approved.

### 28.9 Remaining risks

| Risk | Mitigation/status |
|---|---|
| Missing model weights | Reject model selection unless enabled, ready, and weights are available |
| VRAM pressure/OOM | Expose remote scheduler snapshot; scheduler owns admission and placement; snapshot is not a reservation |
| Multi-GPU/offload strategy bypass | ResourcePlanner ordering corrected and regression-tested |
| Workflow validation failure | Validate before submission and return backend diagnostics |
| Ambiguous submission timeout | Inspect backend state; deterministic workflow idempotency key |
| Large asset transfer | Base64 download capped at 10 MiB; relative large-file route is not a signed external handoff |
| Client interoperability | Live OpenCode/Claude/Cursor certification remains pending |

---

## 29. Official references to re-check during implementation

The following are starting references, not substitutes for checking the current installed release and exact APIs.

- [FastMCP official documentation](https://gofastmcp.com/) — framework, server setup, clients, authentication, middleware, testing, and deployment.
- [FastMCP installation / quick start](https://gofastmcp.com/) — verify the exact current installation command and Python requirements before modifying dependencies.
- [FastMCP release notes and version guidance](https://github.com/jlowin/fastmcp/releases) — verify the selected stable version and breaking changes.
- [MCP official specification](https://modelcontextprotocol.io/specification/) — verify the protocol revision supported by the selected FastMCP release and target clients.
- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) — verify the current transport behavior and network protections.
- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) — verify OAuth/resource-server requirements for the selected protocol revision.

At document preparation time, official FastMCP documentation described FastMCP 4 as generally available and supporting the 2026-07-28 MCP protocol while retaining compatibility with older client protocol versions. Re-check this before pinning a dependency; do not assume every MCP client supports every protocol feature. See the [FastMCP 4 GA announcement](https://blog.gofastmcp.com/3mufbh2vcv22o) and the [MCP 2026-07-28 release announcement](https://blog.modelcontextprotocol.io/posts/2026-07-28/).

---

## Final instruction

Build the **ForMesh3D MCP Server first** using Python + FastMCP, in the shared backend Python environment and the existing Docker container, as an independently supervised process. Keep all MCP-owned source/configuration/tests/scripts/docs inside `mcp/formesh-mcp/`. Connect through the existing authenticated FastAPI API and preserve the existing scheduler, workers, YAML configuration, SQLite records, workspace storage, and frontend architecture.

Do not create a custom MCP Client in this project phase. Use verified existing MCP clients for interoperability testing. The custom ForMesh3D MCP Client is a later, separately approved product direction.

Phase 0 findings were reviewed and the user directed implementation to continue. Continue from the recorded status, keep every remaining exit gate explicit, and update this plan only with verified evidence.
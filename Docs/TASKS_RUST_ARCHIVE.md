# ForMesh3D — MCP Server: Replacement Execution Plan

> **Purpose:** Replace the previous model-configuration task plan with the single source of truth for the ForMesh3D MCP Server project.
> **Repository / target:** `Silentzx2/ForMesh3D` / `dev` (`Docs/TASKS.md` replacement).
> **Audit baseline:** `5ba1580b34bfe455c5ff8a8e27894f4fc2b25756` — current `dev` HEAD at replacement commit preparation (2026-12-08). Revalidate the branch before every implementation phase.
> **Status:** Planning handoff. No MCP code, dependencies, UI, API, deployment files, or repository files have been changed by this task.

## 1. Product goal and scope

Build a secure MCP Server so a user's AI agent can operate the user's self-hosted ForMesh3D instance on a VPS: discover models and parameters, submit 3D jobs, operate specialist mesh tools, manage workspaces/assets/workflows, inspect job state, retrieve outputs, and read bounded diagnostics/logs. The server is a control plane; ForMesh3D remains the inference and persistence platform.

**Primary user journey:** MCP-capable local agent → HTTPS Streamable HTTP → Rust `formesh-mcp` service on the VPS → authenticated internal FastAPI API → existing scheduler/Redis/workers/adapters → existing SQLite/workspace storage → structured MCP result and safe asset access.

**In scope:** MCP server, its isolated deployment/configuration, safe backend API client, tool/resource definitions, MCP connection UI/guide, token/authorization handling, operational diagnostics, and easy enable/disable/uninstall.
**Not in current scope:** a separate MCP client product, per-agent installable plugins, local STDIO bridge/connector, arbitrary VPS shell/terminal access, arbitrary filesystem access, direct GPU/model execution inside Rust, or replacing FastAPI/scheduler/storage. Revisit local bridges only after the server works and actual client support is tested.

## 2. Architecture decisions

- Keep the project in the existing monorepo under a new isolated root directory: `formesh-mcp/`. Do not create a second Git repository for the initial implementation; extraction can be considered only if MCP becomes an independently maintained product.
- Implement the MCP service in **Rust**, using the official `modelcontextprotocol/rust-sdk` (`rmcp`) rather than hand-implementing JSON-RPC/MCP. This keeps MCP dependencies out of the CUDA/Python runtime and creates a separately managed process.
- Preferred remote transport: **Streamable HTTP** on one MCP endpoint. Follow the current stable MCP `2026-07-28` transport and negotiate backward-compatible protocol versions supported by `rmcp` and clients. Do not build the deprecated 2024 HTTP+SSE transport.
- Keep optional STDIO/local transport deferred; it is not required for the first remote-server milestone. Client-specific bridges/installers are a later decision.
- MCP calls existing FastAPI routes through an internal base URL. FastAPI owns request validation, model selection, scheduling, job/operation lifecycle and persistence. Rust must not import model code, call GPU libraries, mutate SQLite, or write workspace files directly.
- Treat `backend/config/models.yaml` plus `backend/config/models/<model_id>.yaml` as the dynamic model/parameter authority. Never duplicate model IDs, model defaults or parameter schemas in Rust or TypeScript.
- Keep the MCP tool catalogue explicit and allowlisted. Do not expose a generic “call any URL/API route” tool.

## 3. Repository audit snapshot (evidence-based)

- Audited remote `dev` tree: 560 tracked paths at the baseline SHA; no existing `formesh-mcp/` directory or MCP implementation was present. Existing project instructions: `AGENTS.md`, `Docs/MISTAKES.md`; architecture/product/UI/API references: `Docs/ARCHITECTURE.md`, `Docs/PRD.md`, `Docs/DESIGN.md`, `Docs/api-documentation.md`.
- Stack/runtime: Next.js/React frontend; FastAPI backend; SQLite is authoritative for jobs, workspaces, assets and operations; Redis-backed queue in multi-worker mode; existing scheduler/workers own GPU placement and model execution. Both single-worker and multi-worker API entrypoints mount the current routers.
- Existing backend tool routes include image-to-3D (`/api/v1/generate`), image/text mesh painting (`/texture`), refinement (`/refine`), retopology (`/retopo`), segmentation (`/segment`), UV unwrapping (`/unwrap`), auto-rigging (`/rig`), motion generation (`/motion`), and workflow catalog/CRUD/validate/run/status/retry/cancel (`/workflows`). Exact contracts must come from current OpenAPI and router request/response models at implementation time.
- Existing APIs also cover image/mesh upload, model list/readiness/parameter schema, scheduler/system/GPU status, job history/status/cancel/download/thumbnail, workspace state, workspace operations, retained source-scoped outputs, file metadata/download/thumbnail, and workspace archive export. Use canonical IDs and existing API download URLs; never infer filesystem paths.
- Frontend surfaces already exist for Generate, Texture, Refine, Remesh/Retopo, UV, Segmentation, Rigging, Animation, Workflows, Assets, Jobs, Logs, Export, and Settings. `WorkspaceShell.tsx` and `TopHeader.tsx` own shell composition; `MeshViewer.tsx` owns viewport rendering; existing UI primitives/tokens live under `components/ui`, `components/premium` and `app/globals.css`.
- Current parameter schemas are YAML-driven; the system model endpoint exposes parameter schema and readiness information. A model being listed/enabled is not proof that its weights/runtime are ready or its output quality is validated.
- Existing logs are centralized at `logs/master.log`; read/tail/stream APIs exist and are bounded/configured. The log API also contains write/destructive controls (clear log/change log level); MCP must not expose these by default.
- **Screenshot finding:** `MeshViewer.tsx` has a browser-only `takeViewportSnapshot` event and captures the WebGL canvas to a local browser download. There is no backend viewport-screenshot API. Backend thumbnails exist, but are not equivalent to a live viewport screenshot or full desktop capture.
- **Security finding:** `backend/config/system.yaml` defaults `security.api_key_required` and rate limiting to disabled. `backend/core/config.py` loads `P3D_API_KEY`, but presence of that key alone does not force `api_key_required=true` unless user auth is enabled. Several read/status/workspace routes and file metadata/download reads do not consistently declare `verify_api_key`; never expose the FastAPI port as a substitute for MCP authorization. Review every candidate route and the actual deployment firewall/binding.
- **Deployment finding:** current Docker Compose maps frontend `3000` and FastAPI `7842`; `scripts/start.sh` / `scripts/stop.sh` supervise current services. MCP must be added as an optional independently supervised service without breaking existing startup or stop behavior.
- **Audit limit:** this was a remote source/docs architecture audit, not a line-by-line review of all 560 files or a live VPS/GPU test. No local checkout was available to inspect `git status`; the remote branch/tree SHA above is the verified baseline. Phase 0 below must complete route-by-route caller, schema, auth, startup and deployment validation before code is written.

## 4. Proposed MCP capability catalogue

Expose small, clearly named tools with typed schemas and structured results. Confirm, split, defer or extend this list with the user in Phase 2; do not claim unsupported operations.

| Tool group | Candidate agent capabilities |
|---|---|
| Discovery | List features/models; inspect model readiness, supported formats, canonical YAML parameters and schema version. |
| Generation | Start image-to-3D; start image/text texture; start refinement; use explicit model ID and validated dynamic parameters. |
| Mesh operations | Start retopology, semantic segmentation, UV unwrap, auto-rigging and motion generation using existing inputs and workspace IDs. |
| Workspace/assets | List/get workspace, assets and source-scoped outputs; upload supported image/mesh inputs; inspect asset metadata/thumbnails; retrieve assets and export workspace archives. |
| Jobs/operations | List recent jobs; get canonical job and operation state/progress/result/error; cancel only valid queued/processing work; never confuse Job IDs with Operation IDs. |
| Workflows | Read catalog; list/get/create/update/export/import/validate workflow definitions; run, inspect, cancel and retry saved runs through existing workflow APIs. |
| System/diagnostics | Health/readiness, CPU/RAM/disk/GPU/VRAM and scheduler status; bounded recent logs/tail; structured diagnostics with redaction. |
| Browser assistance (candidate) | Request a live viewport snapshot only through an explicit authenticated browser bridge when a user browser is connected; otherwise return backend thumbnails or a clear “browser unavailable” result. |

Use asynchronous job semantics: start tools return `job_id`, `workspace_id` and `operation_id` where provided; follow-up tools poll the existing backend state machine. Do not keep an MCP request blocked for a full GPU inference. MCP Tasks/progress features are optional only after target client interoperability is tested.

## 5. Screenshot, logs and file-transfer rules

- Support backend-generated asset/job thumbnails directly through existing routes. A viewport screenshot is a different capability: design and validate a browser-to-MCP handoff with a short-lived request, explicit workspace/session binding, upload size/type limits, timeout and disconnect handling. No live browser means no viewport capture.
- Never claim to capture the VPS desktop, user's entire screen, arbitrary browser tabs, or OS screenshots. No remote desktop, clipboard, shell, process or filesystem tool.
- Log tools are read-only by default: bounded line/byte windows, allowlisted `master.log`, optional level/logger/since filters, safe pagination/tail. Redact secrets, API keys, bearer tokens, absolute sensitive paths and private input data; cap output to avoid context flooding.
- Do not expose log deletion, log-level mutation, scheduler shutdown, storage cleanup, permanent workspace/asset purge, or other destructive administration in the initial tool set. Add separately scoped tools only after explicit user approval and confirmation design.
- Agent asset access must return useful binary outputs, not just metadata. Evaluate bounded MCP blob/resource delivery for small files and a secure authenticated download mechanism for large files; set documented limits and avoid base64/context explosions. Never return raw backend filesystem paths or unbounded archive payloads.

## 6. Security, authorization and remote VPS network

- Every remote MCP request must be authenticated before tool execution. Do not forward the local agent's token to FastAPI. MCP identity/permissions and the internal FastAPI service credential are separate trust boundaries.
- Remote HTTP auth is optional in MCP, but when implemented the HTTP server SHOULD follow the MCP Authorization specification. Phase 0/2 must decide with the user between standards-based OAuth 2.1/PKCE (best remote interoperability; Protected Resource Metadata required) and a restricted personal bearer-token mode (simpler but not OAuth-conformant and only after client header support is proven). Do not silently label custom token auth “OAuth”.
- For token mode: generate high-entropy random tokens; show plaintext only once; persist only a salted/strong hash; support revoke/rotate/expiry and least-privilege scopes; redact tokens from logs/errors; rate-limit attempts; constant-time comparisons; no query-string credentials. Do not make token management available to an unauthenticated public UI.
- The backend service credential must be configured and enforced (`P3D_API_KEY` plus verified `api_key_required=true` behaviour); MCP-to-FastAPI traffic stays on loopback/private container network. Do not expose FastAPI `7842` publicly just because MCP is enabled. Fail closed if backend auth or internal connectivity prerequisites are missing.
- Validate every input server-side: IDs, formats, model IDs, YAML parameter schemas, upload size/content, workflow graph and ownership. Resolve workspace/assets through existing SQLite records and backend-safe helpers. Block path traversal, symlink escapes, SSRF, arbitrary URLs, IDOR/workspace cross-access and over-sized outputs.
- Follow Streamable HTTP protections: validate `Origin` (reject invalid origins with 403), validate host/proxy configuration, restrict allowed origins, and bind the service to loopback behind a trusted TLS reverse proxy where practical. Do not use wildcard origin policies.
- Never send bearer tokens over plain HTTP. A public IP can be used without a domain or Cloudflare, but it still needs trusted HTTPS, firewall rules and a stable reachable address. Let's Encrypt IP certificates are now available but short-lived (160 hours); renewal and certificate reload must be automated and tested. A VPN/private tunnel is the fallback when public inbound exposure is not wanted.
- Personal-project scope only; do not invent enterprise multi-tenant roles. Still enforce per-token tool scopes and workspace/asset boundaries, audit log actions, rate limits, request/time/size limits, concurrency caps and safe cancellation.

## 7. MCP connection UI / UX vision

Add a distinct **MCP** button in the existing top header (reuse existing layout, icon system, dialog primitives and dark/gold design tokens). It opens an MCP Connection Manager/Guide, not a new workspace shell.

The manager should show service status/version, endpoint and transport, backend connectivity/readiness, start/stop or enable/disable state, token/authorization status, last connection/use (without revealing secrets), revoke/rotate controls, a copyable generic connection URL/config example and a connection test. A newly created token is revealed once with an explicit warning and copy action. The UI must never fetch or redisplay stored plaintext secrets.

The guide explains remote endpoint setup and required HTTPS/auth. Client-specific commands/config snippets are added only after the exact client's current official documentation and remote transport/auth support are verified. Do not ship per-agent installers or a local connector in these phases. No copy/test button may report success until the actual operation succeeds.

## 8. Phased execution — strict gates

### Phase 0 — Full repository and integration audit (NO CODE CHANGES)
- Re-read full `AGENTS.md`, `Docs/MISTAKES.md`, current `Docs/ARCHITECTURE.md`, `Docs/api-documentation.md`, `Docs/PRD.md`, `Docs/DESIGN.md`, task plan and relevant changelog. Establish exact `dev` HEAD and clean/dirty local baseline; preserve pre-existing work.
- Map all routers, mounted prefixes, request/response models, generated OpenAPI, auth dependencies, file upload/download limits, job/operation FSM, DB identity/lineage, model YAML schema, workflows, logs, screenshots, frontend caller paths and client-side-only operations.
- Audit both single-worker and multi-worker startup, Redis/scheduler lifecycle, `scripts/start.sh`, `scripts/stop.sh`, `scripts/setup.sh`, Dockerfile, Compose, environment variables, Next proxy and ports. Identify how an optional Rust binary is built, packaged, started, health-checked and stopped without affecting current services.
- Produce a feature-to-API/UI matrix with exact paths, schemas, auth gaps, existing caller, lifecycle semantics, destructive risk and MCP suitability. Mark each `DIRECT`, `NEEDS HARDENING`, `BROWSER BRIDGE`, `DEFERRED` or `UNSUPPORTED`.
- Review MCP spec, official `rmcp` release/docs and license/MSRV/features at implementation time; verify Streamable HTTP compatibility, auth integration and Origin behavior. No speculative SDK API assumptions.
- Ask the user in Phase 2 only after presenting the audited feature matrix, security findings, recommendations and unresolved architecture choices. Do not start code until Phase 0 evidence is documented and accepted.

### Phase 1 — Minimal isolated MCP skeleton
- Create only `formesh-mcp/` and the minimum Rust crate files (Cargo manifest/lock, small source modules and concise README; target under 10 files unless a concrete test/build need justifies more).
- Add official `rmcp` server + Streamable HTTP transport, health/readiness, explicit config validation, safe structured logging, graceful shutdown and a typed internal FastAPI client. Optional STDIO is deferred.
- Implement no duplicate business logic and no broad “proxy any route” tool. Start with a small safe discovery/health tool set to prove transport, auth boundary and backend connectivity.
- Keep the feature inert when disabled or absent. Do not change core Python dependencies, adapter files, GPU pipelines, database schema or frontend in this phase.
- Before adding Rust/runtime/build dependencies or editing package/install manifests, explain why existing facilities are insufficient and obtain the explicit approval required by `AGENTS.md`.

### Phase 2 — Feature wiring, UI and user-confirmed scope
- Present the Phase 0 capability matrix and recommend tool groups. Ask the user what additional capabilities they want, what should be read-only/destructive, preferred auth mode, token lifecycle, browser screenshot expectations, and which agents to support first.
- Wire confirmed server-backed capabilities through thin typed wrappers to existing API routes. Discover models/parameters dynamically from the API/YAML. Return canonical IDs, structured result schemas, useful errors and job polling/cancel tools.
- Add the MCP top-header button and Connection Manager/Guide described in §7. Implement secure enable/status/token/config flows only after the auth/UI management boundary is approved.
- For asset binary transfer and browser screenshots, prototype and test the chosen safe transfer/bridge contract before exposing a production tool. Clearly report unavailable browser/client capabilities.

### Phase 3 — Deep wiring and production hardening
- Complete the approved tool catalogue across generation, texture, refine, retopo, segmentation, UV, rigging, motion, workflows, workspaces/assets, export, jobs, system and diagnostics; add extra user-approved features only through the same audit/approval gate.
- Make MCP independently enable/disable/start/stop/update/uninstall. Removing `formesh-mcp/` and its explicitly documented optional hooks must leave ForMesh3D startup, FastAPI, scheduler, GPU pipelines, UI and persisted user data fully working. No hardcoded imports or mandatory core dependencies on MCP.
- Add per-tool scopes, confirmation for destructive actions, audit events, strict timeouts/retries/idempotency rules, bounded responses, concurrency controls, secret redaction, request limits, graceful cancellation and service supervision/health checks.
- Support direct-IP HTTPS without requiring a domain/Cloudflare; automate short-lived IP certificate renewal/reload if that deployment path is chosen. Keep FastAPI internal and MCP behind TLS/firewall controls.
- Verify packaging for the actual deployment targets and rollback/uninstall behaviour. Do not claim production readiness until every acceptance gate below is evidenced.

## 9. Non-negotiable engineering rules

- Keep existing scheduler as the only GPU/resource-placement authority; existing adapters/upstream implementations are read-only unless a separately approved bug requires a minimal change. No inference code in MCP.
- SQLite remains authoritative. Do not read/write SQLite directly from Rust, create parallel workspace/asset/job storage, or infer asset existence from a filesystem manifest.
- Use API/OpenAPI schemas as contract authority; inspect real callers before selecting routes. A route missing a frontend caller may still serve scripts/external clients. Do not delete or rename existing APIs as MCP cleanup.
- Preserve current model enablement/readiness semantics, dynamic YAML parameter validation and compatibility aliases. Unsupported features/parameters must fail clearly rather than be silently dropped.
- Keep tool names/descriptions agent-friendly, narrow, discoverable and action-oriented. Separate read and write operations; one tool must do one understandable task. Prefer JSON structured output and explicit output schemas.
- All long-running operations must be idempotency-aware and use existing job/operation identities. Never treat an Operation ID as a Job ID. Retry must never accidentally launch duplicate inference.
- Keep dependencies minimal; do not add an MCP framework on top of `rmcp`, a second auth/database framework or a sprawling plugin architecture without evidence.
- Preserve every permanent USER-BAN in `Docs/MISTAKES.md`, including the export ownership rule, telemetry polling rule, no duplicate UI systems, no model-adapter boilerplate, and do not remove active task work without authorization.

## 10. Verification and definition of done

- Rust: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo build --release`; exact toolchain and dependency versions recorded. Add CI only when the minimal workflow is justified and approved.
- MCP: protocol initialize/list/call, Streamable HTTP request/response, version negotiation, Origin rejection, auth missing/invalid/expired/revoked, per-tool scope denial, malformed arguments, oversized payloads, timeouts, multi-client concurrency and graceful shutdown.
- Integration: mock FastAPI contract tests plus tests against real API in both runtime modes where available; verify model schema discovery, job polling, cancel-state conflicts, workspace isolation, asset download limits, log redaction and unavailable screenshot bridge behavior.
- Regression: existing frontend/backend test suites and documented CI workflows; do not run routine `bun run dev` or repeated `bun run build`; preserve 5-second GPU/VRAM/system telemetry polling. CPU/mocked tests do not certify GPU inference quality.
- Lifecycle: disabled MCP starts no listener/process and does not break app; enabled MCP reports accurate health; stop/restart leaves active backend jobs/data intact; uninstall removes only MCP-owned files/config/processes and leaves the base application fully functional.
- Security: no secrets in source, logs, screenshots, test fixtures or sample configs; no public unauthenticated FastAPI access; no path traversal/SSRF/IDOR; no unbounded data return; document firewall/TLS/token rotation and rollback.
- UI: accessible keyboard/touch states, loading/error/offline states, no false success, token shown once only, clear enable/disable and copy/test behavior, consistent current design tokens, no duplicate workspace shell.
- Only mark **PRODUCTION READY** when all approved tools work end-to-end, tests are run and reported exactly, security/deployment checks pass, disabled/uninstall path is proven, docs match code and no unaccepted high-risk gaps remain.

## 11. Research references (re-check at implementation time)

- [MCP 2026-07-28 Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) — auth optional; when implemented over HTTP, follow the spec; OAuth resource-server and Protected Resource Metadata requirements.
- [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) — current remote transport, protocol/security behaviour and Origin validation.
- [Official Rust MCP SDK (`rmcp`)](https://github.com/modelcontextprotocol/rust-sdk) and [releases](https://github.com/modelcontextprotocol/rust-sdk/releases) — Rust server, Streamable HTTP and STDIO feature support; verify exact stable crate/MSRV before pinning.
- [Let's Encrypt IP address certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) and [Certbot IP certificate guidance](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) — IP certificates are available without a domain but are short-lived (160 hours) and need automated renewal/reload.

**Final scope guard:** This file is a plan, not evidence of implementation. The next agent must begin with Phase 0, make no code changes during that audit, present findings/recommendations, and only then proceed phase by phase with the user's approval.
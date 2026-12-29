# Testing & Verification Strategy

All tests live under `backend/tests/` (matching `backend/pytest.ini`) and run offline without external LLM keys or GPU hardware by injecting deterministic fake Agno `Model` subclasses, mocked `httpx.MockTransport` backends, and temporary SQLite databases.

## 1. Unit Tests (`backend/tests/test_agno_agent_unit.py`)
- `AgnoAgentRuntime` & `team_factory`: verifies `Team(mode=TeamMode.coordinate)`, `telemetry=False`, `max_iterations`, `tool_call_limit`, specialist scoping, and `OpenAIChat` configuration.
- `agno_tools` & `tool_registry`: verifies JSON schema validation, unknown parameter rejection, `_normalize_definition` compatibility, and bounded tool output truncation (`max_tool_result_bytes`).
- Message hydration: verifies SQLite conversation history maps cleanly to Agno `Message` objects without orphaned `tool` / `tool_calls` pairs.
- `ModelMetadataClient`: verifies `/models` parsing (`contextSize`, `maxOutputTokens`, `supportsReasoning`), caching, and secret redaction.

## 2. Integration Tests (`backend/tests/test_agno_agent_integration.py`)
- Full FastAPI `TestClient` / `httpx.AsyncClient(ASGITransport)` flows against `agent.router`:
  - Multi-step planning -> delegation -> tool execution -> SSE event stream (`activity`, `tool_call`, `tool_result`, `token`, `done`) matching `useAgent.ts` parser expectations.
  - `POST /chat` synchronous parity.
  - Approval lifecycle: `cancel_workflow_run` triggers `RunPausedEvent` -> `approval_required` SSE -> `GET /tool-approvals/{id}` -> `POST /tool-approvals/{id}/execute` and `/deny`.
  - Conversation persistence across separate `AgnoAgentRuntime` instances (simulating multi-worker reload from SQLite).
  - Concurrent turn rejection (`409` via SQLite lease) and `resend: true` history resumption.
  - Stream cancellation (`asyncio.CancelledError`) releases `turn_lock` and SQLite lease cleanly.
  - Integration wrappers for LOD (`/api/v1/lod`), Collision (`/api/v1/collision`), Bake (`/api/v1/bake`), Motion (`/api/v1/motion`), Workflows (`/api/v1/workflows/*`), and Export Inventory (`/api/v1/system/workspaces/{id}/export-inventory`).

## 3. Security Tests (`backend/tests/test_agno_agent_security.py`)
- Cross-workspace isolation: model-supplied `workspace_id` overridden/rejected when mismatched with active context.
- Prompt injection via filenames / `custom_instructions` / tool outputs sanitized and fenced.
- Unapproved destructive tool call cannot bypass `requires_confirmation` or SQLite SHA-256 argument binding.
- Idempotency replay: duplicate `(conversation_id, request_id, tool, args)` returns cached result without double-running `run_workflow` / `generate_lods` / `generate_collision`.
- SSRF protection: loopback/private/redirect/non-HTTPS `apiBaseUrl` rejected both in settings validation and HTTP transport (`follow_redirects=False`).
- Secret redaction: `AGENT_API_KEY` never appears in logs, errors, or persisted conversation responses.

## 4. Static & Cross-Layer Checks
- `pytest` on `backend/tests/test_agno_agent_*.py`
- `python3 -m compileall -q backend/adapters backend/api backend/config backend/core backend/pipelines backend/scripts backend/services backend/utils backend/loader.py mcp/formesh-mcp/src`
- `bun run tsc --noEmit` (frontend types & SSE contract parity)

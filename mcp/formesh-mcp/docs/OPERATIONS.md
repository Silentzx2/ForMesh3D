# MCP operations

## Deployment architecture

The MCP server is a separately supervised process in the same container, not a FastAPI worker mount.

- `scripts/start.sh` launches `python -m server` after the backend using the backend-selected Python 3.10 interpreter.
- Default MCP listener: `127.0.0.1:8765` on a bare host; Docker binds according to `FORMESH_MCP_HOST`.
- FastAPI remains on port `7842`.
- PID file: `.pids/mcp.pid`; log: `logs/mcp.log`.
- `bash scripts/stop_mcp.sh` stops only the verified MCP PID; backend, frontend, Redis, and backend jobs are not touched.
- `scripts/stop.sh` stops MCP before stopping the other project services.
- MCP startup failure is non-fatal to FastAPI and the frontend.
- FastAPI single-worker and multi-worker entrypoints do not mount MCP.

## Locked mode and configuration

| Variable | Default | Description |
|---|---|---|
| `FORMESH_MCP_ENABLED` | `false` | Access gate. False locks `/mcp` with HTTP 404; it does not stop the supervised process |
| `FORMESH_MCP_TOKEN` | *(none)* | Personal Bearer token, at least 32 characters |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | Backend origin for MCP tool calls |
| `FORMESH_MCP_HOST` | `127.0.0.1` on bare host; Docker config may bind container interface | MCP listener bind host |
| `FORMESH_MCP_PORT` | `8765` | Separate MCP listener port |
| `FORMESH_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1` | Exact host names; no wildcards |
| `FORMESH_MCP_ALLOWED_ORIGINS` | *(none)* | Exact HTTP(S) origins; no paths or wildcards |
| `P3D_API_KEY` | *(none)* | Internal backend API key only |

The process can start in locked mode when `FORMESH_MCP_ENABLED=false`; requests to `/mcp` return 404. The header token manager atomically writes the enabled flag and token. The verifier re-reads the managed environment file on each authentication attempt, so token generation/rotation does not require restart.

## Token management

- **Generate Token** creates a cryptographically random token, writes `FORMESH_MCP_ENABLED=true` and `FORMESH_MCP_TOKEN` to root `.env` (mode `0600`), and returns plaintext once.
- **Rotate Token** atomically replaces the token; the previous token is rejected on the next MCP request.
- Status returns only a configured boolean; plaintext is never returned by status APIs or logged.
- Same-origin checks on token-management POST requests are CSRF protection, not user authentication.

## CORS and host protection

- Host and Origin checks are enabled by default.
- Add the HTTPS reverse-proxy hostname to `FORMESH_MCP_ALLOWED_HOSTS`.
- Add browser client origins to `FORMESH_MCP_ALLOWED_ORIGINS` (exact origins only, no wildcards).
- Native MCP clients do not need CORS configuration.

## Tool execution and resource semantics

- Independent read-only calls may run in parallel when supported by the client; dependent mutations remain sequential.
- Seven mesh composite tools validate and enqueue asynchronous workflows; poll `get_workflow_run(run_id)`.
- Motion submission returns a scheduler `job_id` and optional `operation_id`; poll the matching status tools.
- `get_resource_status` reports remote scheduler capacity after the GPU monitor's memory buffer and tracked allocations. It is a snapshot, not a reservation.
- The backend scheduler owns GPU placement, offload, and admission. MCP does not accept caller-local VRAM.
- Uploads are capped at 2 MiB; thumbnails at 5 MiB; Base64 downloads at 10 MiB. Larger assets return a relative backend route, not a signed external download URL.
- Backend JSON responses are capped at 16 MiB; error bodies at 64 KiB.

## Health

- `GET /health` on port 8765 — MCP process liveness only.
- `GET /api/v1/system/health` — backend health and uptime.
- `GET /health` on FastAPI — API-level health and uptime.

## Rollback

Set `FORMESH_MCP_ENABLED=false` in the root `.env` to immediately reject MCP requests while leaving the listener supervised in locked mode. Use `bash scripts/stop.sh` to stop all project services, including MCP. Remove only MCP-specific source/configuration when reverting; do not remove or modify ForMesh3D workspace data, SQLite records, model files, or user storage.

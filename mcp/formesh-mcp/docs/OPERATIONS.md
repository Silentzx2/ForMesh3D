# MCP operations

## Configuration

The MCP listener is supervised as a separate process in the existing Python 3.10 environment.

- `FORMESH_MCP_ENABLED=false` by default until a token is generated; the process can still return a hidden 404 from `/mcp`.
- `FORMESH_MCP_TOKEN` must contain at least 32 characters when enabled.
- The header MCP card generates a 256-bit random token and writes it to the project root `.env`; the file is atomically replaced with mode `0600`.
- Token rotation is applied by re-reading the managed values from `.env` on each authentication attempt. A process restart is not required.
- The token status endpoint returns only a configured boolean. Plaintext is returned only by the successful generate/rotate response and is never logged.
- Token-management POST requests enforce same-origin browser checks as CSRF protection, not user identity. Anyone who can reach the ForMesh3D web UI can invoke token generation or rotation; keep the web UI private or behind your own access restriction. The Bearer token is the access boundary for `/mcp`, not for the management UI/API.
- `FORMESH_MCP_BACKEND_URL` defaults to `http://127.0.0.1:7842`.
- `P3D_API_KEY`, when configured, is used for internal backend API calls only. The remote MCP token is never forwarded to FastAPI.
- Host and Origin checks are enabled. Add the HTTPS reverse-proxy hostname to `FORMESH_MCP_ALLOWED_HOSTS`.
- `FORMESH_MCP_ALLOWED_ORIGINS` enables CORS at the MCP ASGI app only for exact browser origins (scheme + host + optional port, no path or wildcard). Native MCP clients do not need it.
- A bare-host launch defaults to `127.0.0.1`; inside Docker the default is `0.0.0.0` so the container port is reachable. Docker Compose publishes that port only on host loopback (`127.0.0.1:8765`).
- Backend error details and workflow failure text redact bearer credentials and common API-key/token/password environment variables.
- Image uploads are capped at 2 MiB to fit FastMCP 3.4.x's default 4 MiB Streamable HTTP request-body limit. JSON backend responses are capped at 16 MiB; error bodies at 64 KiB.

Requests to `/mcp` with no token, an invalid token, or a disabled MCP flag return HTTP 404. `/health` remains a process-liveness endpoint and does not expose token configuration.

## Process behavior

The MCP server is a separately supervised process started by `scripts/start.sh`. It uses the Python executable resolved by `backend/scripts/python_env.sh` and is checked to be Python 3.10. It has a dedicated PID file and log at `.pids/mcp.pid` and `logs/mcp.log`. It is never started from FastAPI lifespan or per worker.

A bad MCP config or failed MCP startup is non-fatal to the frontend and FastAPI. Stop/restart of MCP must not stop FastAPI or interrupt existing jobs.

## Health

The local process health endpoint is `http://127.0.0.1:8765/health`. It reports only process liveness. Tool-level `backend_health` checks the FastAPI backend separately.

## Rollback

Set `FORMESH_MCP_ENABLED=false` in the root `.env` to immediately reject all MCP Bearer tokens. Run `bash scripts/stop.sh` to stop the listener. Remove only the MCP-specific source/configuration and dependency entries when reverting the feature; do not remove or modify ForMesh3D workspace data, SQLite records, model files, or user storage.

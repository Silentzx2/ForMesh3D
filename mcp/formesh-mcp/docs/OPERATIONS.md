# MCP operations

## Configuration

The MCP process is opt-in:

- `FORMESH_MCP_ENABLED=false` by default.
- `FORMESH_MCP_TOKEN` must contain at least 32 characters when enabled.
- `FORMESH_MCP_BACKEND_URL` defaults to `http://127.0.0.1:7842`.
- `P3D_API_KEY`, when configured, is used for internal backend API calls only. The remote MCP token is never forwarded to FastAPI.
- Host and Origin checks are enabled. Add the HTTPS reverse-proxy hostname to `FORMESH_MCP_ALLOWED_HOSTS`; set `FORMESH_MCP_ALLOWED_ORIGINS` only for an actual browser client.

## Process behavior

The MCP server is a separate process, supervised by `scripts/start.sh` and `scripts/stop.sh`. It uses the Python executable resolved by `backend/scripts/python_env.sh` and is checked to be Python 3.10. It has a dedicated PID file and log at `.pids/mcp.pid` and `logs/mcp.log`. It is never started from FastAPI lifespan or per worker.

A bad MCP config or failed MCP startup is non-fatal to the frontend and FastAPI. Stop/restart of MCP must not stop FastAPI or interrupt existing jobs.

## Health

The local process health endpoint is `http://127.0.0.1:8765/health`. It reports only process liveness. Tool-level `backend_health` checks the FastAPI backend separately.

## Rollback

Set `FORMESH_MCP_ENABLED=false` and run `bash scripts/stop.sh`. Remove only the MCP-specific source/configuration and dependency entries when reverting the branch; do not remove or modify ForMesh3D workspace data, SQLite records, model files, or user storage.

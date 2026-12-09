# MCP operations

## Deployment architecture

The MCP server runs **inside** the FastAPI application process, mounted at `/mcp`. It is **not** a separate process and does not have its own port.

- **Single-worker mode**: `backend/api/main_singleworker.py` mounts MCP at `/mcp` during FastAPI lifespan
- **Multi-worker mode**: `backend/api/main_multiworker.py` mounts MCP at `/mcp` during FastAPI lifespan
- MCP uses **stateless HTTP** mode so it is safe behind multiple uvicorn workers
- Backend port: `7842` (default); MCP path: `/mcp`

## Configuration

| Variable | Default | Description |
|---|---|---|
| `FORMESH_MCP_ENABLED` | `false` | When `false`, `/mcp` returns 404 until a token is generated |
| `FORMESH_MCP_TOKEN` | *(none)* | Bearer token, >= 32 characters when enabled |
| `FORMESH_MCP_BACKEND_URL` | `http://127.0.0.1:7842` | Backend origin for MCP tool calls |
| `FORMESH_MCP_HOST` | `127.0.0.1` / `0.0.0.0` (Docker) | Only used for standalone `python -m server` |
| `FORMESH_MCP_PORT` | `8765` | Only used for standalone `python -m server` |
| `FORMESH_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1` | Exact host names; no wildcards |
| `FORMESH_MCP_ALLOWED_ORIGINS` | *(none)* | Exact HTTP(S) origins; no paths or wildcards |
| `P3D_API_KEY` | *(none)* | Internal backend API calls only |

## Token management

Token generation and rotation happen through the ForMesh3D header **MCP** control:

- **Generate Token**: creates a 256-bit random token, writes `FORMESH_MCP_ENABLED=true` and `FORMESH_MCP_TOKEN` to root `.env` (mode `0600`), returns plaintext once
- **Rotate Token**: atomically replaces the token in `.env`; previous token rejected on next request; no restart needed
- Token status endpoint returns only a configured boolean; plaintext is never logged
- Token-management POST requests enforce same-origin browser checks as CSRF protection

Token rotation is applied by re-reading managed values from `.env` on each authentication attempt. A process restart is **not** required.

## CORS and host protection

- Host and Origin checks are enabled by default (`host_origin_protection=True`)
- Add the HTTPS reverse-proxy hostname to `FORMESH_MCP_ALLOWED_HOSTS`
- Add browser client origins to `FORMESH_MCP_ALLOWED_ORIGINS` (exact origins only, no wildcards)
- Native MCP clients do not need CORS configuration

## Image upload limits

- Image uploads capped at 2 MiB to fit FastMCP 3.4.x's default 4 MiB Streamable HTTP request-body limit
- JSON backend responses capped at 16 MiB; error bodies at 64 KiB
- Asset download capped at 10 MiB as Base64; larger files return a download URL

## Health

- `GET /mcp/health` — MCP service liveness (no configuration details exposed)
- `GET /api/v1/system/health` — Backend health with accurate uptime (duration since process start)
- `GET /health` — FastAPI-level health with accurate uptime

## Rollback

Set `FORMESH_MCP_ENABLED=false` in the root `.env` to immediately reject all MCP Bearer tokens. Restart FastAPI to stop the listener. Remove only MCP-specific source/configuration when reverting; do not remove or modify ForMesh3D workspace data, SQLite records, model files, or user storage.
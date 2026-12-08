# ForMesh3D MCP Server

A separate Python FastMCP process exposing a typed MCP interface to the existing ForMesh3D API.

## Runtime

- Python 3.10 and the existing backend environment.
- FastMCP 3.4.13 over Streamable HTTP.
- Same Docker container; a separately supervised process.
- Disabled by default.
- One server-configured personal Bearer token; no OAuth, users, token database, scopes, or RBAC.
- Optional browser CORS is enabled only for exact origins in `FORMESH_MCP_ALLOWED_ORIGINS`; wildcard origins are rejected.
- The MCP process does not load CUDA/model code, access SQLite directly, or write workspace files.
- All business logic and persistence remain in FastAPI.

## Enable

Generate a token:

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Set in root `.env`:

```dotenv
FORMESH_MCP_ENABLED=true
FORMESH_MCP_TOKEN=<generated-token>
FORMESH_MCP_PORT=8765
FORMESH_MCP_ALLOWED_HOSTS=localhost,127.0.0.1,your-domain.example
```

Run `bash scripts/start.sh`. MCP startup is optional and failure does not stop FastAPI or the frontend. Bare-host mode binds to `127.0.0.1` by default; Docker Compose binds inside the container and publishes port 8765 only on host loopback. See `docs/CLIENT_SETUP.md` and `docs/OPERATIONS.md`.

## Client connection

Use the HTTPS reverse-proxy URL ending in `/mcp` and send:

```http
Authorization: Bearer <FORMESH_MCP_TOKEN>
```

Do not expose the raw HTTP listener publicly. The included Compose mapping binds the port to host loopback for a local HTTPS reverse proxy.

## Current tool surface

Discovery: models, features, parameter schema.
Jobs/workspaces: workspace state, job status, operation status.
Workflows: catalog, list/get, validation, idempotent run, run status, cancellation.
Assets: PNG/JPEG/WebP upload (2 MiB cap), metadata, thumbnail (5 MiB cap), and small file download (10 MiB cap).

Direct generation and direct mesh-operation submission remain deferred until the backend provides a verified idempotency contract. Large-file download handoff is also deferred because the current backend does not issue signed download URLs.

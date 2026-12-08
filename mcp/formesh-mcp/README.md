# ForMesh3D MCP Server

A separate Python FastMCP process exposing a typed MCP interface to the existing ForMesh3D API.

## Runtime

- Python 3.10 and the existing backend environment.
- FastMCP 3.4.13 over Streamable HTTP.
- Same Docker container; a separately supervised process.
- The listener is available on the configured private host/port. Access to `/mcp` remains hidden until `FORMESH_MCP_ENABLED=true` and a strong token is configured.
- Missing or invalid Bearer tokens receive HTTP 404 rather than an authentication challenge.
- One server-configured personal Bearer token; no OAuth, users, token database, scopes, or RBAC.
- Optional browser CORS is enabled only for exact origins in `FORMESH_MCP_ALLOWED_ORIGINS`; wildcard origins are rejected.
- The MCP process does not load CUDA/model code, access SQLite directly, or write workspace files.
- All business logic and persistence remain in FastAPI.

## Generate and rotate a token

Open the **MCP** control in the ForMesh3D header and select **Generate Token**. The server creates a cryptographically random token, atomically writes `FORMESH_MCP_ENABLED=true` and `FORMESH_MCP_TOKEN` to the root `.env` file, and returns the plaintext once for copying.

After the card is closed, the token is not shown again. Reopen the card to see configured status and use **Rotate Token** to replace it. The previous token is rejected on the next MCP request; the MCP process does not need a restart. The token is never returned by the status endpoint or written to logs. The `.env` file is replaced with mode `0600` and is git-ignored.

The MCP listener remains local/host restricted by its bind address and Compose's loopback-only published port. Keep the raw port private and use HTTPS through a trusted reverse proxy for remote clients.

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

# MCP client setup

The ForMesh3D MCP server uses Streamable HTTP at `/mcp` on its separately supervised listener (default port `8765`). It is not mounted on the FastAPI port `7842`.

## Create the token

1. Open the **MCP** control in the ForMesh3D header.
2. Select **Generate Token** when no token exists, or **Rotate Token** when one is configured.
3. Copy the plaintext token before closing the card. The UI does not retrieve or display it again after dismissal.
4. Configure the MCP client with:

- **URL:** `https://YOUR_DOMAIN/mcp`
- **Authorization header:** `Bearer YOUR_COPIED_TOKEN`

Example:

```json
{
  "url": "https://YOUR_DOMAIN/mcp",
  "headers": {
    "Authorization": "Bearer YOUR_COPIED_TOKEN"
  }
}
```

The client must support Streamable HTTP and manual Bearer header configuration. No OAuth browser flow is used.

## Local connection

For a client on the same host, use `http://127.0.0.1:8765/mcp`. Keep the raw listener private. Remote clients must use HTTPS through a trusted reverse proxy; do not expose port 8765 directly to the public internet.

## Rotation and locked mode

The header's **Rotate Token** action atomically replaces the token in the root `.env`. The previous token is rejected on the next MCP request; no MCP restart is needed. The status endpoint reports only whether a token is configured and never returns the secret.

When `FORMESH_MCP_ENABLED=false`, the listener may remain running but `/mcp` returns HTTP 404. Generate Token enables access without restarting the listener.

## Security

Add the public reverse-proxy hostname to `FORMESH_MCP_ALLOWED_HOSTS`.

For browser-based MCP clients only, add the exact origin to `FORMESH_MCP_ALLOWED_ORIGINS` (for example `https://studio.example`). Do not use `*`, include a path, or add a trailing slash. Native desktop/CLI clients do not require CORS configuration.

The internal FastAPI API key, when configured, is separate from the personal MCP Bearer token. Keep the ForMesh3D web UI private because users who can access its MCP token manager can generate or rotate the personal token.

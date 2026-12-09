# MCP client setup

The ForMesh3D MCP server uses Streamable HTTP at `/mcp`, mounted inside the FastAPI backend on the same port (default `7842`).

## Create the token

1. Open the **MCP** control in the ForMesh3D header.
2. Select **Generate Token** when no token exists, or **Rotate Token** when one is configured.
3. Copy the plaintext token before closing the card. The UI does not retrieve or display it again after dismissal.
4. Configure your MCP-compatible client with:

- **URL:** `https://YOUR_DOMAIN/mcp`
- **Authorization header:** `Bearer YOUR_COPIED_TOKEN`

Example connection fields:

```json
{
  "url": "https://YOUR_DOMAIN/mcp",
  "headers": {
    "Authorization": "Bearer YOUR_COPIED_TOKEN"
  }
}
```

The client must support Streamable HTTP and manual Bearer header configuration. No OAuth browser flow is used.

## Rotation

The header's **Rotate Token** action atomically replaces the token in the project root `.env`. The previous token is rejected on the next MCP request; no MCP restart is needed. The status endpoint reports only whether a token is configured and never returns the secret. If the token is lost, rotate it and update your MCP client configuration.

## Security

Use HTTPS only. If the MCP server is behind a reverse proxy, add the public hostname to `FORMESH_MCP_ALLOWED_HOSTS`.

For a browser-based MCP client only, add its exact origin to `FORMESH_MCP_ALLOWED_ORIGINS` (for example `https://studio.example`) and its request hostname to `FORMESH_MCP_ALLOWED_HOSTS`. Do not use `*`, include a path, or add a trailing slash. Native desktop/CLI clients do not require CORS configuration.

Requests with a missing or invalid Bearer token receive HTTP 404. The raw listener should remain private; use HTTPS through a trusted reverse proxy for remote clients.
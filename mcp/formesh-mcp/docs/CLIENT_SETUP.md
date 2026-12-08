# MCP client setup

The ForMesh3D MCP server uses Streamable HTTP at `/mcp`.

Configure an MCP-compatible client with:

- **URL:** `https://YOUR_DOMAIN/mcp`
- **Authorization header:** `Bearer YOUR_FORMESH_MCP_TOKEN`

The client must support Streamable HTTP and manual Bearer header configuration. No OAuth browser flow is used.

Example connection fields (replace both placeholders):

```json
{
  "url": "https://YOUR_DOMAIN/mcp",
  "headers": {
    "Authorization": "Bearer YOUR_FORMESH_MCP_TOKEN"
  }
}
```

Client UI labels differ. Do not paste the token into an ordinary URL, query string, or chat prompt. Use HTTPS only. If the MCP server is behind a reverse proxy, add the public hostname to `FORMESH_MCP_ALLOWED_HOSTS`.


For a browser-based MCP client only, add its exact origin to `FORMESH_MCP_ALLOWED_ORIGINS` (for example `https://studio.example`) and its request hostname to `FORMESH_MCP_ALLOWED_HOSTS`. Do not use `*`, include a path, or add a trailing slash. Native desktop/CLI clients do not require CORS configuration.

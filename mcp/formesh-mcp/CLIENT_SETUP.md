# MCP Client Setup for ForMesh3D

ForMesh3D exposes one client endpoint on the same domain as the Studio:

- Remote: `https://your-host/mcp`
- Local: `http://127.0.0.1:3000/mcp`

## Connect

1. Start ForMesh3D and open the Studio.
2. Select **Connect** in the header.
3. Choose **Generate Token**. If a token already exists, choose **Rotate Token** to issue a new one.
4. Select **Copy MCP.json**.
5. Paste the copied `mcpServers` block into your AI client's `mcp.json`.
6. Save the file, then restart or reload the AI agent.

The copied configuration already contains the Studio URL and the Bearer token. Do not add the internal MCP port or the backend `P3D_API_KEY` to the client file.

## Example MCP.json

The Studio generates this structure with your actual domain and one-time token:

```json
{
  "mcpServers": {
    "formesh3d": {
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_GENERATED_TOKEN"
      }
    }
  }
}
```

If your `mcp.json` already contains other servers, add only the `formesh3d` entry under its existing `mcpServers` object; do not replace the other entries.

## Token rotation

1. Open **Connect** in the Studio.
2. Choose **Rotate Token**.
3. Copy the newly generated MCP.json block and replace the old ForMesh3D entry in the client file.
4. Save and restart/reload the AI agent.

Rotation invalidates the previous token immediately. The plaintext token is returned only once; if it is lost, rotate it and update the client configuration again.

## Deployment

Point Cloudflare Tunnel or your trusted HTTPS reverse proxy at the Studio only:

```text
http://127.0.0.1:3000
```

The Studio proxies `/mcp`, `/mcp/upload`, and the authenticated download/export routes to the internal MCP service. Do not publish the MCP internal port directly.

## Security

- Keep the Studio UI private. Anyone who can access it can generate or rotate the personal MCP token.
- Use HTTPS for remote clients.
- Never commit or share the generated token with untrusted parties.
- The MCP token is separate from `P3D_API_KEY`.

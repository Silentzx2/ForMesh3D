# MCP Client Setup for ForMesh3D

This guide covers configuring MCP clients to connect to the ForMesh3D MCP server running at `https://your-host/mcp` (or `http://127.0.0.1:8765/mcp` locally).

## Prerequisites

1. ForMesh3D server running with MCP enabled
2. Personal MCP bearer token generated from the ForMesh3D header card
3. MCP client that supports Streamable HTTP transport

## Token generation

1. Open the ForMesh3D web UI
2. Click the **MCP** control in the header
3. Select **Generate Token** — this sets `FORMESH_MCP_ENABLED=true` and writes a secure token to `.env`
4. Copy the token **once** — it is not shown again
5. (Optional) Use **Rotate Token** to invalidate the old token and generate a new one

The token is a personal Bearer token, **not** the internal `P3D_API_KEY`.

## Client configurations

### Cursor

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "formesh3d": {
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport http --scope user formesh3d \
  --header "Authorization: Bearer YOUR_TOKEN_HERE" \
  https://your-host/mcp
```

Or manually edit `~/.claude.json`:

```json
{
  "mcpServers": {
    "formesh3d": {
      "type": "http",
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### VS Code / GitHub Copilot

Add to the supported MCP configuration file (check current VS Code docs for exact path):

```json
{
  "servers": {
    "formesh3d": {
      "type": "http",
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### OpenCode

Add to `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "formesh3d": {
      "type": "http",
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Antigravity / Gemini CLI / Windsurf

```json
{
  "mcpServers": {
    "formesh3d": {
      "type": "http",
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Local development (stdio bridge)

For local development, use the `fm3d` STDIO bridge instead of direct HTTP:

```bash
# 1. Install the bridge
curl -fsSL https://raw.githubusercontent.com/Silentzx2/ForMesh3D-mcp/main/install.sh | bash

# 2. Configure it with your remote endpoint
fm3d --setup --endpoint https://your-host/mcp

# 3. Use stdio config in your client
{
  "mcpServers": {
    "formesh3d": {
      "command": "fm3d"
    }
  }
}
```

The bridge handles authentication securely via OS keyring — no token in client config.

## Verification

After configuration, restart your MCP client and verify:

1. **Tool list loads** — you should see 30 ForMesh3D tools
2. **Health check works** — call `backend_health()` → returns `{"status": "healthy"}`
3. **Discovery works** — call `list_features()` → returns feature groups
4. **Upload works** — call `upload(file_path="/path/to/image.png")` → returns `file_id`, `workspace_id`, `asset_id`
5. **Download works** — call `download_asset(file_id="...", destination_path="/tmp/out.glb")` → saves file to disk
6. **Delete works** — call `delete_file(file_id="...")` → returns success message

## Common issues

### "404 Not Found" on connect
- MCP not enabled: check `FORMESH_MCP_ENABLED=true` in server `.env`
- Wrong URL path: must be exactly `/mcp` (not `/api/mcp`, `/mcp/`)
- Token missing/invalid: regenerate via header card

### "401 Unauthorized" or "403 Forbidden"
- Token expired or rotated: generate new token
- Token is `P3D_API_KEY` not MCP token: use the personal MCP token from header card
- Header format: must be `Authorization: Bearer <token>` (case-sensitive)

### Tools not appearing
- Cache TTL: wait 30s or restart MCP client
- Server version mismatch: update ForMesh3D server
- Network proxy stripping headers: check proxy config

### File downloads
- With the local `fm3d` bridge, call `download_asset(file_id, destination_path)` using a local absolute path or `file://` URI.
- The bridge streams every file size over HTTPS in 8 MiB chunks and saves it directly to disk; no file Base64 is sent through MCP.
- Direct remote MCP clients receive the existing relative backend download route. It is not a signed URL and has no per-download ticket or MCP bearer check; resolve it against the same trusted HTTPS server origin and keep the backend behind a trusted reverse proxy.
- To convert mesh format during download, pass `format` parameter: `download_asset(file_id, destination_path="/out.obj", format="obj")`.

## Security notes

- Never commit tokens to version control
- Use environment variables or secret managers for CI/CD
- Rotate tokens periodically via the header card
- Keep the ForMesh3D web UI private (token management has same-origin CSRF protection only)
- Use HTTPS in production; plain HTTP only for local loopback development
- The MCP listener port (8765) should not be exposed publicly — use a reverse proxy
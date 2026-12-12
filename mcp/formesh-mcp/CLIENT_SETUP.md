# MCP Client Setup for ForMesh3D

Connect an MCP client to `https://your-host/mcp`. For local development, use `http://127.0.0.1:8765/mcp`.

## Prerequisites

1. ForMesh3D running with MCP enabled.
2. A personal MCP Bearer token generated from the Studio header.
3. An MCP client that supports Streamable HTTP.

## Generate or rotate the token

1. Open the ForMesh3D Studio.
2. Select the **MCP** control in the header.
3. Choose **Generate Token**.
4. Copy the plaintext token from the one-time display.
5. Use **Rotate Token** to invalidate the previous token and issue a replacement.

The MCP token is not the backend `P3D_API_KEY`. Never put either secret in a repository, URL, or public client configuration.

## Client configurations

### Cursor

Add to `~/.cursor/mcp.json`:

~~~json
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
~~~

### Claude Code

~~~bash
claude mcp add --transport http --scope user formesh3d \
  --header "Authorization: Bearer YOUR_TOKEN_HERE" \
  https://your-host/mcp
~~~

Or add an HTTP server entry to `~/.claude.json`:

~~~json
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
~~~

### VS Code / GitHub Copilot

Use the MCP configuration format supported by the installed VS Code version:

~~~json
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
~~~

### OpenCode

Add an HTTP server entry to `~/.config/opencode/opencode.json`:

~~~json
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
~~~

Other MCP clients use the same Streamable HTTP endpoint and Bearer header. Check the client's current configuration format.

## Local file transfer

The `upload(file_path)` MCP tool reads a path visible to the MCP server process. A remote MCP client cannot use it to read an arbitrary path on the client's own computer.

For remote client-side files, use the authenticated multipart route on the MCP proxy or a compatible local bridge. On the standalone port 8765 the route is `POST /upload`; through the FastAPI-mounted MCP app it is `POST /mcp/upload`. It requires `Authorization: Bearer <token>` and accepts a multipart `file` field plus optional `workspace_id`. It supports image files up to 50 MiB and mesh files up to 200 MiB.

The `download_asset(file_id, destination_path?)` tool returns a relative path under the MCP proxy. On the standalone port 8765, request `/api/v1/file-upload/download/{file_id}`. Through the FastAPI-mounted MCP app, request `/mcp/api/v1/file-upload/download/{file_id}`. The local bridge uses the optional destination path to save the file. Direct HTTP clients must include the Bearer token. The MCP download proxy streams from the backend; it is not a public unauthenticated FastAPI URL.

The MCP tool downloads the original file format. It does not accept a `format` conversion parameter. Thumbnails are returned as Base64 and are limited to 5 MiB.

## Verify the connection

1. Confirm that the MCP client discovers the ForMesh3D tools.
2. Call `backend_health` and verify the backend responds.
3. Call `list_features` and `list_models` to inspect current capabilities and model readiness.
4. Upload a small test image or mesh using a path available to the MCP server or the authenticated multipart route.
5. Retrieve metadata and a thumbnail for the returned file ID.
6. For a download test, use `download_asset` and request the relative path through the MCP proxy with the Bearer header.

## Common issues

### 404 when connecting

- Check that `FORMESH_MCP_ENABLED=true`.
- Confirm that the URL path is exactly `/mcp`.
- Verify that the token is configured and copied correctly.

### 401 or 403

- The token may have been rotated. Generate or copy the active token again.
- Do not use `P3D_API_KEY` in place of the personal MCP token.
- Check that the header uses `Authorization: Bearer <token>`.

### Tools are missing

- Confirm that the server is running the expected branch and version.
- Refresh or restart the MCP client so it requests `tools/list` again.
- Check the MCP process logs and backend health.

### Downloads fail

- Ensure the client resolves the relative download path against the same MCP origin.
- Include the personal Bearer token on the download request.
- Check that the file ID exists and the backend can access the associated asset.
- Use HTTPS for remote access. Plain HTTP is intended only for local loopback development.

## Security notes

- Never commit tokens.
- Rotate a token if it may have been exposed.
- Keep the Studio UI and FastAPI backend private unless their exposure is explicitly intended.
- Put the standalone MCP proxy behind a trusted HTTPS reverse proxy for public use.
- The public Host/Origin wildcard mode does not remove the mandatory Bearer check.

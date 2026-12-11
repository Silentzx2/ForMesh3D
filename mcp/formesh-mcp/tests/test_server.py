from __future__ import annotations

import asyncio
import json

import httpx
from fastmcp import FastMCP

from config import MCPConfig
from server import _proxy_connection, build_http_app, build_server


def test_cors_preflight_allows_only_configured_origin() -> None:
    config = MCPConfig(
        enabled=True,
        token="x" * 32,
        allowed_hosts=("localhost",),
        allowed_origins=("https://studio.example",),
    )
    app = build_http_app(FastMCP("ForMesh3D test"), config)

    async def _run() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://localhost",
        ) as client:
            allowed = await client.options(
                "/mcp",
                headers={
                    "Origin": "https://studio.example",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": (
                        "authorization,content-type,mcp-protocol-version,mcp-session-id"
                    ),
                },
            )
            assert allowed.status_code == 200
            assert allowed.headers["access-control-allow-origin"] == "https://studio.example"
            assert "mcp-session-id" in allowed.headers["access-control-allow-headers"].lower()

            rejected = await client.options(
                "/mcp",
                headers={
                    "Origin": "https://untrusted.example",
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert rejected.status_code >= 400
            assert "access-control-allow-origin" not in rejected.headers

    asyncio.run(_run())


def _rpc_result(response: httpx.Response) -> dict:
    if "text/event-stream" in response.headers.get("content-type", ""):
        for line in response.text.splitlines():
            if line.startswith("data:"):
                return json.loads(line.partition(":")[2].strip())
        raise AssertionError("MCP response did not contain a JSON-RPC data event")
    return response.json()


def test_streamable_http_authenticates_and_lists_registered_tools() -> None:
    token = "m" * 32
    config = MCPConfig(
        enabled=True,
        token=token,
        allowed_hosts=("localhost",),
    )
    app = build_http_app(build_server(config), config)
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "mcp-ci-test", "version": "1.0"},
        },
    }
    accept = "application/json, text/event-stream"

    async def _run() -> None:
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://localhost",
                follow_redirects=True,
            ) as client:
                unauthorized = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={"Accept": accept},
                )
                assert unauthorized.status_code == 404

                unauthorized_get = await client.get(
                    "/mcp",
                    headers={"Accept": "text/event-stream"},
                )
                assert unauthorized_get.status_code == 404

                invalid_token = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={"Accept": accept, "Authorization": "Bearer " + "x" * 43},
                )
                assert invalid_token.status_code == 404

                initialized = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={"Accept": accept, "Authorization": f"Bearer {token}"},
                )
                assert initialized.status_code == 200
                init_payload = _rpc_result(initialized)
                protocol_version = init_payload["result"]["protocolVersion"]
                instructions = init_payload["result"].get("instructions", "")
                assert "parallel" in instructions.lower()
                assert "remote" in instructions.lower()

                headers = {
                    "Accept": accept,
                    "Authorization": f"Bearer {token}",
                    "Mcp-Protocol-Version": protocol_version,
                }
                session_id = initialized.headers.get("Mcp-Session-Id")
                if session_id:
                    headers["Mcp-Session-Id"] = session_id

                listed = await client.post(
                    "/mcp",
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                    headers=headers,
                )
                assert listed.status_code == 200
                listed_tools = _rpc_result(listed)["result"]["tools"]
                tool_names = {item["name"] for item in listed_tools}
                assert len(listed_tools) == 30
                assert {
                    "backend_health",
                    "upload",
                    "run_workflow",
                    "get_resource_status",
                    "generate_mesh_tool",
                    "generate_motion_tool",
                } <= tool_names
                by_name = {tool["name"]: tool for tool in listed_tools}
                assert by_name["upload"]["inputSchema"]["required"] == ["file_path"]
                for tool in listed_tools:
                    properties = tool.get("inputSchema", {}).get("properties", {})
                    assert "available_vram_mb" not in properties

    asyncio.run(_run())



def test_locked_mcp_listener_returns_404_without_a_token() -> None:
    config = MCPConfig(
        enabled=False,
        token=None,
        allowed_hosts=("localhost",),
    )
    app = build_http_app(build_server(config), config)
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "locked-mcp-test", "version": "1.0"},
        },
    }

    async def _run() -> None:
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://localhost",
            ) as client:
                response = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={"Accept": "application/json, text/event-stream"},
                )
                assert response.status_code == 404
                assert response.json() == {"detail": "Not Found"}

                health = await client.get("/health")
                assert health.status_code == 200

    asyncio.run(_run())


def test_public_mcp_transport_still_requires_bearer_token() -> None:
    token = "p" * 48
    config = MCPConfig(
        enabled=True,
        token=token,
        allowed_hosts=("*",),
        allowed_origins=("*",),
    )
    app = build_http_app(build_server(config), config)
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "public-auth-test", "version": "1.0"},
        },
    }
    accept = "application/json, text/event-stream"

    async def _run() -> None:
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://public.example",
            ) as client:
                preflight = await client.options(
                    "/mcp",
                    headers={
                        "Origin": "https://any-public-origin.example",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    },
                )
                assert preflight.status_code == 200
                assert preflight.headers["access-control-allow-origin"] == "*"

                for method, params in (
                    ("initialize", initialize["params"]),
                    ("tools/list", {}),
                    ("tools/call", {"name": "backend_health", "arguments": {}}),
                ):
                    response = await client.post(
                        "/mcp",
                        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
                        headers={"Accept": accept, "Origin": "https://any-public-origin.example"},
                    )
                    assert response.status_code == 404
                    assert response.json() == {"detail": "Not Found"}

                authorized = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={
                        "Accept": accept,
                        "Authorization": f"Bearer {token}",
                        "Origin": "https://any-public-origin.example",
                    },
                )
                assert authorized.status_code == 200

    asyncio.run(_run())


def test_public_mcp_listener_without_configured_token_fails_closed(tmp_path) -> None:
    config = MCPConfig(
        enabled=True,
        token=None,
        allowed_hosts=("*",),
        allowed_origins=("*",),
        env_file=tmp_path / ".env",
    )
    app = build_http_app(build_server(config), config)
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "token-not-configured-test", "version": "1.0"},
        },
    }

    async def _run() -> None:
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://public.example",
            ) as client:
                response = await client.post(
                    "/mcp",
                    json=initialize,
                    headers={"Accept": "application/json, text/event-stream"},
                )
                assert response.status_code == 404
                assert response.json() == {"detail": "Not Found"}

    asyncio.run(_run())



def test_mcp_tcp_proxy_forwards_authorization_and_response() -> None:
    token = "proxy-token-" + "x" * 40

    async def _run() -> None:
        received: list[bytes] = []

        async def upstream_handler(
            reader: asyncio.StreamReader,
            writer: asyncio.StreamWriter,
        ) -> None:
            received.append(await reader.readuntil(b"\r\n\r\n"))
            writer.write(
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Length: 2\r\n"
                b"Connection: close\r\n\r\n"
                b"ok"
            )
            await writer.drain()
            writer.close()
            await writer.wait_closed()

        upstream = await asyncio.start_server(
            upstream_handler, host="127.0.0.1", port=0
        )
        assert upstream.sockets is not None
        upstream_port = upstream.sockets[0].getsockname()[1]
        proxy = await asyncio.start_server(
            lambda reader, writer: _proxy_connection(
                reader, writer, "127.0.0.1", upstream_port
            ),
            host="127.0.0.1",
            port=0,
        )
        assert proxy.sockets is not None
        proxy_port = proxy.sockets[0].getsockname()[1]
        try:
            reader, writer = await asyncio.open_connection("127.0.0.1", proxy_port)
            writer.write(
                b"POST /mcp HTTP/1.1\r\n"
                b"Host: mcp.example\r\n"
                + f"Authorization: Bearer {token}\r\n".encode()
                + b"Content-Length: 0\r\n\r\n"
            )
            await writer.drain()
            writer.write_eof()
            response = await reader.read()
            assert b"HTTP/1.1 200 OK" in response
            assert response.endswith(b"ok")
            assert len(received) == 1
            assert f"Authorization: Bearer {token}".encode() in received[0]
        finally:
            proxy.close()
            upstream.close()
            await proxy.wait_closed()
            await upstream.wait_closed()

    asyncio.run(_run())

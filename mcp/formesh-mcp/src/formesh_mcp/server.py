"""FastMCP server construction and Streamable HTTP entry point."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from starlette.requests import Request
from starlette.responses import JSONResponse

from formesh_mcp import __version__
from formesh_mcp.auth import PersonalTokenVerifier
from formesh_mcp.backend.client import BackendClient
from formesh_mcp.backend.errors import BackendError
from formesh_mcp.config import MCPConfig
from formesh_mcp.tools.register import register_tools

logger = logging.getLogger("formesh_mcp")


def _raise_tool_error(error: BackendError) -> None:
    raise ToolError(error.message) from error


def build_server(config: MCPConfig) -> FastMCP:
    if not config.enabled or not config.token:
        raise ValueError("MCP server is disabled or its token is missing")

    backend = BackendClient(
        base_url=config.backend_url,
        api_key=config.backend_api_key,
    )

    @asynccontextmanager
    async def lifespan(_server: FastMCP):
        try:
            yield {}
        finally:
            await backend.close()

    server = FastMCP(
        name="ForMesh3D",
        instructions=(
            "Operate the user's ForMesh3D instance through the existing FastAPI API. "
            "Use canonical IDs returned by tools. Generation jobs are asynchronous."
        ),
        version=__version__,
        auth=PersonalTokenVerifier(config.token),
        lifespan=lifespan,
        mask_error_details=True,
    )

    @server.tool()
    async def backend_health() -> dict:
        """Check whether the existing ForMesh3D FastAPI backend is reachable."""
        try:
            return await backend.request_json("GET", "/api/v1/system/health")
        except BackendError as exc:
            _raise_tool_error(exc)

    @server.custom_route("/health", methods=["GET"], include_in_schema=False)
    async def process_health(_request: Request) -> JSONResponse:
        # Deliberately returns no configuration, host, token, or backend details.
        return JSONResponse({"status": "ok", "service": "formesh-mcp", "version": __version__})

    register_tools(server, backend)
    return server


def main() -> int:
    config = MCPConfig.from_env()
    if not config.enabled:
        logger.info("MCP is disabled; no listener will be started")
        return 0

    server = build_server(config)
    logger.info(
        "Starting ForMesh3D MCP on %s:%s (Streamable HTTP); credentials are not logged",
        config.host,
        config.port,
    )
    server.run(
        transport="streamable-http",
        host=config.host,
        port=config.port,
        path="/mcp",
        host_origin_protection=True,
        allowed_hosts=list(config.allowed_hosts),
        allowed_origins=list(config.allowed_origins),
        show_banner=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

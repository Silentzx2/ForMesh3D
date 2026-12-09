"""FastMCP server construction and Streamable HTTP entry point."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
import uvicorn

from version import __version__
from auth import PersonalTokenVerifier
from backend.client import BackendClient
from backend.errors import BackendError
from config import MCPConfig
from tools.register import register_tools

logger = logging.getLogger("formesh_mcp")


def _raise_tool_error(error: BackendError) -> None:
    raise ToolError(error.message) from error


class HideMCPAuthFailuresMiddleware(BaseHTTPMiddleware):
    """Return an indistinguishable 404 for unauthenticated MCP transport requests."""

    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if request.url.path.rstrip("/") == "/mcp" and response.status_code in {401, 403, 405, 421}:
            return JSONResponse(
                {"detail": "Not Found"},
                status_code=404,
                headers={"Cache-Control": "no-store"},
            )
        return response


def build_server(config: MCPConfig) -> FastMCP:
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
        auth=PersonalTokenVerifier(config.token, config.enabled, config.env_file),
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


def build_http_app(server: FastMCP, config: MCPConfig, path: str = "/mcp"):
    """Build the Streamable HTTP ASGI app with exact-origin browser CORS when configured."""
    middleware = [Middleware(HideMCPAuthFailuresMiddleware)]
    if config.allowed_origins:
        middleware.append(
            Middleware(
                CORSMiddleware,
                allow_origins=list(config.allowed_origins),
                allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
                allow_headers=[
                    "Accept",
                    "Authorization",
                    "Content-Type",
                    "Mcp-Protocol-Version",
                    "Mcp-Session-Id",
                    "Last-Event-ID",
                ],
                expose_headers=["Mcp-Session-Id"],
                allow_credentials=False,
                max_age=600,
            )
        )
    return server.http_app(
        path=path,
        middleware=middleware,
        stateless_http=True,
        host_origin_protection=True,
        allowed_hosts=list(config.allowed_hosts),
        allowed_origins=list(config.allowed_origins),
    )


def main() -> int:
    config = MCPConfig.from_env()
    if not config.enabled:
        logger.info("MCP listener is locked; /mcp returns 404 until a token is generated")

    server = build_server(config)
    logger.info(
        "Starting ForMesh3D MCP on %s:%s (Streamable HTTP); credentials are not logged",
        config.host,
        config.port,
    )
    uvicorn.run(
        build_http_app(server, config),
        host=config.host,
        port=config.port,
        log_level="info",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

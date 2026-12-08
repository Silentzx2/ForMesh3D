"""Register the reviewed MCP tool allowlist."""

from fastmcp import FastMCP

from formesh_mcp.backend.client import BackendClient
from .assets import register_asset_tools
from .discovery import register_discovery_tools
from .jobs import register_job_tools
from .workflows import register_workflow_tools
from .workspaces import register_workspace_tools


def register_tools(server: FastMCP, backend: BackendClient) -> None:
    register_discovery_tools(server, backend)
    register_job_tools(server, backend)
    register_workspace_tools(server, backend)
    register_workflow_tools(server, backend)
    register_asset_tools(server, backend)

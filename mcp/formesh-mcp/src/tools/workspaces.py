"""Workspace and asset metadata discovery tools."""

from __future__ import annotations

import logging
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, pick_fields, safe_asset, validate_id

logger = logging.getLogger(__name__)


def register_workspace_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def get_workspace(workspace_id: str) -> dict[str, Any]:
        """Get workspace state, its assets, and recent operations without filesystem paths."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        payload = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/system/workspace/{safe_workspace_id}"
            )
        )
        if not isinstance(payload, dict):
            return {"workspace_id": workspace_id, "available": False}
        assets = payload.get("assets")
        operations = payload.get("operations")
        return {
            **pick_fields(
                payload,
                (
                    "workspace_id",
                    "name",
                    "status",
                    "active_mesh_asset_id",
                    "created_at",
                    "updated_at",
                ),
            ),
            "assets": [safe_asset(item) for item in assets[:500]]
            if isinstance(assets, list)
            else [],
            "operations": [
                pick_fields(
                    item,
                    (
                        "operation_id",
                        "operation_type",
                        "execution_status",
                        "persistence_status",
                        "progress",
                        "created_at",
                        "completed_at",
                    ),
                )
                for item in operations[:200]
            ]
            if isinstance(operations, list)
            else [],
        }

    @server.tool()
    async def create_workspace(workspace_id: str, name: str | None = None) -> dict[str, Any]:
        """Create a new workspace (idempotent) with its storage directory tree."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_name = name or workspace_id

        try:
            # Create DB row via backend API (avoids importing scheduler internals)
            result = await backend_call(
                backend.request_json(
                    "POST", "/api/v1/workspaces",
                    payload={"workspace_id": safe_workspace_id, "name": safe_name},
                )
            )
            return result
        except Exception as exc:
            # MCP-14: log server-side, return generic message (no raw exception leakage)
            logger.error("Failed to create workspace %s: %s", safe_workspace_id, exc)
            raise ToolError("Failed to create workspace") from exc

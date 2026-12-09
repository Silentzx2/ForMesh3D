"""Workspace and asset metadata discovery tools."""

from __future__ import annotations

from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, pick_fields, safe_asset, validate_id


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
        """Create a new workspace (idempotent). Returns the workspace record."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_name = name or workspace_id
        
        # Use internal backend client to access database
        from core.scheduler.database_manager import DatabaseManager
        
        try:
            db = DatabaseManager()
            ws = db.create_workspace(
                workspace_id=safe_workspace_id,
                name=safe_name
            )
            return {
                "workspace_id": ws.workspace_id,
                "name": ws.name,
                "status": ws.status.value if hasattr(ws.status, 'value') else str(ws.status),
                "created_at": ws.created_at.isoformat() if ws.created_at else None,
                "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
            }
        except Exception as exc:
            raise ToolError(f"Failed to create workspace: {exc}") from exc

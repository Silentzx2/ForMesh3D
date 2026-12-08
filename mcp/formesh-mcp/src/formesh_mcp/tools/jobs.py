"""Canonical job and operation status tools."""

from __future__ import annotations

from typing import Any

from fastmcp import FastMCP

from formesh_mcp.backend.client import BackendClient
from .common import backend_call, pick_fields, safe_error, validate_id


def _safe_status(payload: Any, requested_id: str) -> dict[str, Any]:
    result = pick_fields(
        payload,
        (
            "job_id",
            "operation_id",
            "workspace_id",
            "operation_type",
            "status",
            "execution_status",
            "persistence_status",
            "progress",
            "stage",
            "created_at",
            "completed_at",
            "api_version",
        ),
    )
    result["requested_id"] = requested_id
    error = safe_error(payload.get("error")) if isinstance(payload, dict) else None
    if error:
        result["error"] = error
    return result


def register_job_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def get_job_status(job_id: str) -> dict[str, Any]:
        """Read a scheduler job by its canonical Job ID; does not start or cancel work."""
        safe_job_id = validate_id(job_id, "job_id")
        payload = await backend_call(
            backend.request_json("GET", f"/api/v1/system/jobs/{safe_job_id}")
        )
        return _safe_status(payload, job_id)

    @server.tool()
    async def get_operation_status(operation_id: str) -> dict[str, Any]:
        """Read the SQLite-backed workspace operation using its canonical Operation ID."""
        safe_operation_id = validate_id(operation_id, "operation_id")
        payload = await backend_call(
            backend.request_json(
                "GET",
                f"/api/v1/system/workspace/operations/{safe_operation_id}",
            )
        )
        return _safe_status(payload, operation_id)

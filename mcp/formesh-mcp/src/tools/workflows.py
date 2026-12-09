"""Validated workflow tools; run requests require backend idempotency keys."""

from __future__ import annotations

import re
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import (
    backend_call,
    pick_fields,
    safe_attempts,
    safe_run,
    validate_id,
)

_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")


def _validate_workflow_source(
    workflow_id: str | None, definition: dict[str, Any] | None
) -> str | None:
    """Require exactly one source while preserving empty definitions for backend validation."""
    has_workflow_id = workflow_id is not None
    has_definition = definition is not None
    if has_workflow_id == has_definition:
        raise ToolError("Provide exactly one of workflow_id or definition")
    return validate_id(workflow_id, "workflow_id") if has_workflow_id else None


def _required_run(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or not isinstance(value.get("run_id"), str) or not value["run_id"]:
        raise ToolError("ForMesh3D backend returned an invalid workflow run")
    return safe_run(value)


def _required_attempts(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise ToolError("ForMesh3D backend returned invalid workflow attempts")
    return safe_attempts(value)


def register_workflow_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def workflow_catalog() -> dict[str, Any]:
        """Read the backend workflow node catalog and supported node schemas."""
        result = await backend_call(
            backend.request_json("GET", "/api/v1/workflows/catalog")
        )
        return result if isinstance(result, dict) else {"nodes": result}

    @server.tool()
    async def list_workflows(
        workspace_id: str | None = None, limit: int = 50
    ) -> dict[str, Any]:
        """List saved workflow definitions, optionally filtered by workspace."""
        if not 1 <= limit <= 200:
            raise ToolError("limit must be between 1 and 200")
        params: dict[str, Any] = {"limit": limit}
        if workspace_id:
            params["workspace_id"] = validate_id(workspace_id, "workspace_id")
        result = await backend_call(
            backend.request_json("GET", "/api/v1/workflows", params=params)
        )
        return result if isinstance(result, dict) else {"workflows": result}

    @server.tool()
    async def get_workflow(workflow_id: str) -> dict[str, Any]:
        """Read a saved workflow definition and its current revision."""
        safe_workflow_id = validate_id(workflow_id, "workflow_id")
        result = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/workflows/{safe_workflow_id}"
            )
        )
        return result if isinstance(result, dict) else {"workflow": result}

    @server.tool()
    async def validate_workflow(
        definition: dict[str, Any],
        workspace_id: str | None = None,
        runtime_inputs: dict[str, Any] | None = None,
        require_model_weights: bool = True,
    ) -> dict[str, Any]:
        """Validate a workflow graph against the live backend catalog and workspace."""
        payload: dict[str, Any] = {
            "definition": definition,
            "require_model_weights": require_model_weights,
        }
        if workspace_id:
            payload["workspace_id"] = validate_id(workspace_id, "workspace_id")
        if runtime_inputs is not None:
            payload["runtime_inputs"] = runtime_inputs
        result = await backend_call(
            backend.request_json(
                "POST", "/api/v1/workflows/validate", payload=payload
            )
        )
        return result if isinstance(result, dict) else {"validation": result}

    @server.tool()
    async def run_workflow(
        workspace_id: str,
        idempotency_key: str,
        workflow_id: str | None = None,
        definition: dict[str, Any] | None = None,
        runtime_inputs: dict[str, Any] | None = None,
        require_model_weights: bool = True,
    ) -> dict[str, Any]:
        """Start a validated workflow asynchronously. Reuse the same idempotency_key for retries."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_workflow_id = _validate_workflow_source(workflow_id, definition)
        if not _IDEMPOTENCY_KEY.fullmatch(idempotency_key):
            raise ToolError("idempotency_key must be 8-128 safe characters")
        payload: dict[str, Any] = {
            "workspace_id": safe_workspace_id,
            "idempotency_key": idempotency_key,
            "require_model_weights": require_model_weights,
        }
        if safe_workflow_id is not None:
            payload["workflow_id"] = safe_workflow_id
        else:
            payload["definition"] = definition
        if runtime_inputs is not None:
            payload["runtime_inputs"] = runtime_inputs
        result = await backend_call(
            backend.request_json(
                "POST", "/api/v1/workflows/runs", payload=payload
            )
        )
        if not isinstance(result, dict):
            raise ToolError("ForMesh3D backend returned an invalid workflow run response")
        return {
            "run": _required_run(result.get("run")),
            "attempts": _required_attempts(result.get("attempts")),
            "deduplicated": bool(result.get("deduplicated", False)),
        }

    @server.tool()
    async def list_workflow_runs(
        workspace_id: str | None = None,
        workflow_id: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        """List recent workflow runs with bounded pagination."""
        if not 1 <= limit <= 200:
            raise ToolError("limit must be between 1 and 200")
        params: dict[str, Any] = {"limit": limit}
        if workspace_id:
            params["workspace_id"] = validate_id(workspace_id, "workspace_id")
        if workflow_id:
            params["workflow_id"] = validate_id(workflow_id, "workflow_id")
        result = await backend_call(
            backend.request_json(
                "GET", "/api/v1/workflows/runs", params=params
            )
        )
        if not isinstance(result, dict) or not isinstance(result.get("runs"), list):
            raise ToolError("ForMesh3D backend returned an invalid workflow run list")
        return {"runs": [safe_run(item) for item in result["runs"][:200]]}

    @server.tool()
    async def get_workflow_run(run_id: str) -> dict[str, Any]:
        """Read the state and bounded attempt summaries for a workflow run."""
        safe_run_id = validate_id(run_id, "run_id")
        result = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/workflows/runs/{safe_run_id}"
            )
        )
        if not isinstance(result, dict):
            raise ToolError("ForMesh3D backend returned an invalid workflow run response")
        return {
            "run": _required_run(result.get("run")),
            "attempts": _required_attempts(result.get("attempts")),
        }

    @server.tool()
    async def cancel_workflow_run(run_id: str) -> dict[str, Any]:
        """Cancel a running workflow using the backend workflow state machine."""
        safe_run_id = validate_id(run_id, "run_id")
        result = await backend_call(
            backend.request_json(
                "POST", f"/api/v1/workflows/runs/{safe_run_id}/cancel"
            )
        )
        if not isinstance(result, dict):
            raise ToolError("ForMesh3D backend returned an invalid workflow cancellation response")
        # MCP-20: surface already-completed runs instead of returning success
        run_data = result.get("run", {})
        if isinstance(run_data, dict) and run_data.get("status") == "completed":
            return {"run": _required_run(run_data), "cancelled": False, "reason": "already completed"}
        return {"run": _required_run(result.get("run")), "cancelled": True}

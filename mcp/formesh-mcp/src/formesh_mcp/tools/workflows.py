"""Validated workflow tools; run requests require backend idempotency keys."""

from __future__ import annotations

import re
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from formesh_mcp.backend.client import BackendClient
from .common import (
    backend_call,
    pick_fields,
    safe_attempts,
    safe_run,
    validate_id,
)

_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")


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
        if bool(workflow_id) == bool(definition):
            raise ToolError("Provide exactly one of workflow_id or definition")
        if not _IDEMPOTENCY_KEY.fullmatch(idempotency_key):
            raise ToolError("idempotency_key must be 8-128 safe characters")
        payload: dict[str, Any] = {
            "workspace_id": safe_workspace_id,
            "idempotency_key": idempotency_key,
            "require_model_weights": require_model_weights,
        }
        if workflow_id:
            payload["workflow_id"] = validate_id(workflow_id, "workflow_id")
        if definition is not None:
            payload["definition"] = definition
        if runtime_inputs is not None:
            payload["runtime_inputs"] = runtime_inputs
        result = await backend_call(
            backend.request_json(
                "POST", "/api/v1/workflows/runs", payload=payload
            )
        )
        if not isinstance(result, dict):
            return {"result": result}
        return {
            "run": safe_run(result.get("run")),
            "attempts": safe_attempts(result.get("attempts")),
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
        runs = result.get("runs", []) if isinstance(result, dict) else []
        return {"runs": [safe_run(item) for item in runs[:200]]}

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
            return {"run_id": run_id, "available": False}
        return {
            "run": safe_run(result.get("run")),
            "attempts": safe_attempts(result.get("attempts")),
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
        run = result.get("run") if isinstance(result, dict) else None
        return {"run": safe_run(run)}

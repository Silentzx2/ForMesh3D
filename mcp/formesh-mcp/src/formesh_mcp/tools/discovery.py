"""Read-only model and capability discovery tools."""

from __future__ import annotations

from typing import Any

from fastmcp import FastMCP

from formesh_mcp.backend.client import BackendClient
from .common import backend_call, validate_id

_MODEL_FIELDS = (
    "id",
    "feature",
    "name",
    "label",
    "description",
    "model_name",
    "model_type",
    "ui_label",
    "ui_tag",
    "ui_note",
    "ui_badge",
    "enabled",
    "default_for_feature",
    "status",
    "weights_available",
    "weights_downloadable",
    "readiness_reason",
    "cuda_available",
    "vram_requirement",
    "max_workers",
    "supported_inputs",
    "supported_outputs",
    "capabilities",
    "parameters",
    "default_parameters",
)

_MODEL_LIST_FIELDS = (
    "api_version",
    "feature",
    "models",
    "weights_status",
    "available_models",
    "model_details",
    "postprocessing",
    "total_features",
    "total_models",
)


def sanitize_model_list(payload: Any) -> dict[str, Any]:
    """Remove internal filesystem paths and retain only documented model metadata."""
    if not isinstance(payload, dict):
        return {"models": payload if isinstance(payload, list) else []}

    result = {key: payload[key] for key in _MODEL_LIST_FIELDS if key in payload}
    details = payload.get("model_details")
    if isinstance(details, dict):
        result["model_details"] = {
            str(model_id): {
                key: value[key]
                for key in _MODEL_FIELDS
                if isinstance(value, dict) and key in value
            }
            for model_id, value in details.items()
        }
    return result


def register_discovery_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def list_models(feature: str | None = None) -> dict[str, Any]:
        """List configured models and backend-reported runtime readiness."""
        params = {"feature": feature} if feature else None
        result = await backend_call(
            backend.request_json("GET", "/api/v1/models", params=params)
        )
        return sanitize_model_list(result)

    @server.tool()
    async def get_model_parameters(model_id: str) -> dict[str, Any]:
        """Get the current backend parameter schema for one canonical model ID."""
        safe_model_id = validate_id(model_id, "model_id")
        result = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/models/{safe_model_id}/parameters"
            )
        )
        return result if isinstance(result, dict) else {"parameters": result}

    @server.tool()
    async def list_features() -> dict[str, Any]:
        """List backend-supported feature groups and their model IDs."""
        result = await backend_call(
            backend.request_json("GET", "/api/v1/features")
        )
        return result if isinstance(result, dict) else {"features": result}

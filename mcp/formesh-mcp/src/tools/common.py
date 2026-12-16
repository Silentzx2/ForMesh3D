"""Shared validation and safe output helpers for MCP tools."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

from fastmcp.exceptions import ToolError

from backend.errors import BackendError, redact_sensitive_text

_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def validate_id(value: str, label: str) -> str:
    if not _SAFE_ID.fullmatch(value):
        raise ToolError(f"{label} has an invalid format")
    return quote(value, safe="")


async def backend_call(awaitable: Any) -> Any:
    try:
        return await awaitable
    except BackendError as exc:
        raise ToolError(exc.message) from exc


def pick_fields(value: Any, allowed: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    return {key: value[key] for key in allowed if key in value}


def safe_error(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    original = value
    value = redact_sensitive_text(value)
    # If it's an auth header, token param, or password field - return generic to avoid any auth leakage
    if re.search(r'(?i)(authorization\s+bearer|token\s*=|password\s*=)', original):
        return "The operation failed. Inspect the ForMesh3D UI for details."
    # If secrets were redacted, return the redacted message (truncated)
    if "[REDACTED]" in value:
        return value[:500]
    # If it contains path separators that could leak internal paths
    if "/" in value or "\\" in value:
        return "The operation failed. Inspect the ForMesh3D UI for details."
    return value[:500]


def safe_asset(value: Any) -> dict[str, Any]:
    return pick_fields(
        value,
        (
            "asset_id",
            "file_id",
            "workspace_id",
            "original_filename",
            "filename",
            "file_type",
            "asset_type",
            "status",
            "byte_size",
            "file_size_bytes",
            "file_size_mb",
            "created_at",
            "upload_time",
            "thumbnail_url",
            "is_available",
        ),
    )


def safe_run(value: Any) -> dict[str, Any]:
    result = pick_fields(
        value,
        (
            "run_id",
            "id",
            "workflow_id",
            "workspace_id",
            "status",
            "created_at",
            "started_at",
            "completed_at",
            "updated_at",
            "current_node_id",
            "progress",
        ),
    )
    error = safe_error(value.get("error")) if isinstance(value, dict) else None
    if error:
        result["error"] = error
    return result


def strip_internal_paths(value: Any) -> Any:
    """Recursively remove backend filesystem path fields from tool output."""
    if isinstance(value, dict):
        return {
            key: strip_internal_paths(item)
            for key, item in value.items()
            if key not in {"path", "relative_path"} and not str(key).endswith("_path")
        }
    if isinstance(value, list):
        return [strip_internal_paths(item) for item in value]
    return value


def safe_nested_error(value: Any) -> Any:
    """Keep only a redacted error message/code from an operation error payload."""
    if isinstance(value, str):
        return safe_error(value)
    if not isinstance(value, dict):
        return None
    result: dict[str, Any] = {}
    code = value.get("error_code") or value.get("code")
    if isinstance(code, str) and code.strip():
        result["error_code"] = code.strip()[:80]
    for key in ("message", "detail", "error"):
        cleaned = safe_error(value.get(key))
        if cleaned:
            result["message"] = cleaned
            break
    return result or None


def direct_job_response(
    result: Any,
    fields: tuple[str, ...],
    *,
    next_step: str = "Poll get_job_status(job_id) or get_operation_status(operation_id); do not treat submission as completion.",
) -> dict[str, Any]:
    if not isinstance(result, dict) or not isinstance(result.get("job_id"), str) or not result["job_id"]:
        raise ToolError("ForMesh3D returned an invalid job response")
    output = pick_fields(result, fields)
    output["next_step"] = next_step
    return output


def safe_attempts(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    fields = ("node_id", "node_type", "status", "attempt", "started_at", "completed_at",
              "output_asset_id", "output_file_id", "input_asset_ids")
    output = []
    for item in value[:200]:
        entry = pick_fields(item, fields)
        error = safe_error(item.get("error")) if isinstance(item, dict) else None
        if error:
            entry["error"] = error
        output.append(entry)
    return output

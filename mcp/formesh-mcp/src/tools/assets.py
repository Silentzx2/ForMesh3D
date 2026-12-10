"""Bounded asset upload and retrieval tools."""

from __future__ import annotations

import base64
from pathlib import PurePath
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, pick_fields, validate_id

MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024

_IMAGE_FORMATS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".tga"}
_MESH_FORMATS = {".glb", ".obj", ".fbx", ".ply", ".stl", ".gltf", ".usdz"}


def _validate_upload_metadata(
    filename: str, file_type: str, file_size_bytes: int, workspace_id: str | None
) -> dict[str, Any]:
    """Validate small upload metadata; the backend owns the actual byte-size limits."""
    if (
        not filename
        or len(filename) > 255
        or PurePath(filename).name != filename
        or "/" in filename
        or "\\" in filename
        or any(ord(char) < 32 or ord(char) == 127 for char in filename)
    ):
        raise ToolError("filename must be a plain filename of at most 255 characters")
    if (
        isinstance(file_size_bytes, bool)
        or not isinstance(file_size_bytes, int)
        or file_size_bytes <= 0
    ):
        raise ToolError("file_size_bytes must be a positive integer")
    if file_type == "image":
        allowed = _IMAGE_FORMATS
    elif file_type == "mesh":
        allowed = _MESH_FORMATS
    else:
        allowed = set()
    if PurePath(filename).suffix.lower() not in allowed:
        raise ToolError("file_type or filename extension is not supported")
    payload: dict[str, Any] = {
        "filename": filename,
        "file_type": file_type,
        "file_size_bytes": file_size_bytes,
    }
    if workspace_id is not None:
        payload["workspace_id"] = validate_id(workspace_id, "workspace_id")
    return payload


def register_asset_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def upload(
        filename: str,
        file_type: str,
        file_size_bytes: int,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        """Create a one-time HTTPS upload ticket; file bytes never enter MCP arguments."""
        payload = _validate_upload_metadata(filename, file_type, file_size_bytes, workspace_id)
        result = await backend_call(
            backend.request_json(
                "POST",
                "/api/v1/file-upload/direct-ticket",
                payload=payload,
            )
        )
        if (
            not isinstance(result, dict)
            or not isinstance(result.get("upload_path"), str)
            or not isinstance(result.get("upload_token"), str)
        ):
            raise ToolError("ForMesh3D backend returned an incomplete upload ticket")
        return {
            "upload_path": result["upload_path"],
            "upload_token": result["upload_token"],
            "expires_at": result.get("expires_at"),
            "file_size_bytes": result.get("file_size_bytes"),
        }

    @server.tool(
        name="upload_image",
        description="Deprecated compatibility alias for upload; use upload instead.",
    )
    async def upload_image(
        filename: str,
        file_type: str,
        file_size_bytes: int,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        """Deprecated compatibility alias; creates the same one-time upload ticket."""
        return await upload(filename, file_type, file_size_bytes, workspace_id)

    @server.tool()
    async def get_asset_metadata(file_id: str) -> dict[str, Any]:
        """Read canonical metadata for an uploaded or generated asset."""
        safe_file_id = validate_id(file_id, "file_id")
        result = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/file-upload/metadata/{safe_file_id}"
            )
        )
        return pick_fields(
            result,
            (
                "file_id",
                "filename",
                "file_type",
                "file_size_mb",
                "file_size_bytes",
                "sha256",
                "upload_time",
                "expires_at",
                "is_available",
                "thumbnail_url",
                "workspace_id",
                "asset_id",
            ),
        )

    @server.tool()
    async def get_asset_thumbnail(file_id: str) -> dict[str, Any]:
        """Retrieve a small asset thumbnail as Base64; output is capped at 5 MiB."""
        safe_file_id = validate_id(file_id, "file_id")
        content, content_type = await backend_call(
            backend.download_bytes(
                f"/api/v1/file-upload/thumbnail/{safe_file_id}",
                max_bytes=MAX_THUMBNAIL_BYTES,
            )
        )
        if not content:
            raise ToolError("ForMesh3D backend returned an empty thumbnail")
        return {
            "file_id": file_id,
            "content_type": content_type,
            "size_bytes": len(content),
            "data_base64": base64.b64encode(content).decode("ascii"),
        }

    @server.tool()
    async def download_asset(file_id: str) -> dict[str, Any]:
        """Return the backend streaming route for any available asset."""
        safe_file_id = validate_id(file_id, "file_id")
        metadata = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/file-upload/metadata/{safe_file_id}"
            )
        )
        if not isinstance(metadata, dict) or not metadata.get("is_available", False):
            raise ToolError("Asset is not available")
        return {
            "file_id": safe_file_id,
            "filename": metadata.get("filename"),
            "available": True,
            "download_url": f"/api/v1/file-upload/download/{safe_file_id}",
            "file_size_mb": metadata.get("file_size_mb"),
            "file_size_bytes": metadata.get("file_size_bytes"),
            "sha256": metadata.get("sha256"),
        }

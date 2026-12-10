"""Bounded asset upload and retrieval tools."""

from __future__ import annotations

import base64
import mimetypes
from pathlib import Path, PurePath
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, pick_fields, validate_id

MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024

MAX_IMAGE_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_MESH_UPLOAD_BYTES = 200 * 1024 * 1024

_IMAGE_FORMATS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".tga"}
_MESH_FORMATS = {".glb", ".obj", ".fbx", ".ply", ".stl", ".gltf", ".usdz"}


def _detect_upload_endpoint(filename: str) -> tuple[str, str]:
    """Detect file type from extension and return (endpoint, content_type)."""
    suffix = PurePath(filename).suffix.lower()
    if suffix in _IMAGE_FORMATS:
        content_type, _ = mimetypes.guess_type(filename)
        return "/api/v1/file-upload/image", content_type or "application/octet-stream"
    if suffix in _MESH_FORMATS:
        content_type, _ = mimetypes.guess_type(filename)
        return "/api/v1/file-upload/mesh", content_type or "application/octet-stream"
    raise ToolError(f"Unsupported file extension: {suffix}")


def register_asset_tools(
    server: FastMCP, backend: BackendClient, backend_url: str
) -> None:
    @server.tool()
    async def upload(
        file_path: str,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        """Upload a local image or mesh file directly to the backend.

        Reads the file from `file_path`, auto-detects image vs mesh from the
        extension, and calls /api/v1/file-upload/image or
        /api/v1/file-upload/mesh directly. No ticket system is used.
        """
        path = Path(file_path)
        if not path.is_file():
            raise ToolError(f"File not found: {file_path}")

        filename = path.name
        endpoint, content_type = _detect_upload_endpoint(filename)

        file_size = path.stat().st_size
        if endpoint.endswith("/image") and file_size > MAX_IMAGE_UPLOAD_BYTES:
            raise ToolError(
                f"Image exceeds the {MAX_IMAGE_UPLOAD_BYTES // (1024 * 1024)} MiB limit"
            )
        if endpoint.endswith("/mesh") and file_size > MAX_MESH_UPLOAD_BYTES:
            raise ToolError(
                f"Mesh exceeds the {MAX_MESH_UPLOAD_BYTES // (1024 * 1024)} MiB limit"
            )
        if file_size == 0:
            raise ToolError("File is empty")

        file_handle = open(path, "rb")
        files = {"file": (filename, file_handle, content_type)}
        data: dict[str, Any] = {}
        if workspace_id is not None:
            safe_ws_id = validate_id(workspace_id, "workspace_id")
            data["workspace_id"] = safe_ws_id

        try:
            result = await backend_call(
                backend.request_json("POST", endpoint, files=files, data=data)
            )
        finally:
            file_handle.close()

        if not isinstance(result, dict) or not result.get("file_id"):
            raise ToolError("ForMesh3D backend returned an incomplete upload response")

        return pick_fields(
            result,
            (
                "file_id",
                "workspace_id",
                "asset_id",
                "filename",
                "file_type",
                "file_size_mb",
                "upload_time",
                "expires_at",
                "mesh_stats",
            ),
        )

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
    async def download_asset(
        file_id: str,
        destination_path: str | None = None,
        format: str | None = None,
    ) -> dict[str, Any]:
        """Return the backend streaming route for any available asset, or save locally.

        When ``destination_path`` is omitted, returns metadata only. When provided,
        the local bridge streams the file bytes over HTTPS to the destination path.
        When ``format`` is provided, the backend converts the mesh to that format
        before download (glb, obj, fbx, ply, stl, gltf, usdz).
        """
        safe_file_id = validate_id(file_id, "file_id")
        metadata = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/file-upload/metadata/{safe_file_id}"
            )
        )
        if not isinstance(metadata, dict) or not metadata.get("is_available", False):
            raise ToolError("Asset is not available")
        result = {
            "file_id": safe_file_id,
            "filename": metadata.get("filename"),
            "available": True,
            "download_url": f"{backend_url.rstrip('/')}/api/v1/file-upload/download/{safe_file_id}",
            "file_size_mb": metadata.get("file_size_mb"),
            "file_size_bytes": metadata.get("file_size_bytes"),
            "sha256": metadata.get("sha256"),
        }
        if destination_path is not None:
            result["destination_path"] = destination_path
        if format is not None:
            result["format"] = format
        return result

    @server.tool()
    async def delete_file(file_id: str) -> dict[str, Any]:
        """Delete an uploaded file and its asset record from the backend.

        Calls DELETE /api/v1/file-upload/{file_id}. Removes the file from disk,
        its manifest, thumbnail, and the SQLite asset row (including workspace
        and operation references). Cannot delete generated workflow outputs.
        """
        safe_file_id = validate_id(file_id, "file_id")
        result = await backend_call(
            backend.request_json("DELETE", f"/api/v1/file-upload/{safe_file_id}")
        )
        if not isinstance(result, dict) or not result.get("message"):
            raise ToolError("ForMesh3D backend returned an incomplete delete response")
        return {
            "file_id": safe_file_id,
            "message": result.get("message"),
        }

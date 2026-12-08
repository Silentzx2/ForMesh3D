"""Bounded asset upload and retrieval tools."""

from __future__ import annotations

import base64
import binascii
from pathlib import PurePath

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from formesh_mcp.backend.client import BackendClient
from .common import backend_call, pick_fields, validate_id

MAX_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_ASSET_DOWNLOAD_BYTES = 10 * 1024 * 1024
MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024

_IMAGE_FORMATS = {
    ".png": ("image/png", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
    ".jpg": ("image/jpeg", lambda data: data.startswith(b"\xff\xd8\xff")),
    ".jpeg": ("image/jpeg", lambda data: data.startswith(b"\xff\xd8\xff")),
    ".webp": (
        "image/webp",
        lambda data: len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP",
    ),
}


def _decode_image(filename: str, image_base64: str) -> tuple[str, bytes, str]:
    if not filename or "/" in filename or "\\" in filename:
        raise ToolError("filename must be a plain image filename")
    safe_name = PurePath(filename).name
    suffix = PurePath(safe_name).suffix.lower()
    spec = _IMAGE_FORMATS.get(suffix)
    if spec is None:
        raise ToolError("Only PNG, JPEG, and WebP image uploads are supported")
    if len(image_base64) > ((MAX_IMAGE_UPLOAD_BYTES + 2) // 3) * 4 + 8:
        raise ToolError("Image exceeds the 20 MiB MCP upload limit")
    try:
        content = base64.b64decode(image_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ToolError("image_base64 must contain valid Base64 data") from exc
    if not content or len(content) > MAX_IMAGE_UPLOAD_BYTES:
        raise ToolError("Image must be non-empty and no larger than 20 MiB")
    content_type, signature_check = spec
    if not signature_check(content):
        raise ToolError("Image extension does not match its file signature")
    return safe_name, content, content_type


def register_asset_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def upload_image(filename: str, image_base64: str) -> dict[str, Any]:
        """Upload a bounded PNG/JPEG/WebP image through the existing file-upload API."""
        safe_name, content, content_type = _decode_image(filename, image_base64)
        result = await backend_call(
            backend.request_json(
                "POST",
                "/api/v1/file-upload/image",
                files={"file": (safe_name, content, content_type)},
            )
        )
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
        return {
            "file_id": file_id,
            "content_type": content_type,
            "size_bytes": len(content),
            "data_base64": base64.b64encode(content).decode("ascii"),
        }

    @server.tool()
    async def download_asset(file_id: str) -> dict[str, Any]:
        """Download an asset only when it is at most 10 MiB; larger files need an external download path."""
        safe_file_id = validate_id(file_id, "file_id")
        metadata = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/file-upload/metadata/{safe_file_id}"
            )
        )
        if not isinstance(metadata, dict) or not metadata.get("is_available", False):
            raise ToolError("Asset is not available")
        size_mb = metadata.get("file_size_mb")
        if isinstance(size_mb, (int, float)) and size_mb > 10:
            return {
                "file_id": file_id,
                "available": False,
                "reason": "Large-file handoff is not configured; use the ForMesh3D UI download.",
            }
        content, content_type = await backend_call(
            backend.download_bytes(
                f"/api/v1/file-upload/download/{safe_file_id}",
                max_bytes=MAX_ASSET_DOWNLOAD_BYTES,
            )
        )
        return {
            "file_id": file_id,
            "filename": metadata.get("filename"),
            "content_type": content_type,
            "size_bytes": len(content),
            "data_base64": base64.b64encode(content).decode("ascii"),
        }

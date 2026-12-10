"""Bounded asset upload and retrieval tools."""

from __future__ import annotations

import base64
import binascii
from pathlib import PurePath
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, pick_fields, validate_id

# ponytail: 2 MiB keeps Base64 plus the MCP JSON envelope below FastMCP 3.4.x's 4 MiB body cap; raise only after a tested transport body-limit setting is available.
MAX_IMAGE_UPLOAD_BYTES = 2 * 1024 * 1024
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
    if (
        not filename
        or len(filename) > 255
        or "/" in filename
        or "\\" in filename
        or any(ord(char) < 32 or ord(char) == 127 for char in filename)
    ):
        raise ToolError("filename must be a plain image filename of at most 255 characters")
    safe_name = PurePath(filename).name
    suffix = PurePath(safe_name).suffix.lower()
    spec = _IMAGE_FORMATS.get(suffix)
    if spec is None:
        raise ToolError("Only PNG, JPEG, and WebP image uploads are supported")
    if len(image_base64) > ((MAX_IMAGE_UPLOAD_BYTES + 2) // 3) * 4 + 8:
        raise ToolError("Image exceeds the 2 MiB MCP upload limit")
    try:
        content = base64.b64decode(image_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ToolError("image_base64 must contain valid Base64 data") from exc
    if not content or len(content) > MAX_IMAGE_UPLOAD_BYTES:
        raise ToolError("Image must be non-empty and no larger than 2 MiB")
    content_type, signature_check = spec
    if not signature_check(content):
        raise ToolError("Image extension does not match its file signature")
    return safe_name, content, content_type


def register_asset_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def upload(
        filename: str,
        image_base64: str,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        """Upload a bounded PNG/JPEG/WebP image through the existing file-upload API."""
        safe_name, content, content_type = _decode_image(filename, image_base64)
        data: dict[str, Any] = {}
        if workspace_id:
            safe_ws_id = validate_id(workspace_id, "workspace_id")
            data["workspace_id"] = safe_ws_id
        result = await backend_call(
            backend.request_json(
                "POST",
                "/api/v1/file-upload/image",
                files={"file": (safe_name, content, content_type)},
                data=data,
            )
        )
        if (
            not isinstance(result, dict)
            or not result.get("file_id")
            or not result.get("workspace_id")
            or not result.get("asset_id")
        ):
            raise ToolError("ForMesh3D backend returned an incomplete image upload response")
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

    @server.tool(
        name="upload_image",
        description="Deprecated compatibility alias for upload; use upload instead.",
    )
    async def upload_image(
        filename: str,
        image_base64: str,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        """Deprecated compatibility alias; use upload."""
        return await upload(filename, image_base64, workspace_id)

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
            # MCP-19: provide download URL for large files instead of blocking
            return {
                "file_id": file_id,
                "available": True,
                "download_url": f"/api/v1/file-upload/download/{file_id}",
                "message": "File is larger than 10MB. Use the download URL for streaming.",
                "file_size_mb": size_mb,
            }
        content, content_type = await backend_call(
            backend.download_bytes(
                f"/api/v1/file-upload/download/{safe_file_id}",
                max_bytes=MAX_ASSET_DOWNLOAD_BYTES,
            )
        )
        if not content:
            raise ToolError("ForMesh3D backend returned an empty asset")
        return {
            "file_id": file_id,
            "filename": metadata.get("filename"),
            "content_type": content_type,
            "size_bytes": len(content),
            "data_base64": base64.b64encode(content).decode("ascii"),
        }

from __future__ import annotations

import asyncio

import pytest
from fastmcp.exceptions import ToolError

from tools.assets import _validate_upload_metadata


def test_image_upload_metadata_accepts_backend_supported_formats() -> None:
    result = _validate_upload_metadata("photo.tiff", "image", 50 * 1024 * 1024, None)
    assert result == {
        "filename": "photo.tiff",
        "file_type": "image",
        "file_size_bytes": 50 * 1024 * 1024,
    }


def test_mesh_upload_metadata_accepts_glb_and_workspace() -> None:
    result = _validate_upload_metadata("scene.glb", "mesh", 200 * 1024 * 1024, "ws_123")
    assert result["workspace_id"] == "ws_123"
    assert result["file_type"] == "mesh"


@pytest.mark.parametrize(
    ("filename", "file_type", "size"),
    [
        ("../photo.png", "image", 12),
        ("scene.exe", "mesh", 12),
        ("photo.png", "video", 12),
        ("photo.png", "image", 0),
        ("photo.png", "image", True),
    ],
)
def test_invalid_upload_metadata_is_rejected(
    filename: str, file_type: str, size: int
) -> None:
    with pytest.raises(ToolError):
        _validate_upload_metadata(filename, file_type, size, None)


def test_workspace_id_is_validated() -> None:
    with pytest.raises(ToolError):
        _validate_upload_metadata("photo.png", "image", 12, "../outside")


def test_download_asset_always_returns_streaming_route_without_base64(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tools import assets

    class FakeServer:
        def __init__(self) -> None:
            self.tools = {}

        def tool(self, **options):
            def register(function):
                self.tools[options.get("name", function.__name__)] = function
                return function
            return register

    class FakeBackend:
        async def request_json(self, method: str, path: str):
            assert method == "GET"
            assert path == "/api/v1/file-upload/metadata/file_123"
            return {
                "file_id": "file_123",
                "filename": "scene.glb",
                "file_size_mb": 1.0,
                "is_available": True,
            }

    monkeypatch.setattr(assets, "backend_call", lambda request: request)
    server = FakeServer()
    assets.register_asset_tools(server, FakeBackend())
    result = asyncio.run(server.tools["download_asset"]("file_123"))

    assert result["download_url"] == "/api/v1/file-upload/download/file_123"
    assert result["filename"] == "scene.glb"
    assert "data_base64" not in result

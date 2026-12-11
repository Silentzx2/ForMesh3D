from __future__ import annotations

import asyncio

import pytest
from fastmcp.exceptions import ToolError

from tools.assets import _detect_upload_endpoint


@pytest.mark.parametrize(
    ("filename", "expected_endpoint"),
    [
        ("photo.png", "/api/v1/file-upload/image"),
        ("photo.jpg", "/api/v1/file-upload/image"),
        ("photo.jpeg", "/api/v1/file-upload/image"),
        ("photo.webp", "/api/v1/file-upload/image"),
        ("photo.bmp", "/api/v1/file-upload/image"),
        ("photo.tiff", "/api/v1/file-upload/image"),
        ("photo.tga", "/api/v1/file-upload/image"),
        ("scene.glb", "/api/v1/file-upload/mesh"),
        ("scene.obj", "/api/v1/file-upload/mesh"),
        ("scene.fbx", "/api/v1/file-upload/mesh"),
        ("scene.ply", "/api/v1/file-upload/mesh"),
        ("scene.stl", "/api/v1/file-upload/mesh"),
        ("scene.gltf", "/api/v1/file-upload/mesh"),
        ("scene.usdz", "/api/v1/file-upload/mesh"),
    ],
)
def test_detect_upload_endpoint_maps_extensions(
    filename: str, expected_endpoint: str
) -> None:
    endpoint, content_type = _detect_upload_endpoint(filename)
    assert endpoint == expected_endpoint
    assert content_type is not None


def test_detect_upload_endpoint_rejects_unsupported_extension() -> None:
    with pytest.raises(ToolError):
        _detect_upload_endpoint("scene.exe")


def test_register_asset_tools_registers_upload_tool(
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
        async def request_json(self, method: str, path: str, **kwargs):
            assert method == "POST"
            assert path in ("/api/v1/file-upload/image", "/api/v1/file-upload/mesh")
            return {
                "file_id": "file_123",
                "workspace_id": "ws_123",
                "asset_id": "asset_123",
                "filename": "photo.png",
                "file_type": "image",
                "file_size_mb": 1.0,
            }

    monkeypatch.setattr(assets, "backend_call", lambda request: request)
    server = FakeServer()
    assets.register_asset_tools(server, FakeBackend())
    assert "upload" in server.tools
    assert "upload_image" not in server.tools


def _register_download_tools(monkeypatch: pytest.MonkeyPatch):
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
        async def request_json(self, method: str, path: str, **kwargs):
            assert method == "GET"
            assert path == "/api/v1/file-upload/metadata/file_123"
            return {"is_available": True, "filename": "scene.glb", "file_size_bytes": 10}

    monkeypatch.setattr(assets, "backend_call", lambda request: request)
    server = FakeServer()
    assets.register_asset_tools(server, FakeBackend())
    return server.tools["download_asset"]


def test_download_asset_returns_original_route_without_conversion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    download_asset = _register_download_tools(monkeypatch)
    result = asyncio.run(download_asset("file_123"))
    assert result["download_url"] == "/api/v1/file-upload/download/file_123"
    assert "format" not in result
    with pytest.raises(TypeError):
        download_asset("file_123", None, "obj")

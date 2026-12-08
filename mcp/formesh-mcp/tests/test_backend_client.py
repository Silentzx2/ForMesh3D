from __future__ import annotations

import httpx
import pytest

from formesh_mcp.backend.client import BackendClient
from formesh_mcp.backend.errors import BackendError


@pytest.mark.asyncio
async def test_request_json_uses_backend_contract() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v1/system/health"
        return httpx.Response(200, json={"status": "healthy"})

    client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
    try:
        result = await client.request_json("GET", "/api/v1/system/health")
        assert result == {"status": "healthy"}
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_backend_errors_are_normalized() -> None:
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"detail": "not found"})

    client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
    try:
        with pytest.raises(BackendError) as error:
            await client.request_json("GET", "/missing")
        assert error.value.status_code == 404
        assert error.value.message == "not found"
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_multipart_upload_uses_multipart_body_without_json() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["content-type"].startswith("multipart/form-data;")
        body = await request.aread()
        assert b"sample.png" in body
        assert b"image/png" in body
        return httpx.Response(200, json={"file_id": "asset_123"})

    client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
    try:
        result = await client.request_json(
            "POST",
            "/api/v1/file-upload/image",
            files={"file": ("sample.png", b"png-data", "image/png")},
        )
        assert result == {"file_id": "asset_123"}
    finally:
        await client.close()

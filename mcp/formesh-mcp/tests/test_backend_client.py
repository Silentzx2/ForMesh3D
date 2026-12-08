from __future__ import annotations

import asyncio

import httpx
import pytest

from backend.client import MAX_JSON_RESPONSE_BYTES, BackendClient
from backend.errors import BackendError


def test_request_json_uses_backend_contract() -> None:
    async def _run() -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            assert request.url.path == "/api/v1/system/health"
            return httpx.Response(200, json={"status": "healthy"})

        client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
        try:
            result = await client.request_json("GET", "/api/v1/system/health")
            assert result == {"status": "healthy"}
        finally:
            await client.close()
    asyncio.run(_run())


def test_backend_errors_are_normalized() -> None:
    async def _run() -> None:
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
    asyncio.run(_run())


def test_multipart_upload_uses_multipart_body_without_json() -> None:
    async def _run() -> None:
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
    asyncio.run(_run())


def test_json_response_size_is_bounded() -> None:
    async def _run() -> None:
        async def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=b"x" * (MAX_JSON_RESPONSE_BYTES + 1))

        client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(BackendError) as error:
                await client.request_json("GET", "/large")
            assert error.value.status_code == 502
            assert "exceeds" in error.value.message
        finally:
            await client.close()
    asyncio.run(_run())


def test_server_error_details_are_not_exposed() -> None:
    async def _run() -> None:
        async def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, json={"detail": "database password=private-value"})

        client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(BackendError) as error:
                await client.request_json("GET", "/failure")
            assert error.value.message == "ForMesh3D backend failed (HTTP 500)"
            assert "private-value" not in error.value.message
        finally:
            await client.close()
    asyncio.run(_run())


def test_download_bytes_enforces_transfer_limit() -> None:
    async def _run() -> None:
        async def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=b"12345")

        client = BackendClient("http://127.0.0.1:7842", transport=httpx.MockTransport(handler))
        try:
            with pytest.raises(BackendError) as error:
                await client.download_bytes("/asset", max_bytes=4)
            assert error.value.status_code == 413
        finally:
            await client.close()
    asyncio.run(_run())



def test_backend_error_redacts_environment_credentials() -> None:
    async def _run() -> None:
        async def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                401,
                json={
                    "detail": (
                        "Authorization: Bearer remote-secret "
                        "P3D_API_KEY=internal-secret HF_TOKEN=hf-secret"
                    )
                },
            )

        client = BackendClient(
            "http://127.0.0.1:7842",
            api_key="internal-secret",
            transport=httpx.MockTransport(handler),
        )
        try:
            with pytest.raises(BackendError) as error:
                await client.request_json("GET", "/protected")
            message = error.value.message
            assert "remote-secret" not in message
            assert "internal-secret" not in message
            assert "hf-secret" not in message
            assert "[REDACTED]" in message
        finally:
            await client.close()
    asyncio.run(_run())


def test_safe_workflow_error_redacts_credentials() -> None:
    from tools.common import safe_error

    message = safe_error("P3D_API_KEY=internal-secret Bearer remote-secret")
    assert message is not None
    assert "internal-secret" not in message
    assert "remote-secret" not in message
    assert "[REDACTED]" in message

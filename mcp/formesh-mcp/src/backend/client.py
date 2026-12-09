"""Bounded HTTP client for the existing ForMesh3D FastAPI backend."""

from __future__ import annotations

import json
from typing import Any

import httpx

from .errors import BackendError, redact_sensitive_text

MAX_JSON_RESPONSE_BYTES = 16 * 1024 * 1024
MAX_ERROR_RESPONSE_BYTES = 64 * 1024


class BackendClient:
    def __init__(
        self,
        base_url: str,
        api_key: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        headers = {"Accept": "application/json"}
        self._secret_values = (api_key,) if api_key else ()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        self._client = httpx.AsyncClient(
            base_url=base_url,
            headers=headers,
            timeout=httpx.Timeout(30.0, connect=5.0),
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    async def close(self) -> None:
        await self._client.aclose()

    @staticmethod
    async def _read_limited(response: httpx.Response, max_bytes: int) -> bytes | None:
        raw_length = response.headers.get("content-length")
        if raw_length and raw_length.isdecimal() and int(raw_length) > max_bytes:
            return None
        content = bytearray()
        async for chunk in response.aiter_bytes():
            if len(content) + len(chunk) > max_bytes:
                return None
            content.extend(chunk)
        return bytes(content)

    def _error_message(self, response: httpx.Response) -> str:
        if response.status_code >= 500:
            return f"ForMesh3D backend failed (HTTP {response.status_code})"
        try:
            payload = response.json()
        except ValueError:
            return f"ForMesh3D backend returned HTTP {response.status_code}"
        detail = payload.get("detail") if isinstance(payload, dict) else None
        if isinstance(detail, str) and detail.strip():
            detail = redact_sensitive_text(detail, self._secret_values)
            if "/" in detail or "\\" in detail:
                return f"ForMesh3D backend rejected the request (HTTP {response.status_code})"
            return detail[:400]
        return f"ForMesh3D backend returned HTTP {response.status_code}"

    async def request_json(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        payload: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
        data: dict[str, Any] | None = None,
    ) -> Any:
        request_kwargs: dict[str, Any] = {"params": params}
        if payload is not None:
            request_kwargs["json"] = payload
        if files is not None:
            request_kwargs["files"] = files
        if data is not None:
            request_kwargs["data"] = data
        try:
            async with self._client.stream(
                method, path, **request_kwargs
            ) as response:
                if response.is_error:
                    body = await self._read_limited(
                        response, MAX_ERROR_RESPONSE_BYTES
                    )
                    error_response = httpx.Response(
                        response.status_code,
                        headers=response.headers,
                        content=body or b"",
                    )
                    raise BackendError(
                        response.status_code, self._error_message(error_response)
                    )

                body = await self._read_limited(
                    response, MAX_JSON_RESPONSE_BYTES
                )
                if body is None:
                    raise BackendError(
                        502, "ForMesh3D backend response exceeds the MCP JSON limit"
                    )
                if not body:
                    return {}
                try:
                    return json.loads(body)
                except ValueError as exc:
                    raise BackendError(
                        502, "ForMesh3D backend returned an invalid JSON response"
                    ) from exc
        except httpx.RequestError as exc:
            raise BackendError(503, "ForMesh3D backend is unavailable") from exc

    async def download_bytes(
        self, path: str, *, max_bytes: int
    ) -> tuple[bytes, str]:
        try:
            async with self._client.stream("GET", path) as response:
                if response.is_error:
                    body = await self._read_limited(
                        response, MAX_ERROR_RESPONSE_BYTES
                    )
                    error_response = httpx.Response(
                        response.status_code,
                        headers=response.headers,
                        content=body or b"",
                    )
                    raise BackendError(
                        response.status_code, self._error_message(error_response)
                    )
                raw_length = response.headers.get("content-length")
                if raw_length and raw_length.isdecimal() and int(raw_length) > max_bytes:
                    raise BackendError(
                        413, "Requested asset exceeds the MCP transfer limit"
                    )
                chunks = bytearray()
                async for chunk in response.aiter_bytes():
                    chunks.extend(chunk)
                    if len(chunks) > max_bytes:
                        raise BackendError(
                            413, "Requested asset exceeds the MCP transfer limit"
                        )
                content_type = response.headers.get(
                    "content-type", "application/octet-stream"
                ).split(";", 1)[0]
                return bytes(chunks), content_type
        except httpx.RequestError as exc:
            raise BackendError(503, "ForMesh3D backend is unavailable") from exc

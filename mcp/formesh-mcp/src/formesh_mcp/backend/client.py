"""Bounded HTTP client for the existing ForMesh3D FastAPI backend."""

from __future__ import annotations

from typing import Any

import httpx

from .errors import BackendError


class BackendClient:
    def __init__(
        self,
        base_url: str,
        api_key: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        headers = {"Accept": "application/json"}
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
    def _error_message(response: httpx.Response) -> str:
        try:
            payload = response.json()
        except ValueError:
            return f"ForMesh3D backend returned HTTP {response.status_code}"
        detail = payload.get("detail") if isinstance(payload, dict) else None
        if isinstance(detail, str) and detail.strip():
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
    ) -> Any:
        request_kwargs: dict[str, Any] = {"params": params}
        if payload is not None:
            request_kwargs["json"] = payload
        if files is not None:
            request_kwargs["files"] = files
        try:
            response = await self._client.request(
                method, path, **request_kwargs
            )
        except httpx.RequestError as exc:
            raise BackendError(503, "ForMesh3D backend is unavailable") from exc

        if response.is_error:
            raise BackendError(response.status_code, self._error_message(response))
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError as exc:
            raise BackendError(
                502, "ForMesh3D backend returned an invalid JSON response"
            ) from exc

    async def download_bytes(
        self, path: str, *, max_bytes: int
    ) -> tuple[bytes, str]:
        try:
            async with self._client.stream("GET", path) as response:
                if response.is_error:
                    body = await response.aread()
                    error_response = httpx.Response(
                        response.status_code, headers=response.headers, content=body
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

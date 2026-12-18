"""HTTP client for communicating with the llama.cpp server."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx

from .runtime_manager import RuntimeManager
from .schemas import ModelConfig
from .exceptions import RuntimeUnavailableError, ModelResponseError

logger = logging.getLogger(__name__)


class InferenceClient:
    """Client for llama.cpp OpenAI-compatible chat completions API."""

    def __init__(
        self,
        runtime_manager: RuntimeManager,
        model_config: ModelConfig,
        request_timeout: int = 120,
    ):
        self.runtime_manager = runtime_manager
        self.model_config = model_config
        self.request_timeout = request_timeout
        self._client: Optional[httpx.AsyncClient] = None
        self._base_url: Optional[str] = None
        self._transport: Optional[httpx.AsyncBaseTransport] = None

    async def _ensure_client(self) -> httpx.AsyncClient:
        """Create or reuse the HTTP client with appropriate transport."""
        runtime = self.runtime_manager
        runtime_config = runtime._config.runtime

        # Determine expected base URL and transport; rebuild if runtime port changed
        if runtime_config.socket_path:
            socket_path = Path(runtime_config.socket_path).expanduser().resolve()
            expected_url = "http://unix"
            if self._client and not self._client.is_closed and self._base_url == expected_url:
                return self._client
            if self._client:
                await self._client.aclose()
                self._client = None
            self._transport = httpx.AsyncHTTPTransport(uds=str(socket_path))
            self._base_url = expected_url
        else:
            port = runtime.port or runtime_config.port
            if not port:
                raise RuntimeUnavailableError("Runtime port not available")
            expected_url = f"http://{runtime_config.host}:{port}"
            if self._client and not self._client.is_closed and self._base_url == expected_url:
                return self._client
            if self._client:
                await self._client.aclose()
                self._client = None
            self._base_url = expected_url
            self._transport = httpx.AsyncHTTPTransport()

        self._client = httpx.AsyncClient(
            transport=self._transport,
            base_url=self._base_url,
            timeout=httpx.Timeout(self.request_timeout),
        )
        return self._client

    async def close(self) -> None:
        """Close the HTTP client."""
        if self._client:
            await self._client.aclose()
            self._client = None
        self._transport = None

    def _build_messages(
        self,
        system_prompt: str,
        history: List[Dict[str, str]],
        user_message: str,
        tools: Optional[List[Dict]] = None,
    ) -> List[Dict[str, Any]]:
        """Build the messages array for chat completion."""
        messages = [{"role": "system", "content": system_prompt}]
        messages.extend(history)
        messages.append({"role": "user", "content": user_message})

        # Add tool definitions if provided
        # Note: llama.cpp expects tools in the system prompt or via /apply-template
        # For OpenAI-compatible API, we pass tools in the request body
        return messages

    async def chat_completion(
        self,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]] = None,
        tool_choice: Optional[str] = "auto",
        temperature: float = 0.7,
        top_p: float = 0.95,
        max_tokens: int = 2048,
        stream: bool = False,
    ) -> Dict[str, Any]:
        """Send a chat completion request."""
        # Ensure runtime is ready before resolving its port/socket
        await self.runtime_manager.ensure_ready()
        client = await self._ensure_client()

        payload = {
            "model": self.model_config.id,
            "messages": messages,
            "temperature": temperature,
            "top_p": 0.85,
            "max_tokens": max_tokens,
            "repeat_penalty": 1.15,
            "presence_penalty": 1.2,
            "frequency_penalty": 0.4,
            "stream": stream,
        }

        if tools:
            payload["tools"] = tools
            if tool_choice:
                payload["tool_choice"] = tool_choice

        # Set thinking mode for Qwen3
        thinking = getattr(self.model_config, "thinking", "off")
        if thinking != "off":
            payload["extra_body"] = {"enable_thinking": thinking == "on"}
        elif "extra_body" not in payload:
            payload["extra_body"] = {"enable_thinking": False}

        start = time.monotonic()
        try:
            resp = await client.post("/v1/chat/completions", json=payload)
            resp.raise_for_status()
            data = resp.json()
            logger.debug("Chat completion took %.2fs", time.monotonic() - start)
            return data
        except httpx.HTTPStatusError as exc:
            raise ModelResponseError(f"HTTP {exc.response.status_code}: {exc.response.text}") from exc
        except httpx.RequestError as exc:
            raise RuntimeUnavailableError(f"Request failed: {exc}") from exc
        except Exception as exc:
            raise ModelResponseError(f"Unexpected error: {exc}") from exc

    async def chat_completion_stream(
        self,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]] = None,
        tool_choice: Optional[str] = "auto",
        temperature: float = 0.7,
        top_p: float = 0.95,
        max_tokens: int = 2048,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Send a streaming chat completion request."""
        await self.runtime_manager.ensure_ready()
        client = await self._ensure_client()

        payload = {
            "model": self.model_config.id,
            "messages": messages,
            "temperature": temperature,
            "top_p": 0.85,
            "max_tokens": max_tokens,
            "repeat_penalty": 1.15,
            "presence_penalty": 1.2,
            "frequency_penalty": 0.4,
            "stream": True,
        }

        if tools:
            payload["tools"] = tools
            if tool_choice:
                payload["tool_choice"] = tool_choice

        thinking = getattr(self.model_config, "thinking", "off")
        if thinking != "off":
            payload["extra_body"] = {"enable_thinking": thinking == "on"}
        elif "extra_body" not in payload:
            payload["extra_body"] = {"enable_thinking": False}

        try:
            async with client.stream("POST", "/v1/chat/completions", json=payload) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line or not line.startswith("data: "):
                        continue
                    if line.strip() == "data: [DONE]":
                        break
                    try:
                        chunk = json.loads(line[6:])
                        yield chunk
                    except json.JSONDecodeError:
                        continue
        except httpx.HTTPStatusError as exc:
            raise ModelResponseError(f"HTTP {exc.response.status_code}: {exc.response.text}") from exc
        except httpx.RequestError as exc:
            raise RuntimeUnavailableError(f"Request failed: {exc}") from exc
        except Exception as exc:
            raise ModelResponseError(f"Unexpected error: {exc}") from exc

    async def health_check(self) -> bool:
        """Check if the inference server is healthy."""
        try:
            client = await self._ensure_client()
            if self._base_url and self._base_url.startswith("http://unix"):
                # For UDS, we need to use the transport directly
                # httpx handles this automatically with the UDS transport
                pass
            resp = await client.get("/health", timeout=5.0)
            return resp.status_code == 200
        except Exception:
            return False
"""Hosted OpenAI-compatible HTTP client for the Agent."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

from .schemas import AgentModelOptions, normalize_effort, validate_external_api_base_url
from .exceptions import RuntimeUnavailableError, ModelResponseError

logger = logging.getLogger(__name__)
_BEARER_RE = re.compile(r"Bearer\s+[^\s,;]+", re.IGNORECASE)
_CONTEXT_KEYS = (
    "context_length",
    "context_window",
    "max_context_length",
    "max_input_tokens",
    "max_context_tokens",
    "context_size",
    "n_ctx",
)
_OUTPUT_KEYS = (
    "max_output_tokens",
    "max_completion_tokens",
    "max_output_length",
    "max_response_tokens",
)
_REASONING_PARAM_NAMES = {
    "reasoning_effort",
    "reasoning",
    "include_reasoning",
    "thinking",
    "reasoning_tokens",
}
_DEFAULT_EFFORT_OPTIONS = ["off", "auto", "low", "medium", "high"]


def _redact_secret(text: str, secret: str = "") -> str:
    cleaned = _BEARER_RE.sub("Bearer [REDACTED]", str(text or ""))
    if secret:
        cleaned = cleaned.replace(secret, "[REDACTED]")
    return cleaned[:400]


def _positive_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _find_int(entry: Any, keys: Tuple[str, ...], depth: int = 0) -> Optional[int]:
    if depth > 4 or not isinstance(entry, dict):
        return None
    for key in keys:
        if key in entry:
            found = _positive_int(entry[key])
            if found:
                return found
    for value in entry.values():
        if isinstance(value, dict):
            found = _find_int(value, keys, depth + 1)
            if found:
                return found
    return None


def _extract_supports_reasoning(entry: Dict[str, Any]) -> Optional[bool]:
    for key in ("supports_reasoning", "supports_thinking", "reasoning", "reasoning_model"):
        value = entry.get(key)
        if isinstance(value, bool):
            return value
        if isinstance(value, dict):
            for nested_key in ("supported", "enabled", "default"):
                nested = value.get(nested_key)
                if isinstance(nested, bool):
                    return nested
    capabilities = entry.get("capabilities")
    if isinstance(capabilities, dict):
        for key in ("reasoning", "thinking", "reasoning_effort"):
            value = capabilities.get(key)
            if isinstance(value, bool):
                return value
    params = entry.get("supported_parameters") or entry.get("parameters")
    if isinstance(params, list):
        names = {str(item).strip().lower() for item in params}
        return bool(names & _REASONING_PARAM_NAMES)
    return None


def _select_model_entry(payload: Any, model_id: str) -> Optional[Dict[str, Any]]:
    items: Any = payload
    if isinstance(payload, dict):
        if isinstance(payload.get("data"), list):
            items = payload["data"]
        elif isinstance(payload.get("models"), list):
            items = payload["models"]
        else:
            items = [payload]
    if not isinstance(items, list):
        return None
    dict_items = [item for item in items if isinstance(item, dict)]
    target = (model_id or "").strip().lower()
    for item in dict_items:
        if str(item.get("id") or item.get("name") or item.get("model") or "").strip().lower() == target:
            return item
    return None


def _metadata_from_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "contextSize": _find_int(entry, _CONTEXT_KEYS),
        "maxOutputTokens": _find_int(entry, _OUTPUT_KEYS),
        "supportsReasoning": _extract_supports_reasoning(entry),
    }


def build_model_options(
    hosted_config: Dict[str, Any],
    metadata: Optional[Dict[str, Any]] = None,
) -> AgentModelOptions:
    model_id = str(hosted_config.get("apiModel") or "").strip()
    data = metadata or {}
    supports = data.get("supportsReasoning")
    effort_options = list(_DEFAULT_EFFORT_OPTIONS)
    default_effort = "auto" if "auto" in effort_options else effort_options[0]
    return AgentModelOptions(
        modelId=model_id or "unconfigured",
        contextSize=_positive_int(data.get("contextSize")),
        maxOutputTokens=_positive_int(data.get("maxOutputTokens")),
        supportsReasoning=supports if isinstance(supports, bool) else None,
        effortOptions=effort_options,
        defaultEffort=default_effort,
        configured=bool(hosted_config.get("configured")),
    )


class InferenceClient:
    """Client for a hosted OpenAI-compatible chat completions API."""

    def __init__(
        self,
        request_timeout: int = 120,
        metadata_timeout: int = 20,
        metadata_cache_seconds: int = 300,
    ):
        self.request_timeout = request_timeout
        self.metadata_timeout = metadata_timeout
        self.metadata_cache_seconds = metadata_cache_seconds
        self._metadata_cache: Dict[Tuple[str, str], Tuple[float, Dict[str, Any]]] = {}
        self._reasoning_unsupported: set[Tuple[str, str]] = set()
        self._metadata_lock = asyncio.Lock()

    def _require_config(self, hosted_config: Dict[str, Any]) -> Tuple[str, str, str]:
        api_key = str(hosted_config.get("apiKey") or "").strip()
        if not api_key:
            raise RuntimeUnavailableError("AGENT_API_KEY is not configured in server .env")
        try:
            base_url = validate_external_api_base_url(hosted_config.get("apiBaseUrl"), resolve_dns=True)
        except ValueError as exc:
            raise ModelResponseError(str(exc)) from exc
        if not base_url:
            raise RuntimeUnavailableError("Hosted API endpoint URL is not configured")
        model = str(hosted_config.get("apiModel") or "").strip()
        if not model:
            raise RuntimeUnavailableError("Hosted API model name is not configured")
        return base_url, model, api_key

    async def get_model_metadata(self, hosted_config: Dict[str, Any]) -> Dict[str, Any]:
        """Fetch model capabilities/context from the provider's /models metadata endpoint."""
        base_url = str(hosted_config.get("apiBaseUrl") or "").strip().rstrip("/")
        model = str(hosted_config.get("apiModel") or "").strip()
        api_key = str(hosted_config.get("apiKey") or "").strip()
        if not (base_url and model and api_key):
            return {}
        try:
            safe_url = validate_external_api_base_url(base_url, resolve_dns=True)
        except ValueError:
            return {}
        cache_key = (safe_url, model)
        now = time.monotonic()
        cached = self._metadata_cache.get(cache_key)
        if cached and now - cached[0] < self.metadata_cache_seconds:
            return dict(cached[1])

        async with self._metadata_lock:
            cached = self._metadata_cache.get(cache_key)
            if cached and time.monotonic() - cached[0] < self.metadata_cache_seconds:
                return dict(cached[1])
            try:
                request_base = validate_external_api_base_url(base_url, resolve_dns=True)
                headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(self.metadata_timeout),
                    follow_redirects=False,
                ) as client:
                    resp = await client.get(f"{request_base}/models", headers=headers)
                    resp.raise_for_status()
                    payload = resp.json()
                entry = _select_model_entry(payload, model)
                metadata = _metadata_from_entry(entry) if entry else {}
                # Only cache successful metadata lookups so a transient outage can recover.
                self._metadata_cache[cache_key] = (time.monotonic(), metadata)
                return dict(metadata)
            except httpx.HTTPStatusError as exc:
                logger.warning(
                    "Hosted model metadata request failed (HTTP %s)",
                    exc.response.status_code,
                )
            except httpx.RequestError as exc:
                logger.warning("Hosted model metadata request failed: %s", _redact_secret(str(exc), api_key))
            except (ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.warning("Hosted model metadata could not be parsed: %s", _redact_secret(str(exc), api_key))
            return {}

    async def get_model_options(self, hosted_config: Dict[str, Any]) -> AgentModelOptions:
        metadata = await self.get_model_metadata(hosted_config)
        return build_model_options(hosted_config, metadata)

    def _build_payload(
        self,
        model: str,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]],
        tool_choice: Optional[str],
        stream: bool,
        reasoning_effort: str,
        send_reasoning_effort: bool,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": stream,
        }
        if tools:
            payload["tools"] = tools
            if tool_choice:
                payload["tool_choice"] = tool_choice
        effort = normalize_effort(reasoning_effort)
        if send_reasoning_effort and effort != "auto":
            payload["reasoning_effort"] = "none" if effort == "off" else effort
        return payload

    def _should_send_effort(
        self,
        hosted_config: Dict[str, Any],
        reasoning_effort: str,
        metadata: Dict[str, Any],
    ) -> bool:
        effort = normalize_effort(reasoning_effort)
        if effort == "auto":
            return False
        if metadata.get("supportsReasoning") is False:
            return False
        key = (
            str(hosted_config.get("apiBaseUrl") or "").rstrip("/"),
            str(hosted_config.get("apiModel") or ""),
        )
        return key not in self._reasoning_unsupported

    def _mark_effort_unsupported(self, hosted_config: Dict[str, Any]) -> None:
        self._reasoning_unsupported.add((
            str(hosted_config.get("apiBaseUrl") or "").rstrip("/"),
            str(hosted_config.get("apiModel") or ""),
        ))

    @staticmethod
    def _effort_rejected(status_code: int, body: str) -> bool:
        if status_code not in (400, 404, 422):
            return False
        lower = (body or "").lower()
        return "reasoning_effort" in lower or ("reasoning" in lower and "unsupported" in lower)

    async def chat_completion(
        self,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]] = None,
        tool_choice: Optional[str] = "auto",
        reasoning_effort: str = "auto",
        hosted_config: Optional[Dict[str, Any]] = None,
        _allow_retry: bool = True,
    ) -> Dict[str, Any]:
        """Send a non-streaming chat completion request."""
        config = hosted_config or {}
        base_url, model, api_key = self._require_config(config)
        metadata = await self.get_model_metadata(config)
        send_effort = self._should_send_effort(config, reasoning_effort, metadata)
        payload = self._build_payload(
            model, messages, tools, tool_choice, False, reasoning_effort, send_effort
        )
        url = f"{base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(self.request_timeout), follow_redirects=False
            ) as client:
                resp = await client.post(url, headers=headers, json=payload)
                if resp.status_code >= 400:
                    body = resp.text
                    if _allow_retry and send_effort and self._effort_rejected(resp.status_code, body):
                        self._mark_effort_unsupported(config)
                        return await self.chat_completion(
                            messages,
                            tools,
                            tool_choice,
                            "auto",
                            config,
                            _allow_retry=False,
                        )
                    raise ModelResponseError(
                        f"Hosted API HTTP {resp.status_code}: {_redact_secret(body, api_key)}"
                    )
                return resp.json()
        except ModelResponseError:
            raise
        except httpx.RequestError as exc:
            raise RuntimeUnavailableError(
                f"Hosted API request failed: {_redact_secret(str(exc), api_key)}"
            ) from exc
        except (ValueError, json.JSONDecodeError) as exc:
            raise ModelResponseError(
                f"Hosted API returned invalid JSON: {_redact_secret(str(exc), api_key)}"
            ) from exc

    async def chat_completion_stream(
        self,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]] = None,
        tool_choice: Optional[str] = "auto",
        reasoning_effort: str = "auto",
        hosted_config: Optional[Dict[str, Any]] = None,
        _allow_retry: bool = True,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Send a streaming chat completion request."""
        config = hosted_config or {}
        base_url, model, api_key = self._require_config(config)
        metadata = await self.get_model_metadata(config)
        send_effort = self._should_send_effort(config, reasoning_effort, metadata)
        payload = self._build_payload(
            model, messages, tools, tool_choice, True, reasoning_effort, send_effort
        )
        url = f"{base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(self.request_timeout), follow_redirects=False
            ) as client:
                async with client.stream("POST", url, headers=headers, json=payload) as resp:
                    if resp.status_code >= 400:
                        body = (await resp.aread()).decode("utf-8", errors="replace")
                        if _allow_retry and send_effort and self._effort_rejected(resp.status_code, body):
                            self._mark_effort_unsupported(config)
                            retry_stream = self.chat_completion_stream(
                                messages,
                                tools,
                                tool_choice,
                                "auto",
                                config,
                                _allow_retry=False,
                            )
                            async for chunk in retry_stream:
                                yield chunk
                            return
                        raise ModelResponseError(
                            f"Hosted API HTTP {resp.status_code}: {_redact_secret(body, api_key)}"
                        )
                    async for line in resp.aiter_lines():
                        stripped = line.strip()
                        if not stripped or not stripped.startswith("data:"):
                            continue
                        data = stripped[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data)
                        except json.JSONDecodeError as exc:
                            raise ModelResponseError("Invalid JSON in Agent streaming response") from exc
                        yield chunk
        except ModelResponseError:
            raise
        except httpx.RequestError as exc:
            raise RuntimeUnavailableError(
                f"Hosted API request failed: {_redact_secret(str(exc), api_key)}"
            ) from exc

    async def health_check(self, hosted_config: Optional[Dict[str, Any]] = None) -> bool:
        """Check hosted API availability with the configured credentials."""
        config = hosted_config or {}
        try:
            _, _, api_key = self._require_config(config)
            base_url = validate_external_api_base_url(config.get("apiBaseUrl"), resolve_dns=True)
            headers = {"Authorization": f"Bearer {api_key}"}
            async with httpx.AsyncClient(timeout=httpx.Timeout(10.0), follow_redirects=False) as client:
                resp = await client.get(f"{base_url}/models", headers=headers)
                return resp.status_code < 500
        except Exception:
            return False

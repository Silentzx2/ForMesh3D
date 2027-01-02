"""Hosted OpenAI-compatible model metadata discovery and secret redaction."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx

from .exceptions import ModelResponseError, RuntimeUnavailableError
from .schemas import (
    AgentModelOptions,
    AgentModelSummary,
    AgentModelsListResponse,
    normalize_effort,
    validate_external_api_base_url,
)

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


def redact_secret(text: str, secret: str = "") -> str:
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


def _extract_model_entries(payload: Any) -> List[Dict[str, Any]]:
    items: Any = payload
    if isinstance(payload, dict):
        if isinstance(payload.get("data"), list):
            items = payload["data"]
        elif isinstance(payload.get("models"), list):
            items = payload["models"]
        else:
            items = [payload]
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, dict)]


def _select_model_entry(payload: Any, model_id: str) -> Optional[Dict[str, Any]]:
    target = (model_id or "").strip().lower()
    for item in _extract_model_entries(payload):
        if str(item.get("id") or item.get("name") or item.get("model") or "").strip().lower() == target:
            return item
    return None


_EFFORT_KEYS = (
    "reasoning_effort_options",
    "reasoning_efforts",
    "supported_efforts",
    "supported_effort_levels",
    "effort_levels",
    "thinking_levels",
    "reasoning_effort",
    "efforts",
    "effort",
    "levels",
)
_EFFORT_TOKEN_RE = re.compile(r"^[a-z0-9_-]{1,24}$")


def _extract_effort_options(entry: Dict[str, Any], supports_reasoning: Optional[bool]) -> Optional[List[str]]:
    if supports_reasoning is False:
        return ["off"]

    containers: List[Dict[str, Any]] = [entry]
    for nested_key in ("capabilities", "reasoning", "thinking"):
        nested = entry.get(nested_key)
        if isinstance(nested, dict):
            containers.append(nested)

    found: List[str] = []
    for container in containers:
        for key in _EFFORT_KEYS:
            raw = container.get(key)
            candidates: List[Any] = []
            if isinstance(raw, list):
                candidates = raw
            elif isinstance(raw, dict):
                if isinstance(raw.get("options"), list):
                    candidates = raw["options"]
                elif isinstance(raw.get("levels"), list):
                    candidates = raw["levels"]
                elif isinstance(raw.get("enum"), list):
                    candidates = raw["enum"]
            for item in candidates:
                token = str(item or "").strip().lower()
                if token and _EFFORT_TOKEN_RE.match(token) and token not in found:
                    found.append(token)
            if found:
                break
        if found:
            break

    if not found:
        return None

    ordered: List[str] = []
    for prefix in ("off", "auto"):
        if prefix not in found:
            ordered.append(prefix)
    ordered.extend(found)
    return ordered


def _metadata_from_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    supports = _extract_supports_reasoning(entry)
    return {
        "contextSize": _find_int(entry, _CONTEXT_KEYS),
        "maxOutputTokens": _find_int(entry, _OUTPUT_KEYS),
        "supportsReasoning": supports,
        "effortOptions": _extract_effort_options(entry, supports),
    }


def build_model_options(
    hosted_config: Dict[str, Any],
    metadata: Optional[Dict[str, Any]] = None,
) -> AgentModelOptions:
    model_id = str(hosted_config.get("apiModel") or "").strip()
    data = metadata or {}
    supports = data.get("supportsReasoning")
    raw_efforts = data.get("effortOptions")
    if isinstance(raw_efforts, list) and raw_efforts:
        effort_options = [str(item).strip().lower() for item in raw_efforts if str(item).strip()]
    elif supports is False:
        effort_options = ["off"]
    else:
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


class ModelMetadataClient:
    """Fetches and caches provider /models metadata with SSRF validation."""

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
        self._models_cache: Dict[Tuple[str, str], Tuple[float, List[AgentModelSummary]]] = {}
        self._reasoning_unsupported: set[Tuple[str, str]] = set()
        self._metadata_lock = asyncio.Lock()

    def require_config(self, hosted_config: Dict[str, Any]) -> Tuple[str, str, str]:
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

    def should_send_effort(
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

    def mark_effort_unsupported(self, hosted_config: Dict[str, Any]) -> None:
        self._reasoning_unsupported.add((
            str(hosted_config.get("apiBaseUrl") or "").rstrip("/"),
            str(hosted_config.get("apiModel") or ""),
        ))

    async def get_model_metadata(self, hosted_config: Dict[str, Any]) -> Dict[str, Any]:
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
                self._metadata_cache[cache_key] = (time.monotonic(), metadata)
                return dict(metadata)
            except httpx.HTTPStatusError as exc:
                logger.warning("Hosted model metadata request failed (HTTP %s)", exc.response.status_code)
            except httpx.RequestError as exc:
                logger.warning("Hosted model metadata request failed: %s", redact_secret(str(exc), api_key))
            except (ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.warning("Hosted model metadata could not be parsed: %s", redact_secret(str(exc), api_key))
            return {}

    async def get_model_options(self, hosted_config: Dict[str, Any]) -> AgentModelOptions:
        metadata = await self.get_model_metadata(hosted_config)
        return build_model_options(hosted_config, metadata)

    async def list_models(self, hosted_config: Dict[str, Any]) -> AgentModelsListResponse:
        base_url = str(hosted_config.get("apiBaseUrl") or "").strip().rstrip("/")
        api_key = str(hosted_config.get("apiKey") or "").strip()
        if not (base_url and api_key):
            return AgentModelsListResponse(models=[], configured=False)
        try:
            safe_url = validate_external_api_base_url(base_url, resolve_dns=True)
        except ValueError as exc:
            return AgentModelsListResponse(models=[], configured=False, error=str(exc))
        if not safe_url:
            return AgentModelsListResponse(models=[], configured=False)

        key_digest = hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:16]
        cache_key = (safe_url, key_digest)
        now = time.monotonic()
        cached = self._models_cache.get(cache_key)
        if cached and now - cached[0] < self.metadata_cache_seconds:
            return AgentModelsListResponse(models=list(cached[1]), configured=True)

        async with self._metadata_lock:
            cached = self._models_cache.get(cache_key)
            if cached and time.monotonic() - cached[0] < self.metadata_cache_seconds:
                return AgentModelsListResponse(models=list(cached[1]), configured=True)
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

                seen: set[str] = set()
                models: List[AgentModelSummary] = []
                for entry in _extract_model_entries(payload):
                    model_id = str(entry.get("id") or entry.get("name") or entry.get("model") or "").strip()
                    if not model_id or model_id in seen:
                        continue
                    seen.add(model_id)
                    raw_label = entry.get("name") or entry.get("display_name")
                    label = str(raw_label).strip() if isinstance(raw_label, str) and str(raw_label).strip() else None
                    meta = _metadata_from_entry(entry)
                    models.append(
                        AgentModelSummary(
                            id=model_id,
                            label=label if label and label != model_id else None,
                            contextSize=meta.get("contextSize"),
                            supportsReasoning=meta.get("supportsReasoning"),
                        )
                    )
                models.sort(key=lambda item: item.id.lower())
                self._models_cache[cache_key] = (time.monotonic(), list(models))
                return AgentModelsListResponse(models=models, configured=True)
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                logger.warning("Hosted models list request failed (HTTP %s)", status)
                return AgentModelsListResponse(
                    models=[],
                    configured=True,
                    error=f"Provider returned HTTP {status} when listing models.",
                )
            except httpx.RequestError as exc:
                logger.warning("Hosted models list request failed: %s", redact_secret(str(exc), api_key))
                return AgentModelsListResponse(
                    models=[],
                    configured=True,
                    error="Could not reach provider /models endpoint.",
                )
            except (ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.warning("Hosted models list could not be parsed: %s", redact_secret(str(exc), api_key))
                return AgentModelsListResponse(
                    models=[],
                    configured=True,
                    error="Provider /models response could not be parsed.",
                )

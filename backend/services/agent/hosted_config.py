"""Resolve hosted OpenAI-compatible Agent configuration from settings and env."""

from __future__ import annotations

import os
from typing import Any, Dict, Optional

from .schemas import validate_external_api_base_url


def get_agent_api_key() -> str:
    """Return the server-side hosted API credential (never sent to the browser)."""
    return (os.getenv("AGENT_API_KEY") or "").strip()


def get_default_base_url() -> str:
    return (os.getenv("AGENT_API_BASE_URL") or "").strip()


def get_default_model() -> str:
    return (os.getenv("AGENT_MODEL") or "").strip()


def resolve_hosted_config(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Merge persisted endpoint/model settings with server defaults and the API key."""
    data = settings or {}
    raw_base_url = str(data.get("apiBaseUrl") or get_default_base_url()).strip()
    model = str(data.get("apiModel") or get_default_model()).strip()
    api_key = get_agent_api_key()
    normalized_url: Optional[str]
    try:
        normalized_url = validate_external_api_base_url(raw_base_url, resolve_dns=False)
    except ValueError:
        normalized_url = None
    return {
        "apiBaseUrl": normalized_url or raw_base_url,
        "apiModel": model,
        "apiKey": api_key,
        "configured": bool(normalized_url and model and api_key),
    }

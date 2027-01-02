"""Resolve hosted OpenAI-compatible Agent configuration from settings and env."""

from __future__ import annotations

import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, Optional

from .schemas import validate_external_api_base_url

_ENV_SYNC_LOCK = threading.Lock()
_SAFE_UNQUOTED_ENV_RE = re.compile(r"^[A-Za-z0-9_.:/-]+$")


def _resolve_env_file(env_path: Optional[Path] = None) -> Path:
    if env_path is not None:
        return Path(env_path)
    override = (os.getenv("AGENT_ENV_FILE") or "").strip()
    if override:
        return Path(override)
    return Path(__file__).resolve().parents[3] / ".env"


def _format_env_value(value: str) -> str:
    if _SAFE_UNQUOTED_ENV_RE.match(value):
        return value
    escaped = value.replace("'", "'\"'\"'")
    return f"'{escaped}'"


def sync_agent_api_key_to_env(
    api_key: Optional[str],
    *,
    clear: bool = False,
    env_path: Optional[Path] = None,
) -> None:
    """Atomically sync AGENT_API_KEY into process env and server .env (never logged)."""
    if not clear and api_key is None:
        return

    clean_key = (api_key or "").strip() if api_key is not None else ""
    if not clear and not clean_key:
        return
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in clean_key):
        raise ValueError("API key contains invalid control characters")

    target = _resolve_env_file(env_path)
    with _ENV_SYNC_LOCK:
        target.parent.mkdir(parents=True, exist_ok=True)
        existing_lines: list[str] = []
        if target.exists():
            existing_lines = target.read_text(encoding="utf-8").splitlines()

        filtered = [
            line
            for line in existing_lines
            if not re.match(r"^\s*(?:export\s+)?AGENT_API_KEY\s*=", line)
        ]
        if clear:
            os.environ.pop("AGENT_API_KEY", None)
        else:
            os.environ["AGENT_API_KEY"] = clean_key
            filtered.append(f"AGENT_API_KEY={_format_env_value(clean_key)}")

        new_content = "\n".join(filtered).rstrip("\n") + "\n" if filtered else ""
        fd, tmp_name = tempfile.mkstemp(dir=str(target.parent), prefix=".env.tmp.")
        tmp_path = Path(tmp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(new_content)
            os.chmod(tmp_path, 0o600)
            os.replace(tmp_path, target)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise


_ENV_KEY_LINE_RE = re.compile(r"^\s*(?:export\s+)?AGENT_API_KEY\s*=\s*(.*)$")


def _unquote_env_value(raw: str) -> str:
    val = raw.strip()
    if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
        return val[1:-1].replace("'\"'\"'", "'")
    if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
        return val[1:-1]
    return val


def _read_agent_api_key_from_env_file() -> Optional[str]:
    has_override = bool((os.getenv("AGENT_ENV_FILE") or "").strip())
    if os.getenv("PYTEST_CURRENT_TEST") and not has_override:
        return None
    target = _resolve_env_file()
    if not target.exists():
        return None
    try:
        lines = target.read_text(encoding="utf-8").splitlines()
    except OSError:
        return None
    found = ""
    for line in lines:
        match = _ENV_KEY_LINE_RE.match(line)
        if match:
            found = _unquote_env_value(match.group(1))
    return found


def get_agent_api_key() -> str:
    """Return the server-side hosted API credential (never sent to the browser)."""
    from_file = _read_agent_api_key_from_env_file()
    if from_file is not None:
        return from_file.strip()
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

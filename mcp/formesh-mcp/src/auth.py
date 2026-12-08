"""Personal Bearer-token verification with atomic .env rotation support."""

from __future__ import annotations

import asyncio
import re
import secrets
import stat
from pathlib import Path

from fastmcp.server.auth import AccessToken, TokenVerifier

_MAX_ENV_BYTES = 1024 * 1024
_MANAGED_KEYS = {"FORMESH_MCP_ENABLED", "FORMESH_MCP_TOKEN"}


def _parse_env_value(raw: str) -> str:
    value = raw.strip()
    if not value:
        return ""
    quote = value[0]
    if quote in {"'", '"'}:
        if len(value) < 2 or value[-1] != quote:
            raise ValueError("Malformed quoted MCP environment value")
        return value[1:-1]
    comment_index = re.search(r"\s+#", value)
    return (value[: comment_index.start()] if comment_index else value).strip()


def _read_managed_env(path: Path) -> tuple[bool, dict[str, str] | None]:
    """Return whether .env exists and its managed values; None means fail closed."""
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_ENV_BYTES:
            return True, None
        content = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return False, {}
    except (OSError, UnicodeError):
        return True, None

    values: dict[str, str] = {}
    for line in content.splitlines():
        match = re.match(
            r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$",
            line,
        )
        if not match or match.group(1) not in _MANAGED_KEYS:
            continue
        key = match.group(1)
        if key in values:
            return True, None
        try:
            values[key] = _parse_env_value(match.group(2))
        except ValueError:
            return True, None
    return True, values


class PersonalTokenVerifier(TokenVerifier):
    """Verify exactly one configured token; read .env on each request for hot rotation."""

    def __init__(
        self,
        token: str | None,
        enabled: bool = True,
        env_file: Path | None = None,
    ) -> None:
        super().__init__()
        self.__token = token
        self.__enabled = enabled
        self.__env_file = env_file

    async def _current_credentials(self) -> tuple[bool, str | None]:
        enabled = self.__enabled
        token = self.__token
        if self.__env_file is None:
            return enabled, token

        env_exists, values = await asyncio.to_thread(_read_managed_env, self.__env_file)
        if values is None:
            return False, None
        if env_exists:
            # When .env exists, it is authoritative. Removing a token entry must
            # not fall back to a stale process environment value.
            token = values.get("FORMESH_MCP_TOKEN")
        if "FORMESH_MCP_ENABLED" in values:
            flag = values["FORMESH_MCP_ENABLED"].strip().lower()
            if flag in {"1", "true", "yes", "on"}:
                enabled = True
            elif flag in {"", "0", "false", "no", "off"}:
                enabled = False
            else:
                return False, None
        return enabled, token

    async def verify_token(self, token: str) -> AccessToken | None:
        enabled, expected = await self._current_credentials()
        if (
            not enabled
            or not expected
            or len(expected) < 32
            or not secrets.compare_digest(token, expected)
        ):
            return None
        return AccessToken(
            token=token,
            client_id="formesh3d-personal",
            scopes=[],
            expires_at=None,
        )

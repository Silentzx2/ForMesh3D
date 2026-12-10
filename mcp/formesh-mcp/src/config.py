"""Environment-backed configuration for the optional ForMesh3D MCP process."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


class ConfigurationError(ValueError):
    """Raised when MCP configuration is invalid."""


def _default_host() -> str:
    """Use a private listener on bare hosts and the container interface in Docker."""
    return "0.0.0.0" if os.path.isfile("/.dockerenv") else "127.0.0.1"


def _bool_env(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().lower()
    if not normalized:
        return default
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError(f"{name} must be true or false")


def _csv_env(name: str, default: tuple[str, ...] = ()) -> tuple[str, ...]:
    value = os.getenv(name)
    if value is None:
        return default
    return tuple(dict.fromkeys(item.strip() for item in value.split(",") if item.strip()))


@dataclass(frozen=True, slots=True)
class MCPConfig:
    enabled: bool
    token: str | None = field(repr=False)
    backend_url: str = "http://127.0.0.1:7842"
    backend_api_key: str | None = field(default=None, repr=False)
    host: str = "127.0.0.1"
    port: int = 8765
    allowed_hosts: tuple[str, ...] = ("localhost", "127.0.0.1")
    allowed_origins: tuple[str, ...] = ()
    env_file: Path | None = field(default=None, repr=False)

    @classmethod
    def from_env(cls) -> "MCPConfig":
        enabled = _bool_env("FORMESH_MCP_ENABLED", False)
        token = os.getenv("FORMESH_MCP_TOKEN", "").strip() or None
        backend_url = os.getenv(
            "FORMESH_MCP_BACKEND_URL", "http://127.0.0.1:7842"
        ).strip().rstrip("/")
        configured_host = os.getenv("FORMESH_MCP_HOST")
        host = (
            configured_host.strip()
            if configured_host and configured_host.strip()
            else _default_host()
        )
        port_text = os.getenv("FORMESH_MCP_PORT", "8765").strip()

        parsed = urlsplit(backend_url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ConfigurationError(
                "FORMESH_MCP_BACKEND_URL must be an absolute HTTP(S) URL"
            )
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ConfigurationError(
                "FORMESH_MCP_BACKEND_URL must not contain credentials, query, or fragment"
            )
        if parsed.path not in {"", "/"}:
            raise ConfigurationError(
                "FORMESH_MCP_BACKEND_URL must be the backend origin, without a path prefix"
            )
        if not host or any(ch.isspace() for ch in host):
            raise ConfigurationError("FORMESH_MCP_HOST is invalid")
        try:
            port = int(port_text)
        except ValueError as exc:
            raise ConfigurationError("FORMESH_MCP_PORT must be an integer") from exc
        if not 1 <= port <= 65535:
            raise ConfigurationError("FORMESH_MCP_PORT must be between 1 and 65535")

        allowed_hosts = _csv_env(
            "FORMESH_MCP_ALLOWED_HOSTS", ("localhost", "127.0.0.1")
        )
        allowed_origins = _csv_env("FORMESH_MCP_ALLOWED_ORIGINS")
        # Allow "*" as a single value to accept any host/origin (for reverse proxy / tunnel setups)
        if not allowed_hosts or (len(allowed_hosts) == 1 and allowed_hosts[0] == "*"):
            allowed_hosts = ["*"]
        elif any(
            "*" in item or "/" in item or any(ch.isspace() for ch in item)
            for item in allowed_hosts
        ):
            raise ConfigurationError(
                "FORMESH_MCP_ALLOWED_HOSTS must contain exact host names, or a single '*'"
            )
        for origin in allowed_origins:
            if origin == "*":
                allowed_origins = ["*"]
                break
            parsed_origin = urlsplit(origin)
            try:
                parsed_origin.port
            except ValueError as exc:
                raise ConfigurationError(
                    "FORMESH_MCP_ALLOWED_ORIGINS must contain valid HTTP(S) origins, or a single '*'"
                ) from exc
            if (
                parsed_origin.scheme not in {"http", "https"}
                or not parsed_origin.hostname
                or parsed_origin.username
                or parsed_origin.password
                or parsed_origin.path
                or parsed_origin.query
                or parsed_origin.fragment
                or "*" in origin
            ):
                raise ConfigurationError(
                    "FORMESH_MCP_ALLOWED_ORIGINS must contain exact HTTP(S) origins without paths or wildcards, or a single '*'"
                )

        return cls(
            enabled=enabled,
            token=token,
            backend_url=backend_url,
            backend_api_key=os.getenv("P3D_API_KEY", "").strip() or None,
            host=host,
            port=port,
            allowed_hosts=allowed_hosts,
            allowed_origins=allowed_origins,
            env_file=Path(__file__).resolve().parents[3] / ".env",
        )

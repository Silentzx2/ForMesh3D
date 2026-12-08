from __future__ import annotations

import pytest

from formesh_mcp.config import ConfigurationError, MCPConfig


def test_disabled_is_safe_without_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FORMESH_MCP_TOKEN", raising=False)
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    config = MCPConfig.from_env()
    assert config.enabled is False
    assert config.token is None


def test_enabled_requires_strong_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "too-short")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


def test_rejects_non_origin_backend_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_BACKEND_URL", "http://user:secret@localhost:7842/api")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()

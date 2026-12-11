from __future__ import annotations

import pytest

from config import ConfigurationError, MCPConfig


def test_disabled_is_safe_without_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FORMESH_MCP_TOKEN", raising=False)
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    config = MCPConfig.from_env()
    assert config.enabled is False
    assert config.token is None


def test_enabled_server_can_start_before_ui_token_generation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "too-short")
    config = MCPConfig.from_env()
    assert config.enabled is True
    assert config.token == "too-short"


def test_public_host_wildcard_is_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "*")
    assert MCPConfig.from_env().allowed_hosts == ("*",)


def test_rejects_non_origin_backend_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_BACKEND_URL", "http://user:secret@localhost:7842/api")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()



def test_browser_origins_accept_exact_or_public_wildcard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "x" * 32)
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "https://studio.example")
    config = MCPConfig.from_env()
    assert config.allowed_origins == ("https://studio.example",)

    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "*")
    assert MCPConfig.from_env().allowed_origins == ("*",)


def test_enabled_server_requires_allowed_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "x" * 32)
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


def test_exact_allowed_hosts_are_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "studio.example,localhost")
    config = MCPConfig.from_env()
    assert config.allowed_hosts == ("studio.example", "localhost")



def test_empty_enabled_flag_uses_enabled_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "   ")
    monkeypatch.delenv("FORMESH_MCP_TOKEN", raising=False)
    assert MCPConfig.from_env().enabled is True


def test_enabled_flag_is_case_insensitive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "TrUe")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "a" * 40)
    assert MCPConfig.from_env().enabled is True


def test_blank_host_defaults_to_public_interface(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_HOST", "   ")
    assert MCPConfig.from_env().host == "0.0.0.0"


def test_explicit_container_host_is_preserved(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_HOST", "0.0.0.0")
    assert MCPConfig.from_env().host == "0.0.0.0"


def test_default_mcp_is_enabled_public_and_tokenless(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "FORMESH_MCP_ENABLED", "FORMESH_MCP_TOKEN", "FORMESH_MCP_HOST",
        "FORMESH_MCP_ALLOWED_HOSTS", "FORMESH_MCP_ALLOWED_ORIGINS",
    ):
        monkeypatch.delenv(name, raising=False)
    config = MCPConfig.from_env()
    assert config.enabled is True
    assert config.token is None
    assert config.host == "0.0.0.0"
    assert config.allowed_hosts == ("*",)
    assert config.allowed_origins == ("*",)


def test_partial_host_wildcards_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "*.example.com")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


def test_partial_origin_wildcards_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "https://*.example.com")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()



def test_mixed_host_wildcard_and_exact_hosts_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "*,example.com")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


def test_mixed_origin_wildcard_and_exact_origins_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "*,https://example.com")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()

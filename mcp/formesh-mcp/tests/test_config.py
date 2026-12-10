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


def test_host_policy_is_validated_while_token_gate_is_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_HOSTS", "*")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


def test_rejects_non_origin_backend_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "false")
    monkeypatch.setenv("FORMESH_MCP_BACKEND_URL", "http://user:secret@localhost:7842/api")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()



def test_browser_origins_are_exact_and_non_wildcard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "true")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "x" * 32)
    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "https://studio.example")
    config = MCPConfig.from_env()
    assert config.allowed_origins == ("https://studio.example",)

    monkeypatch.setenv("FORMESH_MCP_ALLOWED_ORIGINS", "*")
    with pytest.raises(ConfigurationError):
        MCPConfig.from_env()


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



def test_empty_enabled_flag_uses_disabled_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "   ")
    monkeypatch.delenv("FORMESH_MCP_TOKEN", raising=False)
    assert MCPConfig.from_env().enabled is False


def test_enabled_flag_is_case_insensitive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_ENABLED", "TrUe")
    monkeypatch.setenv("FORMESH_MCP_TOKEN", "a" * 40)
    assert MCPConfig.from_env().enabled is True


def test_blank_host_defaults_to_loopback_outside_docker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_HOST", "   ")
    monkeypatch.setattr("config.os.path.isfile", lambda path: False)
    assert MCPConfig.from_env().host == "127.0.0.1"


def test_blank_host_defaults_to_container_interface_in_docker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_HOST", "   ")
    monkeypatch.setattr(
        "config.os.path.isfile",
        lambda path: path == "/.dockerenv",
    )
    assert MCPConfig.from_env().host == "0.0.0.0"


def test_explicit_container_host_is_preserved(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FORMESH_MCP_HOST", "0.0.0.0")
    assert MCPConfig.from_env().host == "0.0.0.0"

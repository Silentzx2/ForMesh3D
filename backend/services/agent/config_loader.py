"""Load and validate agent configuration from agent.yaml."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, Optional

import yaml

from .schemas import AgentConfig
from .exceptions import ConfigurationError


def load_agent_config(config_path: Optional[str] = None) -> AgentConfig:
    """Load agent configuration from YAML file with environment overrides."""
    if config_path is None:
        config_path = str(Path(__file__).resolve().parents[2] / "config" / "agent.yaml")

    config_file = Path(config_path)
    if not config_file.is_file():
        raise ConfigurationError(f"Agent config file not found: {config_path}")

    try:
        with open(config_file, "r", encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
    except yaml.YAMLError as exc:
        raise ConfigurationError(f"Invalid YAML in {config_path}: {exc}") from exc

    agent_data = raw.get("agent", {})
    if not isinstance(agent_data, dict):
        raise ConfigurationError("agent.yaml must contain an 'agent' mapping")

    agent_data = _apply_env_overrides(agent_data)
    try:
        return AgentConfig(**agent_data)
    except Exception as exc:
        raise ConfigurationError(f"Invalid agent configuration: {exc}") from exc


def _apply_env_overrides(data: Dict[str, Any]) -> Dict[str, Any]:
    """Apply supported env overrides (P3D_AGENT_* prefix)."""
    if val := os.getenv("P3D_AGENT_ENABLED"):
        data["enabled"] = val.lower() in ("true", "1", "yes", "on")
    if val := os.getenv("P3D_AGENT_REQUEST_TIMEOUT"):
        data["request_timeout_seconds"] = int(val)

    lifecycle = data.setdefault("lifecycle", {})
    if val := os.getenv("P3D_AGENT_MAX_TOOL_ROUNDS"):
        lifecycle["max_tool_rounds"] = int(val)
    if val := os.getenv("P3D_AGENT_MAX_WALL_CLOCK"):
        lifecycle["max_wall_clock_seconds"] = int(val)

    conversation = data.setdefault("conversation", {})
    if val := os.getenv("P3D_AGENT_MAX_HISTORY_TOKENS"):
        conversation["max_history_tokens"] = int(val)
    if val := os.getenv("P3D_AGENT_MAX_TOOL_RESULT_BYTES"):
        conversation["max_tool_result_bytes"] = int(val)
    return data

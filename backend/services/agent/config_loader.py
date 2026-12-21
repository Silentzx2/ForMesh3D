"""Load and validate agent configuration from agent.yaml."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, Optional

import yaml

from .schemas import AgentConfig
from .exceptions import ConfigurationError


def load_agent_config(config_path: Optional[str] = None) -> AgentConfig:
    """Load agent configuration from YAML file with environment overrides.

    Args:
        config_path: Path to agent.yaml. If None, uses backend/config/agent.yaml.

    Returns:
        Validated AgentConfig instance.

    Raises:
        ConfigurationError: If config file is missing or invalid.
    """
    if config_path is None:
        # Default to backend/config/agent.yaml relative to this file
        config_path = str(
            Path(__file__).resolve().parents[2] / "config" / "agent.yaml"
        )

    config_file = Path(config_path)
    if not config_file.is_file():
        raise ConfigurationError(f"Agent config file not found: {config_path}")

    try:
        with open(config_file, "r", encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
    except yaml.YAMLError as exc:
        raise ConfigurationError(f"Invalid YAML in {config_path}: {exc}") from exc

    # Extract agent section
    agent_data = raw.get("agent", {})
    if not isinstance(agent_data, dict):
        raise ConfigurationError("agent.yaml must contain an 'agent' mapping")

    # Apply environment variable overrides
    agent_data = _apply_env_overrides(agent_data)

    try:
        return AgentConfig(**agent_data)
    except Exception as exc:
        raise ConfigurationError(f"Invalid agent configuration: {exc}") from exc


def _apply_env_overrides(data: Dict[str, Any]) -> Dict[str, Any]:
    """Apply environment variable overrides to config.

    Supported env vars (P3D_AGENT_* prefix):
    - P3D_AGENT_ENABLED
    - P3D_AGENT_RUNTIME_ROOT
    - P3D_AGENT_SOCKET_PATH
    - P3D_AGENT_HOST
    - P3D_AGENT_PORT
    - P3D_AGENT_BINARY_PATH
    - P3D_AGENT_MODEL_PATH
    - P3D_AGENT_MODEL_FILE
    - P3D_AGENT_CONTEXT_SIZE
    - P3D_AGENT_GPU_LAYERS
    - P3D_AGENT_IDLE_UNLOAD_SECONDS
    - P3D_AGENT_DEVICE
    - P3D_AGENT_REQUIRE_SCHEDULER_ADMISSION
    """
    # Runtime overrides
    if val := os.getenv("P3D_AGENT_ENABLED"):
        data.setdefault("enabled", val.lower() in ("true", "1", "yes", "on"))

    if val := os.getenv("P3D_AGENT_RUNTIME_ROOT"):
        data["runtime_root"] = val

    runtime = data.setdefault("runtime", {})
    if val := os.getenv("P3D_AGENT_SOCKET_PATH"):
        runtime["socket_path"] = val
    if val := os.getenv("P3D_AGENT_HOST"):
        runtime["host"] = val
    if val := os.getenv("P3D_AGENT_PORT"):
        runtime["port"] = int(val)
    if val := os.getenv("P3D_AGENT_BINARY_PATH"):
        runtime["binary_path"] = val
    if val := os.getenv("P3D_AGENT_MODEL_PATH"):
        runtime["model_path"] = val
    if val := os.getenv("P3D_AGENT_STARTUP_TIMEOUT"):
        runtime["startup_timeout_seconds"] = int(val)
    if val := os.getenv("P3D_AGENT_SHUTDOWN_TIMEOUT"):
        runtime["shutdown_timeout_seconds"] = int(val)
    if val := os.getenv("P3D_AGENT_REQUEST_TIMEOUT"):
        runtime["request_timeout_seconds"] = int(val)

    # Model overrides
    model = data.setdefault("model", {})
    if val := os.getenv("P3D_AGENT_MODEL_FILE"):
        model["file"] = val
    if val := os.getenv("P3D_AGENT_CONTEXT_SIZE"):
        model["context_size"] = int(val)
    if val := os.getenv("P3D_AGENT_GPU_LAYERS"):
        model["gpu_layers"] = int(val)
    if val := os.getenv("P3D_AGENT_THINKING"):
        thinking_value = val.strip().lower()
        if thinking_value in {"true", "1", "yes", "on"}:
            model["thinking"] = "on"
        elif thinking_value in {"false", "0", "no", "off"}:
            model["thinking"] = "off"
        elif thinking_value == "auto":
            model["thinking"] = "auto"
        else:
            raise ConfigurationError("P3D_AGENT_THINKING must be on, off, or auto")

    # Lifecycle overrides
    lifecycle = data.setdefault("lifecycle", {})
    if val := os.getenv("P3D_AGENT_IDLE_UNLOAD_SECONDS"):
        lifecycle["idle_unload_seconds"] = int(val)
    if val := os.getenv("P3D_AGENT_MAX_PARALLEL_REQUESTS"):
        lifecycle["max_parallel_requests"] = int(val)
    if val := os.getenv("P3D_AGENT_MAX_TOOL_ROUNDS"):
        lifecycle["max_tool_rounds"] = int(val)

    # Resources overrides
    resources = data.setdefault("resources", {})
    if val := os.getenv("P3D_AGENT_DEVICE"):
        resources["device"] = val
    if val := os.getenv("P3D_AGENT_REQUIRE_SCHEDULER_ADMISSION"):
        resources["require_scheduler_admission"] = val.lower() in ("true", "1", "yes", "on")
    if val := os.getenv("P3D_AGENT_CPU_FALLBACK"):
        resources["cpu_fallback"] = val.lower() in ("true", "1", "yes", "on")

    # Conversation overrides
    conversation = data.setdefault("conversation", {})
    if val := os.getenv("P3D_AGENT_MAX_HISTORY_TOKENS"):
        conversation["max_history_tokens"] = int(val)
    if val := os.getenv("P3D_AGENT_MAX_TOOL_RESULT_BYTES"):
        conversation["max_tool_result_bytes"] = int(val)

    return data
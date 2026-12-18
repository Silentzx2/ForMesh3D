"""Agent API schemas and data models."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


class AgentContext(BaseModel):
    """Optional workspace context for the chat request."""

    workspace_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Currently active workspace"
    )
    active_asset_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Currently selected asset in workspace"
    )
    active_image_file_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Uploaded reference image file ID"
    )
    active_image_name: Optional[str] = Field(
        None, max_length=255, description="Uploaded reference image filename"
    )
    active_tool: Optional[str] = Field(
        None, min_length=1, max_length=64, description="Currently active tool panel"
    )

    @field_validator("active_image_name")
    @classmethod
    def _validate_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = str(value or "").strip()
        return clean[:255] or None

    @field_validator("workspace_id", "active_asset_id", "active_image_file_id", "active_tool")
    @classmethod
    def _validate_id(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = str(value or "").strip()
        if not clean:
            return None
        if not clean.isascii() or not all(c.isalnum() or c in "-_" for c in clean):
            raise ValueError("Invalid identifier")
        return clean


class AgentChatRequest(BaseModel):
    """Request payload for POST /api/v1/agent/chat."""

    message: str = Field(..., min_length=1, max_length=8192, description="User message")
    conversation_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Stable conversation identifier"
    )
    workspace_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Workspace context"
    )
    context: Optional[AgentContext] = Field(None, description="Optional workspace context")
    resend: bool = Field(
        False,
        description="Re-run the assistant response for the existing last user message without duplicating it",
    )

    @field_validator("conversation_id", "workspace_id")
    @classmethod
    def _validate_id(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = str(value or "").strip()
        if not clean:
            return None
        if not clean.isascii() or not all(c.isalnum() or c in "-_" for c in clean):
            raise ValueError("Invalid identifier")
        return clean


class ToolCall(BaseModel):
    """A single tool call made by the model."""

    tool: str = Field(..., description="Registered tool name")
    arguments: Dict[str, Any] = Field(default_factory=dict, description="Tool arguments")
    status: str = Field(..., description="Execution status: completed | failed | pending")
    operation_id: Optional[str] = Field(None, description="Backend operation ID if applicable")
    result_summary: Optional[str] = Field(None, description="Short real result summary for display/history")
    error: Optional[str] = Field(None, description="Error message if failed")


class AgentChatResponse(BaseModel):
    """Response payload for POST /api/v1/agent/chat."""

    conversation_id: str = Field(..., description="Stable conversation identifier")
    message: str = Field(..., description="Assistant response text")
    state: str = Field(..., description="Turn state: completed | tool_calling | error")
    tool_calls: List[ToolCall] = Field(default_factory=list, description="Tools executed this turn")


class AgentHealthResponse(BaseModel):
    """Health/status response for the agent runtime."""

    status: str = Field(..., description="unloaded | starting | ready | busy | stopping | failed")
    runtime_loaded: bool = Field(False, description="Whether llama.cpp server process is running")
    model_loaded: bool = Field(False, description="Whether model is loaded in the runtime")
    uptime_seconds: Optional[float] = Field(None, description="Runtime process uptime")
    idle_seconds: Optional[float] = Field(None, description="Seconds since last activity")
    config: Dict[str, Any] = Field(default_factory=dict, description="Effective config (non-sensitive)")


class RuntimeConfig(BaseModel):
    """Runtime configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    socket_path: str = ""
    host: str = "127.0.0.1"
    port: int = 0
    startup_timeout_seconds: int = 120
    shutdown_timeout_seconds: int = 15
    request_timeout_seconds: int = 120
    binary_path: str = ""
    model_path: str = ""
    extra_args: List[str] = []


class ModelConfig(BaseModel):
    """Model configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    id: str = "qwen3-0.6b-instruct"
    file: str = "qwen3-0.6b-q8_0.gguf"
    context_size: int = 8192
    gpu_layers: int = 0
    # Thinking mode: "off" | "on" | "auto"
    thinking: str = "off"


class LifecycleConfig(BaseModel):
    """Lifecycle configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    lazy_load: bool = True
    idle_unload_seconds: int = 300
    max_parallel_requests: int = 1
    max_tool_rounds: int = 5


class ResourcesConfig(BaseModel):
    """Resource configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    device: str = "auto"
    require_scheduler_admission: bool = True
    cpu_fallback: bool = True


class ConversationConfig(BaseModel):
    """Conversation configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    max_history_tokens: int = 4096
    max_tool_result_bytes: int = 16384


class AgentConfig(BaseModel):
    """Complete agent configuration loaded from agent.yaml."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    enabled: bool = True
    runtime: RuntimeConfig = RuntimeConfig()
    model: ModelConfig = ModelConfig()
    lifecycle: LifecycleConfig = LifecycleConfig()
    resources: ResourcesConfig = ResourcesConfig()
    conversation: ConversationConfig = ConversationConfig()
    runtime_root: str = ""
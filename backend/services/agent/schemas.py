"""Agent API schemas and data models."""

from __future__ import annotations

import base64
import binascii
import re
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _sanitize_persona_text(value: Optional[str], max_len: int, single_line: bool = False) -> Optional[str]:
    if value is None:
        return None
    # Strip special template tokens / HTML-like markup to prevent prompt/template injection.
    clean = re.sub(r"<\|[^|]*\|>|<[^>]{1,64}>", "", str(value))
    clean = "".join(ch for ch in clean if ch == "\n" or ord(ch) >= 32)
    if single_line:
        clean = " ".join(clean.split())
    else:
        clean = clean.strip()
    return clean[:max_len] or None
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
    agent_name: Optional[str] = Field(
        None, min_length=1, max_length=40, description="Display name for the AI agent"
    )
    agent_tone: Optional[str] = Field(
        None, pattern=r"^(chill|concise|technical)$", description="Response tone preset"
    )
    custom_instructions: Optional[str] = Field(
        None, max_length=500, description="Optional user persona instructions"
    )
    temperature: Optional[float] = Field(
        None, ge=0.0, le=1.5, description="Sampling temperature override"
    )
    max_tokens: Optional[int] = Field(
        None, ge=128, le=8192, description="Max response tokens override"
    )

    @field_validator("active_image_name")
    @classmethod
    def _validate_image_name(cls, value: Optional[str]) -> Optional[str]:
        return _sanitize_persona_text(value, 255, single_line=True)

    @field_validator("agent_name")
    @classmethod
    def _validate_agent_name(cls, value: Optional[str]) -> Optional[str]:
        return _sanitize_persona_text(value, 40, single_line=True)

    @field_validator("custom_instructions")
    @classmethod
    def _validate_custom_instructions(cls, value: Optional[str]) -> Optional[str]:
        return _sanitize_persona_text(value, 500, single_line=False)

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

    call_id: str = Field("", description="Model tool-call ID used to correlate the result")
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

    id: str = "botpsy-0.8b-q8_0"
    file: str = "botpsy-0.8b-q8_0.gguf"
    context_size: int = 8192
    gpu_layers: int = 0
    # BotPsy requires thinking mode for its trained tool-use behavior.
    thinking: str = "on"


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


class AgentSettingsPayload(BaseModel):
    """Persisted Agent persona & sampling settings."""

    name: str = Field("Hina", min_length=1, max_length=40)
    avatarUrl: Optional[str] = Field(None, max_length=65536)
    tone: str = Field("chill", pattern=r"^(chill|concise|technical)$")
    customInstructions: str = Field("", max_length=500)
    temperature: float = Field(0.3, ge=0.0, le=1.5)
    maxTokens: int = Field(4096, ge=128, le=8192)

    @field_validator("name")
    @classmethod
    def _validate_settings_name(cls, value: str) -> str:
        return _sanitize_persona_text(value, 40, single_line=True) or "Hina"

    @field_validator("customInstructions")
    @classmethod
    def _validate_settings_instructions(cls, value: str) -> str:
        return _sanitize_persona_text(value, 500, single_line=False) or ""

    @field_validator("avatarUrl")
    @classmethod
    def _validate_avatar(cls, value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        png_prefix = "data:image/png;base64,"
        jpeg_prefix = "data:image/jpeg;base64,"
        if value.startswith(png_prefix):
            b64_data, kind = value[len(png_prefix):], "png"
        elif value.startswith(jpeg_prefix):
            b64_data, kind = value[len(jpeg_prefix):], "jpeg"
        else:
            raise ValueError("Only PNG or JPEG base64 avatars are allowed")
        try:
            raw = base64.b64decode(b64_data, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Invalid base64 avatar payload") from exc
        if len(raw) == 0 or len(raw) > 64 * 1024:
            raise ValueError("Avatar payload must be between 1 byte and 64 KiB")
        if kind == "png" and not raw.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("Invalid PNG signature")
        if kind == "jpeg" and not raw.startswith(b"\xff\xd8\xff"):
            raise ValueError("Invalid JPEG signature")
        return value
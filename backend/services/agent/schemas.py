"""Agent API schemas and data models."""

from __future__ import annotations

import base64
import binascii
import ipaddress
import re
import socket
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

_AGENT_EFFORT_PATTERN = r"^[a-z0-9_-]{1,24}$"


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


def _validate_identifier(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    clean = str(value or "").strip()
    if not clean:
        return None
    if not clean.isascii() or not all(c.isalnum() or c in "-_" for c in clean):
        raise ValueError("Invalid identifier")
    return clean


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
    reasoning_effort: Optional[str] = Field(
        None,
        pattern=_AGENT_EFFORT_PATTERN,
        description="Reasoning effort override for this request",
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
        return _validate_identifier(value)


class AgentChatRequest(BaseModel):
    """Request payload for POST /api/v1/agent/chat."""

    message: str = Field(..., min_length=1, max_length=8192, description="User message")
    conversation_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Stable conversation identifier"
    )
    request_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Stable idempotency key for this user turn"
    )
    workspace_id: Optional[str] = Field(
        None, min_length=1, max_length=128, description="Workspace context"
    )
    context: Optional[AgentContext] = Field(None, description="Optional workspace context")
    resend: bool = Field(
        False,
        description="Re-run the assistant response for the existing last user message without duplicating it",
    )

    @field_validator("conversation_id", "request_id", "workspace_id")
    @classmethod
    def _validate_id(cls, value: Optional[str]) -> Optional[str]:
        return _validate_identifier(value)


class ToolCall(BaseModel):
    """A single tool call made by the model."""

    call_id: str = Field("", description="Model tool-call ID used to correlate the result")
    tool: str = Field(..., description="Registered tool name")
    arguments: Dict[str, Any] = Field(default_factory=dict, description="Tool arguments")
    status: str = Field(..., description="Execution status: completed | failed | pending | cancelled")
    approval_id: Optional[str] = Field(None, description="One-time server approval ID for pending destructive actions")
    operation_id: Optional[str] = Field(None, description="Backend operation ID if applicable")
    job_id: Optional[str] = Field(None, description="Backend scheduler job ID if applicable")
    workspace_id: Optional[str] = Field(None, description="Workspace ID produced/targeted by the tool")
    asset_id: Optional[str] = Field(None, description="Output asset ID if applicable")
    route_path: Optional[str] = Field(None, description="Workspace route for the tool output")
    thumbnail_url: Optional[str] = Field(None, description="Safe same-origin thumbnail URL if available")
    result_summary: Optional[str] = Field(None, description="Short real result summary for display/history")
    error: Optional[str] = Field(None, description="Error message if failed")
    plan_steps: Optional[List[Dict[str, Any]]] = Field(None, description="Structured execution plan steps from update_plan")
    workflow_id: Optional[str] = Field(None, description="Workflow ID created, updated, or run by the tool")
    run_id: Optional[str] = Field(None, description="Workflow run ID if applicable")
    workflow_definition: Optional[Dict[str, Any]] = Field(None, description="Workflow DAG definition")
    workflow_run: Optional[Dict[str, Any]] = Field(None, description="Workflow run status/node attempts snapshot")


class AgentChatResponse(BaseModel):
    """Response payload for POST /api/v1/agent/chat."""

    conversation_id: str = Field(..., description="Stable conversation identifier")
    message: str = Field(..., description="Assistant response text")
    state: str = Field(..., description="Turn state: completed | tool_calling | error")
    tool_calls: List[ToolCall] = Field(default_factory=list, description="Tools executed this turn")


class AgentHealthResponse(BaseModel):
    """Health/status response for the hosted Agent provider."""

    status: str = Field(..., description="ready | unconfigured")
    runtime_loaded: bool = Field(False, description="Whether the hosted API is configured")
    model_loaded: bool = Field(False, description="Whether the hosted model is configured")
    uptime_seconds: Optional[float] = Field(None, description="Hosted runtime process uptime")
    idle_seconds: Optional[float] = Field(None, description="Seconds since last activity")
    config: Dict[str, Any] = Field(default_factory=dict, description="Effective config (non-sensitive)")


class LifecycleConfig(BaseModel):
    """Lifecycle configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    max_tool_rounds: int = 5
    max_wall_clock_seconds: int = 300


class ConversationConfig(BaseModel):
    """Conversation configuration for internal use."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    max_history_tokens: int = 4096
    max_tool_result_bytes: int = 16384


class AgentConfig(BaseModel):
    """Complete agent configuration loaded from agent.yaml."""

    model_config = ConfigDict(protected_namespaces=("settings_",))

    enabled: bool = True
    request_timeout_seconds: int = 120
    lifecycle: LifecycleConfig = LifecycleConfig()
    conversation: ConversationConfig = ConversationConfig()


def validate_external_api_base_url(
    value: Optional[str],
    *,
    resolve_dns: bool = False,
) -> Optional[str]:
    """Validate a hosted OpenAI-compatible HTTPS endpoint against SSRF."""
    raw = str(value or "").strip()
    if not raw:
        return None
    parsed = urlparse(raw)
    if parsed.scheme.lower() != "https":
        raise ValueError("External API endpoint must use https://")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("External API endpoint cannot include credentials, query params, or fragments")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("External API endpoint is missing a hostname")
    if host in {"localhost", "localhost.localdomain"} or host.endswith((".local", ".internal", ".localhost")):
        raise ValueError("Local or internal hostnames are not allowed for external API endpoints")

    def _assert_global_ip(addr: str) -> None:
        ip = ipaddress.ip_address(addr)
        if not ip.is_global or ip.is_multicast or ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_unspecified:
            raise ValueError("Private, loopback, or reserved IP addresses are not allowed")

    try:
        _assert_global_ip(host)
    except ValueError as exc:
        # Either host is an invalid/non-global IP literal OR a domain name.
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            raise exc

    if resolve_dns:
        port = parsed.port or 443
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise ValueError(f"Could not resolve external API hostname: {exc}") from exc
        if not infos:
            raise ValueError("External API hostname resolved to no addresses")
        for info in infos:
            resolved_ip = info[4][0].split("%")[0]
            _assert_global_ip(resolved_ip)

    path = parsed.path.rstrip("/")
    if path.endswith("/chat/completions"):
        path = path[: -len("/chat/completions")]
    netloc = parsed.netloc
    return f"https://{netloc}{path}"


def normalize_effort(value: Any, effort_options: Optional[List[str]] = None) -> str:
    allowed = effort_options or ["off", "auto", "low", "medium", "high"]
    effort = str(value or "auto").strip().lower()
    if effort in allowed:
        return effort
    # Fallback priority: "auto" (model default) > "off" (no reasoning) > first available
    if "auto" in allowed:
        return "auto"
    if "off" in allowed:
        return "off"
    return allowed[0]


def resolve_reasoning_effort(
    settings: Optional[Dict[str, Any]],
    context: Optional[AgentContext],
    model_options: "AgentModelOptions",
) -> str:
    raw = getattr(context, "reasoning_effort", None) if context else None
    if raw is None:
        raw = (settings or {}).get("reasoningEffort")
    return normalize_effort(raw, model_options.effortOptions)


class AgentModelOptions(BaseModel):
    """Dynamic hosted-model options resolved from provider metadata."""

    modelId: str
    contextSize: Optional[int] = None
    maxOutputTokens: Optional[int] = None
    supportsReasoning: Optional[bool] = None
    effortOptions: List[str] = Field(default_factory=lambda: ["off", "auto", "low", "medium", "high"])
    defaultEffort: str = "auto"
    configured: bool = False


def _validate_optional_api_key(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    clean = str(value).strip()
    if not clean:
        return None
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in clean):
        raise ValueError("API key contains invalid control characters")
    return clean


class AgentModelsListRequest(BaseModel):
    """Optional overrides for discovering available models from a provider."""

    apiBaseUrl: Optional[str] = Field(None, max_length=256)
    apiKey: Optional[str] = Field(None, max_length=512)

    @field_validator("apiBaseUrl")
    @classmethod
    def _validate_api_base_url(cls, value: Optional[str]) -> Optional[str]:
        return validate_external_api_base_url(value, resolve_dns=False)

    @field_validator("apiKey")
    @classmethod
    def _validate_api_key(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_api_key(value)


class AgentModelSummary(BaseModel):
    """Single model entry returned by a hosted OpenAI-compatible /models endpoint."""

    id: str
    label: Optional[str] = None
    contextSize: Optional[int] = None
    supportsReasoning: Optional[bool] = None


class AgentModelsListResponse(BaseModel):
    """Available hosted models for the configured or previewed provider."""

    models: List[AgentModelSummary] = Field(default_factory=list)
    configured: bool = False
    error: Optional[str] = None


class AgentSettingsPayload(BaseModel):
    """Persisted Agent persona and hosted provider settings."""

    name: str = Field("Hina", min_length=1, max_length=40)
    avatarUrl: Optional[str] = Field(None, max_length=65536)
    tone: str = Field("chill", pattern=r"^(chill|concise|technical)$")
    customInstructions: str = Field("", max_length=500)
    reasoningEffort: str = Field("auto", pattern=_AGENT_EFFORT_PATTERN)
    apiBaseUrl: Optional[str] = Field(None, max_length=256)
    apiModel: Optional[str] = Field(None, max_length=120)
    apiKeyConfigured: bool = False

    @field_validator("apiBaseUrl")
    @classmethod
    def _validate_api_base_url(cls, value: Optional[str]) -> Optional[str]:
        return validate_external_api_base_url(value, resolve_dns=False)

    @field_validator("apiModel")
    @classmethod
    def _validate_api_model(cls, value: Optional[str]) -> Optional[str]:
        clean = _sanitize_persona_text(value or "", 120, single_line=True)
        return clean or None

    @field_validator("name")
    @classmethod
    def _validate_settings_name(cls, value: str) -> str:
        return _sanitize_persona_text(value, 40, single_line=True) or "Hina"

    @field_validator("customInstructions")
    @classmethod
    def _validate_settings_instructions(cls, value: str) -> str:
        return _sanitize_persona_text(value, 500, single_line=False) or ""


class AgentSettingsUpdatePayload(AgentSettingsPayload):
    """PUT payload allowing write-only AGENT_API_KEY updates without exposing it on read."""

    apiKey: Optional[str] = Field(None, max_length=512)
    clearApiKey: bool = False

    @field_validator("apiKey")
    @classmethod
    def _validate_api_key(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_api_key(value)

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

"""Agent-specific exception types."""

from __future__ import annotations


class AgentError(Exception):
    """Base exception for Agent runtime errors."""

    def __init__(self, message: str, code: str = "AGENT_ERROR"):
        self.message = message
        self.code = code
        super().__init__(message)


class RuntimeNotReadyError(AgentError):
    """Raised when the inference runtime is not ready."""

    def __init__(self, message: str = "Agent runtime is not ready"):
        super().__init__(message, "RUNTIME_NOT_READY")


class RuntimeStartError(AgentError):
    """Raised when the runtime fails to start."""

    def __init__(self, message: str):
        super().__init__(message, "RUNTIME_START_FAILED")


class RuntimeUnavailableError(AgentError):
    """Raised when the runtime is unavailable (crashed, stopping, etc.)."""

    def __init__(self, message: str = "Agent runtime is unavailable"):
        super().__init__(message, "RUNTIME_UNAVAILABLE")


class SchedulerAdmissionDeniedError(AgentError):
    """Raised when scheduler denies GPU admission."""

    def __init__(self, message: str = "Scheduler denied GPU resource admission"):
        super().__init__(message, "SCHEDULER_ADMISSION_DENIED")


class ToolExecutionError(AgentError):
    """Raised when a tool execution fails."""

    def __init__(self, tool: str, message: str):
        super().__init__(f"Tool '{tool}' failed: {message}", "TOOL_EXECUTION_FAILED")
        self.tool = tool


class ToolNotFoundError(AgentError):
    """Raised when the model calls an unknown tool."""

    def __init__(self, tool: str):
        super().__init__(f"Unknown tool: {tool}", "TOOL_NOT_FOUND")
        self.tool = tool


class ToolValidationError(AgentError):
    """Raised when tool arguments fail validation."""

    def __init__(self, tool: str, message: str):
        super().__init__(f"Tool '{tool}' validation failed: {message}", "TOOL_VALIDATION_FAILED")
        self.tool = tool


class ConversationError(AgentError):
    """Raised when conversation state is invalid."""

    def __init__(self, message: str):
        super().__init__(message, "CONVERSATION_ERROR")


class ModelResponseError(AgentError):
    """Raised when the model returns an invalid response."""

    def __init__(self, message: str):
        super().__init__(message, "MODEL_RESPONSE_ERROR")


class ConfigurationError(AgentError):
    """Raised when agent configuration is invalid."""

    def __init__(self, message: str):
        super().__init__(message, "CONFIGURATION_ERROR")
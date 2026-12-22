"""Agent-specific exception types."""

from __future__ import annotations


class AgentError(Exception):
    """Base exception for Agent errors."""

    def __init__(self, message: str, code: str = "AGENT_ERROR"):
        self.message = message
        self.code = code
        super().__init__(message)


class RuntimeUnavailableError(AgentError):
    """Raised when the hosted Agent provider or configuration is unavailable."""

    def __init__(self, message: str = "Agent provider is unavailable"):
        super().__init__(message, "RUNTIME_UNAVAILABLE")


class ToolExecutionError(AgentError):
    """Raised when a tool execution fails."""

    def __init__(self, tool: str, message: str):
        super().__init__(f"{tool}: {message}", "TOOL_EXECUTION_FAILED")
        self.tool = tool


class ToolNotFoundError(AgentError):
    """Raised when a tool is not registered."""

    def __init__(self, tool: str):
        super().__init__(f"Unknown tool: {tool}", "TOOL_NOT_FOUND")
        self.tool = tool


class ToolValidationError(AgentError):
    """Raised when tool arguments fail validation."""

    def __init__(self, tool: str, message: str):
        super().__init__(f"Invalid arguments for {tool}: {message}", "TOOL_VALIDATION_FAILED")
        self.tool = tool


class ConversationError(AgentError):
    """Raised when conversation state operations fail."""

    def __init__(self, message: str):
        super().__init__(message, "CONVERSATION_ERROR")


class ModelResponseError(AgentError):
    """Raised when the model returns an invalid or failed response."""

    def __init__(self, message: str):
        super().__init__(message, "MODEL_RESPONSE_ERROR")


class ConfigurationError(AgentError):
    """Raised when agent configuration is invalid."""

    def __init__(self, message: str):
        super().__init__(message, "CONFIGURATION_ERROR")

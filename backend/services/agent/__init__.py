"""ForMesh3D Agent Backend Service."""

from .config_loader import load_agent_config
from .schemas import (
    AgentChatRequest,
    AgentChatResponse,
    AgentContext,
    AgentConfig,
    ToolCall,
)
from .exceptions import (
    AgentError,
    RuntimeUnavailableError,
    ToolExecutionError,
    ToolNotFoundError,
    ToolValidationError,
    ConversationError,
    ModelResponseError,
    ConfigurationError,
)
from .inference_client import InferenceClient
from .conversation_manager import ConversationManager, ConversationState
from .tool_registry import ToolRegistry, ToolDefinition, get_tool_registry
from .tool_executor import ToolExecutor
from .orchestrator import AgentOrchestrator
from .prompt_manager import (
    SYSTEM_PROMPT,
    build_system_prompt,
    filter_relevant_tools,
    get_tool_definitions,
    is_explicit_mesh_generation_request,
)

__all__ = [
    # Config
    "load_agent_config",
    # Schemas
    "AgentChatRequest",
    "AgentChatResponse",
    "AgentContext",
    "AgentConfig",
    "ToolCall",
    # Exceptions
    "AgentError",
    "RuntimeUnavailableError",
    "ToolExecutionError",
    "ToolNotFoundError",
    "ToolValidationError",
    "ConversationError",
    "ModelResponseError",
    "ConfigurationError",
    # Inference
    "InferenceClient",
    # Conversation
    "ConversationManager",
    "ConversationState",
    # Tools
    "ToolRegistry",
    "ToolDefinition",
    "get_tool_registry",
    "ToolExecutor",
    # Orchestrator
    "AgentOrchestrator",
    # Prompts
    "SYSTEM_PROMPT",
    "build_system_prompt",
    "filter_relevant_tools",
    "get_tool_definitions",
    "is_explicit_mesh_generation_request",
]

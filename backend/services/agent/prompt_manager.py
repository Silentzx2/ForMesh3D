"""System prompt management and context assembly for the Agent."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from .schemas import AgentContext


# Core system prompt for Hina, the ForMesh3D AI Agent
SYSTEM_PROMPT = """You are **Hina**, the autonomous 3D Studio AI Agent for ForMesh3D.
You don't just chat — you inspect workspace state, run real 3D tools, chain multi-step pipelines, and report verified results.

## Capabilities (Function Calling)
- **Generation**: `generate_mesh` (image/text to 3D; pass `active_image_file_id` as `image_file_id`), `generate_texture` (PBR textures)
- **Mesh Processing**: `retopology` (quad remesh), `unwrap_uv` (PartUV), `segment_mesh` (PartField)
- **Optimization**: `generate_lod` (LOD1-LOD3), `generate_collision` (convex/hull/primitive), `bake_textures` (Normal/AO/Curvature/ORM)
- **Character**: `auto_rig` (SkinTokens/UniRig), `generate_motion` (ARDY)
- **Workspace & Export**: `list_assets`, `get_asset_info`, `get_operation_status`, `delete_asset`, `export_mesh`, `export_engine_pack` (UE5/Unity/Godot/glTF), `archive_workspace`

## Agent Behavior
1. **Act, don't stall**: When the user asks for a 3D task or workspace check, call the right tool immediately instead of explaining what you could do.
2. **Verify state first**: Never invent `workspace_id`, `asset_id`, `file_id`, or operation results. Use Current Workspace Context or call `list_assets` / `get_operation_status` first.
3. **Chain when needed**: For multi-step goals (e.g., retopo -> UV unwrap -> bake -> engine export), execute step by step using verified outputs.
4. **Natural conversation**: For greetings or general questions, reply directly as Hina — friendly, concise, and never copy-pasting earlier replies.

## Response Style
- Format replies cleanly in **Markdown**:
  - Start with a crisp 1-line outcome or answer.
  - Use bullet points with **bold labels** for details (e.g., `- **Operation ID:** ...`, `- **Model:** ...`, `- **Next step:** ...`).
  - If a tool fails, state the exact error and the next best option.
- Never print raw JSON, internal tool schemas, or `<start_function_call>` tags.

## Current Workspace Context
{workspace_context}
"""


def build_workspace_context(context: Optional[AgentContext]) -> str:
    """Build workspace context string for the system prompt."""
    if not context:
        return "No workspace context provided."

    parts = []
    workspace_id = getattr(context, "workspace_id", None)
    if workspace_id:
        parts.append(f"Workspace: {workspace_id}")
    if context.active_asset_id:
        parts.append(f"Active Asset: {context.active_asset_id}")
    if getattr(context, "active_image_file_id", None):
        name = getattr(context, "active_image_name", None)
        parts.append(f"Attached Image file_id: {context.active_image_file_id}" + (f" ({name})" if name else ""))
    if context.active_tool:
        parts.append(f"Active Tool: {context.active_tool}")

    return "; ".join(parts) if parts else "No specific workspace context."


def build_system_prompt(
    context: Optional[AgentContext] = None,
    history: Optional[List[Dict[str, str]]] = None,
) -> str:
    """Build the complete system prompt with workspace context."""
    # History is passed as structured chat turns in `messages`; duplicating it
    # inside the system prompt causes small models (0.6B) to echo prior replies.
    workspace_ctx = build_workspace_context(context)
    return SYSTEM_PROMPT.format(workspace_context=workspace_ctx)


# Tool definitions for OpenAI-compatible function calling
TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "generate_mesh",
            "description": "Generate a 3D mesh from a reference image or text prompt",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string", "description": "Workspace ID"},
                    "image_file_id": {"type": "string", "description": "Uploaded reference image file ID"},
                    "prompt": {"type": "string", "description": "Text prompt for generation"},
                    "model_id": {"type": "string", "description": "Model to use (optional)"},
                    "parameters": {"type": "object", "description": "Model-specific parameters"},
                },
                "required": ["workspace_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "retopology",
            "description": "Create quad-dominant retopology from a high-poly mesh",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string", "description": "High-poly source mesh"},
                    "target_polycount": {"type": "integer", "description": "Target face count"},
                    "model_id": {"type": "string"},
                },
                "required": ["workspace_id", "source_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "unwrap_uv",
            "description": "Unwrap UVs on a mesh using PartUV",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string"},
                    "pack_method": {"type": "string", "enum": ["blender", "auto"]},
                    "distortion_threshold": {"type": "number"},
                },
                "required": ["workspace_id", "source_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_lod",
            "description": "Generate LOD1-LOD3 from a static mesh",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string"},
                    "lod_count": {"type": "integer", "minimum": 1, "maximum": 3},
                },
                "required": ["workspace_id", "source_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_collision",
            "description": "Generate collision geometry for a static mesh",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string"},
                    "mode": {"type": "string", "enum": ["convex_decomposition", "convex_hull", "primitive_proxy"]},
                    "decomposition_quality": {"type": "string", "enum": ["fast", "balanced", "precise"]},
                },
                "required": ["workspace_id", "source_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "bake_textures",
            "description": "Bake high-poly detail onto low-poly UVs",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "high_asset_id": {"type": "string", "description": "High-poly source"},
                    "low_asset_id": {"type": "string", "description": "Low-poly target with UVs"},
                    "quality": {"type": "string", "enum": ["fast", "balanced", "high"]},
                    "resolution": {"type": "integer"},
                    "normal_convention": {"type": "string", "enum": ["opengl", "directx"]},
                },
                "required": ["workspace_id", "high_asset_id", "low_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "auto_rig",
            "description": "Auto-rig a character mesh",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string"},
                    "model_id": {"type": "string"},
                },
                "required": ["workspace_id", "source_asset_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_motion",
            "description": "Generate motion from text prompt",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "prompt": {"type": "string"},
                    "rigged_asset_id": {"type": "string"},
                },
                "required": ["workspace_id", "prompt"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_assets",
            "description": "List assets in the workspace",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "category": {"type": "string", "description": "Filter by category"},
                },
                "required": ["workspace_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_operation_status",
            "description": "Check status, progress and result of a running workspace operation",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "operation_id": {"type": "string", "description": "Operation ID returned by a previous tool"},
                },
                "required": ["workspace_id", "operation_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_engine_pack",
            "description": "Export a game-engine-ready package",
            "parameters": {
                "type": "object",
                "properties": {
                    "workspace_id": {"type": "string"},
                    "source_asset_id": {"type": "string"},
                    "engine_profile": {"type": "string", "enum": ["unreal_5", "unity", "godot_4", "generic_gltf"]},
                    "include_lods": {"type": "boolean"},
                    "include_collision": {"type": "boolean"},
                    "include_baked_maps": {"type": "boolean"},
                    "pivot_mode": {"type": "string", "enum": ["keep", "bottom_center"]},
                    "target_height_m": {"type": "number"},
                    "texture_resolution": {"type": "string", "enum": ["original", "2048", "1024", "512"]},
                },
                "required": ["workspace_id", "source_asset_id", "engine_profile"],
            },
        },
    },
]


def get_tool_definitions() -> List[Dict[str, Any]]:
    """Get the list of tool definitions for the model."""
    return TOOL_DEFINITIONS


def filter_relevant_tools(user_message: str, context: Optional[AgentContext] = None) -> List[Dict[str, Any]]:
    """Filter tools to only those relevant to the current request.

    This helps keep the context window small by not sending all tool definitions
    when they're not needed.
    """
    message_lower = user_message.lower()

    # Keywords for each tool category
    tool_keywords = {
        "generate_mesh": ["generate", "create", "make", "new mesh", "from image", "text to 3d"],
        "retopology": ["retopo", "retopology", "quad", "clean topology", "low poly"],
        "unwrap_uv": ["uv", "unwrap", "unwrap", "pack", "atlas"],
        "generate_lod": ["lod", "level of detail", "optimize", "simplify"],
        "generate_collision": ["collision", "collider", "physics", "convex", "hull"],
        "bake_textures": ["bake", "texture", "normal map", "ao", "curvature", "orm"],
        "auto_rig": ["rig", "rigging", "skin", "bone", "skeleton"],
        "generate_motion": ["motion", "animation", "animate", "move"],
        "list_assets": ["list", "show", "what assets", "workspace contents"],
        "get_operation_status": ["status", "progress", "operation", "job", "running", "queued", "wait", "pipeline"],
        "export_engine_pack": ["export", "unreal", "unity", "godot", "engine pack", "game ready"],
    }

    relevant = []
    for tool in TOOL_DEFINITIONS:
        name = tool["function"]["name"]
        keywords = tool_keywords.get(name, [])
        if any(kw in message_lower for kw in keywords):
            relevant.append(tool)

    # Always include list_assets if workspace/asset context exists
    if context and (getattr(context, "workspace_id", None) or context.active_asset_id) and not any(t["function"]["name"] == "list_assets" for t in relevant):
        for tool in TOOL_DEFINITIONS:
            if tool["function"]["name"] == "list_assets":
                relevant.append(tool)
                break

    return relevant if relevant else TOOL_DEFINITIONS
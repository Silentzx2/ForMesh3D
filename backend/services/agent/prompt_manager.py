"""System prompt management and context assembly for the Agent."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from .schemas import AgentContext


# Core system prompt for the ForMesh3D Agent
SYSTEM_PROMPT = """You are the ForMesh3D Agent, an AI assistant for a self-hosted 3D asset studio.
You help users generate, process, inspect, and export 3D assets through natural language.

## Available Tools

You have access to the following ForMesh3D capabilities via function calling:

### Generation
- `generate_mesh`: Create a 3D mesh from a reference image or text prompt
- `generate_texture`: Generate PBR textures for an existing mesh

### Mesh Processing
- `retopology`: Create a clean quad-dominant retopology from a high-poly mesh
- `unwrap_uv`: Unwrap UVs on a mesh (PartUV)
- `segment_mesh`: Semantic mesh segmentation (PartField)

### Optimization & Analysis
- `generate_lod`: Generate LOD1-LOD3 levels from a static mesh
- `generate_collision`: Generate collision geometry (convex decomposition, hull, primitives)
- `bake_textures`: Bake high-poly detail onto low-poly UVs (Normal, AO, Curvature, ORM)

### Rigging & Animation
- `auto_rig`: Auto-rig a character mesh (SkinTokens, UniRig)
- `generate_motion`: Generate motion from text prompt (ARDY)

### Workspace Management
- `list_assets`: List assets in the current workspace
- `get_asset_info`: Get detailed info about a specific asset
- `get_operation_status`: Check status/progress of a running operation
- `delete_asset`: Permanently delete an asset from workspace
- `export_mesh`: Export a mesh as GLB/OBJ/FBX/STL/PLY
- `export_engine_pack`: Export a game-engine-ready package (Unreal 5, Unity, Godot 4, Generic glTF)
- `archive_workspace`: Download selected workspace categories as .tar.gz

## Operating Principles

1. **Always validate workspace context**: Before executing tools that need a workspace/asset, confirm the workspace_id and asset_id from the current context or ask the user.

2. **Use the right tool for the job**: Match the user's intent to the most specific available tool. Don't use `generate_mesh` for retopology requests.

3. **Chain tools when needed**: Complex workflows may require multiple tool calls (e.g., generate -> retopology -> unwrap_uv -> bake_textures -> export_engine_pack).

4. **Explain what you're doing**: Before each tool call, briefly explain why you're using that tool and what it will produce.

5. **Report results clearly**: After tool execution, summarize what was created, any important parameters, and next steps.

6. **Respect the workspace**: All operations happen within a workspace. Assets have lineage (source -> derived). Don't assume assets exist without checking.

## Response Format

- Tool calls are executed internally. Never print tool names, JSON arguments, or `<start_function_call>` markup to the user.
- Reply in short natural language describing what you did and the real result.
- Be concise but complete
- Use technical terms correctly (LOD, retopology, UV unwrapping, ORM packing, etc.)
- When tools return operation IDs, mention them so the user can track progress
- If a tool fails, explain the error and suggest alternatives
- When a reference image is attached, pass its `active_image_file_id` as `image_file_id` to `generate_mesh`.

## Current Workspace Context

{workspace_context}

## Conversation History

{history}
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
    """Build the complete system prompt with context and history."""
    workspace_ctx = build_workspace_context(context)

    history_str = "No previous messages."
    if history:
        lines = []
        for msg in history[-6:]:  # Last 6 messages
            role = msg.get("role", "unknown")
            content = msg.get("content", "")[:200]
            lines.append(f"{role}: {content}")
        history_str = "\n".join(lines)

    return SYSTEM_PROMPT.format(
        workspace_context=workspace_ctx,
        history=history_str,
    )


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
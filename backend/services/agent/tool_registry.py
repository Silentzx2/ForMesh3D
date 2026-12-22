"""Typed tool registry for ForMesh3D Agent actions."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

from .schemas import AgentContext


@dataclass
class ToolDefinition:
    """Definition of an Agent tool."""

    name: str
    description: str
    parameters: Dict[str, Any]  # JSON Schema
    handler: Callable
    requires_workspace: bool = True
    requires_asset: bool = False
    destructive: bool = False
    category: str = "general"


def _validate_schema_value(value: Any, schema: Dict[str, Any], path: str) -> Optional[str]:
    """Validate nested tool arguments against the JSON Schema subset used by the registry."""
    expected = schema.get("type")
    type_checks = {
        "object": lambda item: isinstance(item, dict),
        "array": lambda item: isinstance(item, list),
        "string": lambda item: isinstance(item, str),
        "boolean": lambda item: isinstance(item, bool),
        "integer": lambda item: isinstance(item, int) and not isinstance(item, bool),
        "number": lambda item: isinstance(item, (int, float)) and not isinstance(item, bool) and math.isfinite(item),
        "null": lambda item: item is None,
    }
    if isinstance(expected, list):
        if not any(_validate_schema_value(value, {"type": item}, path) is None for item in expected):
            return f"{path} has an invalid type; expected one of {expected}"
    elif expected in type_checks and not type_checks[expected](value):
        return f"{path} has an invalid type; expected {expected}"

    if "enum" in schema and value not in schema["enum"]:
        return f"{path} must be one of {schema['enum']}"
    if "const" in schema and value != schema["const"]:
        return f"{path} must equal the declared constant"

    if isinstance(value, str):
        if schema.get("minLength") is not None and len(value) < schema["minLength"]:
            return f"{path} is shorter than {schema['minLength']} characters"
        if schema.get("maxLength") is not None and len(value) > schema["maxLength"]:
            return f"{path} exceeds {schema['maxLength']} characters"
        if schema.get("pattern") and re.search(schema["pattern"], value) is None:
            return f"{path} does not match the required format"

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if not math.isfinite(value):
            return f"{path} must be finite"
        if schema.get("minimum") is not None and value < schema["minimum"]:
            return f"{path} must be at least {schema['minimum']}"
        if schema.get("maximum") is not None and value > schema["maximum"]:
            return f"{path} must be at most {schema['maximum']}"
        if schema.get("exclusiveMinimum") is not None and value <= schema["exclusiveMinimum"]:
            return f"{path} must be greater than {schema['exclusiveMinimum']}"
        if schema.get("exclusiveMaximum") is not None and value >= schema["exclusiveMaximum"]:
            return f"{path} must be less than {schema['exclusiveMaximum']}"

    if isinstance(value, dict):
        properties = schema.get("properties") or {}
        for required in schema.get("required") or []:
            if required not in value:
                return f"{path}.{required} is required"
        for key, item in value.items():
            child_schema = properties.get(key)
            if child_schema is None:
                additional = schema.get("additionalProperties", True)
                if additional is False:
                    return f"{path}.{key} is not allowed"
                if isinstance(additional, dict):
                    error = _validate_schema_value(item, additional, f"{path}.{key}")
                    if error:
                        return error
                continue
            error = _validate_schema_value(item, child_schema, f"{path}.{key}")
            if error:
                return error

    if isinstance(value, list):
        if schema.get("minItems") is not None and len(value) < schema["minItems"]:
            return f"{path} must contain at least {schema['minItems']} items"
        if schema.get("maxItems") is not None and len(value) > schema["maxItems"]:
            return f"{path} must contain at most {schema['maxItems']} items"
        if schema.get("uniqueItems") and len({json_key(item) for item in value}) != len(value):
            return f"{path} must contain unique items"
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for index, item in enumerate(value):
                error = _validate_schema_value(item, item_schema, f"{path}[{index}]")
                if error:
                    return error
    return None


def json_key(value: Any) -> str:
    """Stable JSON representation used for uniqueItems validation."""
    import json
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


class ToolRegistry:
    """Registry of allowlisted Agent tools.

    Tools are code-owned and allowlisted. The model cannot create or register tools.
    """

    def __init__(self):
        self._tools: Dict[str, ToolDefinition] = {}
        self._register_builtin_tools()

    def _register_builtin_tools(self) -> None:
        """Register all built-in ForMesh3D tools."""
        # Tools will be registered with actual handlers in tool_executor.py
        # Here we define the schemas and metadata

        self.register(
            ToolDefinition(
                name="generate_mesh",
                description="Generate a 3D mesh from a reference image or text prompt",
                parameters={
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
                handler=None,  # Set by tool_executor
                requires_workspace=True,
                category="generation",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_texture",
                description="Generate PBR textures for an existing workspace mesh from a reference image or text prompt",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Workspace ID"},
                        "image_file_id": {"type": "string", "description": "Uploaded reference image file ID"},
                        "mesh_file_id": {"type": "string", "description": "Uploaded mesh file ID (optional)"},
                        "text_prompt": {"type": "string", "description": "Text description for painting"},
                        "texture_resolution": {"type": "integer", "description": "Texture resolution (default 1024)"},
                        "output_format": {"type": "string", "description": "Output format (default glb)"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="generation",
            )
        )

        self.register(
            ToolDefinition(
                name="segment_mesh",
                description="Run semantic mesh segmentation on a workspace mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Workspace ID"},
                        "mesh_file_id": {"type": "string", "description": "Uploaded mesh file ID (optional)"},
                        "num_parts": {"type": "integer", "minimum": 2, "maximum": 32},
                        "output_format": {"type": "string", "description": "Output format (default glb)"},
                        "save_individual_parts": {"type": "boolean"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="mesh_processing",
            )
        )

        self.register(
            ToolDefinition(
                name="retopology",
                description="Create quad-dominant retopology from a high-poly mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string", "description": "High-poly source mesh"},
                        "target_polycount": {"type": "integer", "description": "Target face count"},
                        "model_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="mesh_processing",
            )
        )

        self.register(
            ToolDefinition(
                name="unwrap_uv",
                description="Unwrap UVs on a mesh using PartUV",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string"},
                        "pack_method": {"type": "string", "enum": ["blender", "auto"]},
                        "distortion_threshold": {"type": "number"},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="mesh_processing",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_lod",
                description="Generate LOD1-LOD3 from a static mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string"},
                        "lod_count": {"type": "integer", "minimum": 1, "maximum": 3},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_collision",
                description="Generate collision geometry for a static mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string"},
                        "mode": {"type": "string", "enum": ["convex_decomposition", "convex_hull", "primitive_proxy"]},
                        "decomposition_quality": {"type": "string", "enum": ["fast", "balanced", "precise"]},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="bake_textures",
                description="Bake high-poly detail onto low-poly UVs",
                parameters={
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
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="auto_rig",
                description="Auto-rig a character mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string"},
                        "model_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="rigging",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_motion",
                description="Generate motion from text prompt",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "prompt": {"type": "string"},
                        "rigged_asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "prompt"],
                },
                handler=None,
                requires_workspace=True,
                category="animation",
            )
        )

        self.register(
            ToolDefinition(
                name="list_assets",
                description="List assets in the workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "category": {"type": "string", "description": "Filter by category"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="workspace",
            )
        )

        self.register(
            ToolDefinition(
                name="get_asset_info",
                description="Get detailed info about a specific asset",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="workspace",
            )
        )

        self.register(
            ToolDefinition(
                name="delete_asset",
                description="Permanently delete an asset from workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                destructive=True,
                category="workspace",
            )
        )

        self.register(
            ToolDefinition(
                name="export_mesh",
                description="Export a mesh as GLB/OBJ/FBX/STL/PLY",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                        "format": {"type": "string", "enum": ["glb", "obj", "fbx", "stl", "ply"]},
                    },
                    "required": ["workspace_id", "asset_id"],
                },
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="export",
            )
        )

        self.register(
            ToolDefinition(
                name="export_engine_pack",
                description="Export a game-engine-ready package",
                parameters={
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
                handler=None,
                requires_workspace=True,
                requires_asset=True,
                category="export",
            )
        )

        self.register(
            ToolDefinition(
                name="archive_workspace",
                description="Download selected workspace categories as .tar.gz",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "include": {"type": "array", "items": {"type": "string"}},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="export",
            )
        )

        self.register(
            ToolDefinition(
                name="search_project_docs",
                description="Search ForMesh3D docs for owner, architecture, features, setup, or how it works",
                parameters={
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": "Search query or topic"},
                    },
                    "required": ["query"],
                },
                handler=None,
                requires_workspace=False,
                requires_asset=False,
                category="docs",
            )
        )

        self.register(
            ToolDefinition(
                name="get_operation_status",
                description="Check status, progress and result of a running workspace operation",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "operation_id": {"type": "string", "description": "Operation ID returned by a previous tool"},
                    },
                    "required": ["workspace_id", "operation_id"],
                },
                handler=None,
                requires_workspace=True,
                category="workspace",
            )
        )

        # Refinement
        self.register(
            ToolDefinition(
                name="refine_mesh",
                description="Refine an existing 3D mesh using a reference image",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Workspace ID"},
                        "image_file_id": {"type": "string", "description": "Uploaded reference image file ID"},
                        "mesh_file_id": {"type": "string", "description": "Uploaded mesh file ID (optional if workspace has active mesh)"},
                        "model_preference": {"type": "string", "description": "Model ID (optional)"},
                        "resolution": {"type": "integer", "enum": [512, 1024, 1536]},
                        "output_format": {"type": "string", "enum": ["glb", "obj"]},
                    },
                    "required": ["workspace_id", "image_file_id"],
                },
                handler=None,
                requires_workspace=True,
                category="mesh_processing",
            )
        )

        # Uploads & Storage
        self.register(
            ToolDefinition(
                name="list_uploads",
                description="List uploaded images and meshes belonging to the active workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "file_type": {"type": "string", "description": "Optional filter: image or mesh"},
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="uploads",
            )
        )

        self.register(
            ToolDefinition(
                name="get_upload_metadata",
                description="Get metadata for a specific uploaded image or mesh file ID",
                parameters={
                    "type": "object",
                    "properties": {
                        "file_id": {"type": "string", "description": "Uploaded file ID"},
                    },
                    "required": ["file_id"],
                },
                handler=None,
                requires_workspace=False,
                category="uploads",
            )
        )

        self.register(
            ToolDefinition(
                name="delete_upload",
                description="Permanently delete an uploaded file from storage by file ID",
                parameters={
                    "type": "object",
                    "properties": {
                        "file_id": {"type": "string", "description": "Uploaded file ID"},
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                    },
                    "required": ["file_id", "workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="uploads",
            )
        )

        self.register(
            ToolDefinition(
                name="get_storage_breakdown",
                description="Get storage usage breakdown by category",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="system",
            )
        )

        # Models, System & Jobs
        self.register(
            ToolDefinition(
                name="list_available_models",
                description="List enabled and available 3D models across features",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="system",
            )
        )

        self.register(
            ToolDefinition(
                name="get_system_stats",
                description="Get live GPU, VRAM, CPU, RAM, and scheduler queue status",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="system",
            )
        )

        self.register(
            ToolDefinition(
                name="list_jobs",
                description="List recent jobs and their statuses from job history",
                parameters={
                    "type": "object",
                    "properties": {
                        "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                    },
                },
                handler=None,
                requires_workspace=False,
                category="jobs",
            )
        )

        self.register(
            ToolDefinition(
                name="cancel_job",
                description="Cancel a queued or running job by its job ID",
                parameters={
                    "type": "object",
                    "properties": {
                        "job_id": {"type": "string", "description": "Canonical scheduler job ID"},
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                    },
                    "required": ["job_id", "workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="jobs",
            )
        )

        # Workflows & Motion Discovery
        self.register(
            ToolDefinition(
                name="list_workflows",
                description="List saved node workflow definitions",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="list_motion_presets",
                description="List bundled motion/animation presets",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="animation",
            )
        )
        self.register(
            ToolDefinition(
                name="get_model_parameters",
                description="Get the parameter schema for a specific model (types, defaults, constraints). Call list_available_models first to see available model IDs.",
                parameters={
                    "type": "object",
                    "properties": {
                        "model_id": {"type": "string", "description": "Canonical model ID from list_available_models"},
                    },
                    "required": ["model_id"],
                },
                handler=None,
                requires_workspace=False,
                category="system",
            )
        )

    def register(self, tool: ToolDefinition) -> None:
        """Register a tool definition."""
        if tool.name in self._tools:
            raise ValueError(f"Tool already registered: {tool.name}")
        if tool.parameters.get("type") == "object":
            tool.parameters.setdefault("additionalProperties", False)
        self._tools[tool.name] = tool

    def get(self, name: str) -> Optional[ToolDefinition]:
        """Get a tool by name."""
        return self._tools.get(name)

    def get_all(self) -> List[ToolDefinition]:
        """Get all registered tools."""
        return list(self._tools.values())

    def get_schemas(self) -> List[Dict[str, Any]]:
        """Get OpenAI-compatible function schemas for all tools."""
        return [
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                },
            }
            for tool in self._tools.values()
        ]

    def get_schemas_for_category(self, category: str) -> List[Dict[str, Any]]:
        """Get schemas for tools in a specific category."""
        return [
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                },
            }
            for tool in self._tools.values()
            if tool.category == category
        ]

    def validate_tool_call(self, name: str, arguments: Dict[str, Any]) -> tuple[bool, Optional[str]]:
        """Validate tool arguments recursively against the registered JSON Schema."""
        tool = self.get(name)
        if not tool:
            return False, f"Unknown tool: {name}"
        if not isinstance(arguments, dict):
            return False, "Tool arguments must be a JSON object"
        error = _validate_schema_value(arguments, tool.parameters, "arguments")
        return (False, error) if error else (True, None)


# Global registry instance
_registry: Optional[ToolRegistry] = None


def get_tool_registry() -> ToolRegistry:
    """Get the global tool registry instance."""
    global _registry
    if _registry is None:
        _registry = ToolRegistry()
    return _registry
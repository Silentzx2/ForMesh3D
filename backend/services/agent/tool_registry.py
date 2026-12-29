"""Typed tool registry for ForMesh3D autonomous workflow Agent."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional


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
    category: str = "workflows"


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
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


_WORKFLOW_NODE_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "id": {"type": "string", "minLength": 1, "maxLength": 128},
        "node_type": {
            "type": "string",
            "enum": [
                "image_input",
                "mesh_input",
                "text_input",
                "image_to_3d",
                "texture_pbr",
                "retopology",
                "mesh_refinement",
                "uv_unwrap",
                "segmentation",
                "auto_rig",
                "output_mesh",
            ],
        },
        "type": {"type": "string", "maxLength": 64},
        "label": {"type": "string", "maxLength": 128},
        "position": {
            "type": "object",
            "properties": {
                "x": {"type": "number"},
                "y": {"type": "number"},
            },
            "required": ["x", "y"],
            "additionalProperties": False,
        },
        "model_id": {"type": "string", "maxLength": 128},
        "model_parameters": {"type": "object", "additionalProperties": True},
        "parameters": {"type": "object", "additionalProperties": True},
        "inputs": {"type": "object", "additionalProperties": True},
        "input_bindings": {"type": "object", "additionalProperties": True},
    },
    "required": ["id"],
    "additionalProperties": True,
}

_WORKFLOW_EDGE_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "id": {"type": "string", "minLength": 1, "maxLength": 128},
        "source_node_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "source_port": {"type": "string", "minLength": 1, "maxLength": 64},
        "target_node_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "target_port": {"type": "string", "minLength": 1, "maxLength": 64},
        "source": {
            "type": "object",
            "properties": {
                "node_id": {"type": "string", "minLength": 1, "maxLength": 128},
                "port_id": {"type": "string", "minLength": 1, "maxLength": 64},
            },
            "required": ["node_id", "port_id"],
            "additionalProperties": True,
        },
        "target": {
            "type": "object",
            "properties": {
                "node_id": {"type": "string", "minLength": 1, "maxLength": 128},
                "port_id": {"type": "string", "minLength": 1, "maxLength": 64},
            },
            "required": ["node_id", "port_id"],
            "additionalProperties": True,
        },
    },
    "required": [],
    "additionalProperties": True,
}

_WORKFLOW_DEFINITION_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "format": {"type": "string"},
        "schema_version": {"type": "integer", "minimum": 1},
        "name": {"type": "string", "maxLength": 200},
        "description": {"type": "string", "maxLength": 1000},
        "nodes": {"type": "array", "minItems": 1, "maxItems": 64, "items": _WORKFLOW_NODE_SCHEMA},
        "edges": {"type": "array", "maxItems": 128, "items": _WORKFLOW_EDGE_SCHEMA},
        "metadata": {"type": "object", "additionalProperties": True},
    },
    "required": ["nodes", "edges"],
    "additionalProperties": True,
}


class ToolRegistry:
    """Registry of allowlisted autonomous Agent tools (planning, discovery, and workflows)."""

    def __init__(self):
        self._tools: Dict[str, ToolDefinition] = {}
        self._register_builtin_tools()

    def _register_builtin_tools(self) -> None:
        self.register(
            ToolDefinition(
                name="update_plan",
                description="Create or update the live Execution Plan steps shown to the user while working autonomously",
                parameters={
                    "type": "object",
                    "properties": {
                        "goal": {"type": "string", "maxLength": 200},
                        "steps": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 8,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "id": {"type": "string", "minLength": 1, "maxLength": 64},
                                    "title": {"type": "string", "minLength": 1, "maxLength": 160},
                                    "status": {
                                        "type": "string",
                                        "enum": ["pending", "in_progress", "completed", "failed"],
                                    },
                                    "detail": {"type": "string", "maxLength": 240},
                                },
                                "required": ["id", "title", "status"],
                                "additionalProperties": False,
                            },
                        },
                    },
                    "required": ["steps"],
                },
                handler=None,
                requires_workspace=False,
                category="planning",
            )
        )

        self.register(
            ToolDefinition(
                name="get_workflow_catalog",
                description="Get available workflow node types, typed ports, and ready/installed models",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="workflows",
            )
        )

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
                name="list_uploads",
                description="List uploaded images or meshes available in the active workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                        "file_type": {"type": "string", "enum": ["image", "mesh"]},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="discovery",
            )
        )

        self.register(
            ToolDefinition(
                name="list_assets",
                description="List meshes and derived assets in the active workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="discovery",
            )
        )

        self.register(
            ToolDefinition(
                name="save_workflow",
                description="Create or update a workflow DAG definition (nodes and edges)",
                parameters={
                    "type": "object",
                    "properties": {
                        "workflow_id": {"type": "string"},
                        "name": {"type": "string", "minLength": 1, "maxLength": 200},
                        "description": {"type": "string", "maxLength": 1000},
                        "definition": _WORKFLOW_DEFINITION_SCHEMA,
                    },
                    "required": ["name", "definition"],
                },
                handler=None,
                requires_workspace=False,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="validate_workflow",
                description="Validate a workflow DAG definition, port connections, and model readiness",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "definition": _WORKFLOW_DEFINITION_SCHEMA,
                    },
                    "required": ["definition"],
                },
                handler=None,
                requires_workspace=False,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="run_workflow",
                description="Execute a saved workflow or inline workflow definition in the active workspace",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "workflow_id": {"type": "string"},
                        "definition": _WORKFLOW_DEFINITION_SCHEMA,
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="get_workflow_run",
                description="Get current status, per-node attempts, progress, and output asset IDs for a workflow run",
                parameters={
                    "type": "object",
                    "properties": {
                        "run_id": {"type": "string", "minLength": 1},
                    },
                    "required": ["run_id"],
                },
                handler=None,
                requires_workspace=False,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="cancel_workflow_run",
                description="Cancel an active workflow run (destructive — requires user approval)",
                parameters={
                    "type": "object",
                    "properties": {
                        "run_id": {"type": "string", "minLength": 1},
                    },
                    "required": ["run_id"],
                },
                handler=None,
                requires_workspace=False,
                destructive=True,
                category="workflows",
            )
        )

        self.register(
            ToolDefinition(
                name="search_knowledge_docs",
                description="Search ForMesh3D architecture, API, and workflow documentation via FTS5",
                parameters={
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "minLength": 1, "maxLength": 300},
                        "limit": {"type": "integer", "minimum": 1, "maximum": 8},
                    },
                    "required": ["query"],
                },
                handler=None,
                requires_workspace=False,
                category="knowledge",
            )
        )

        self.register(
            ToolDefinition(
                name="get_workspace_state",
                description="Inspect authoritative workspace state, active mesh asset, and persisted assets",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string", "description": "Active workspace ID"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="discovery",
            )
        )

        self.register(
            ToolDefinition(
                name="get_job_status",
                description="Get scheduler job status, progress, stage, active mesh asset ID, and output metadata",
                parameters={
                    "type": "object",
                    "properties": {
                        "job_id": {"type": "string", "minLength": 1},
                    },
                    "required": ["job_id"],
                },
                handler=None,
                requires_workspace=False,
                category="inspection",
            )
        )

        self.register(
            ToolDefinition(
                name="get_operation_status",
                description="Get SQLite-backed workspace operation status, progress, and output asset ID",
                parameters={
                    "type": "object",
                    "properties": {
                        "operation_id": {"type": "string", "minLength": 1},
                    },
                    "required": ["operation_id"],
                },
                handler=None,
                requires_workspace=False,
                category="inspection",
            )
        )

        self.register(
            ToolDefinition(
                name="check_lod_capability",
                description="Check whether a persisted workspace mesh is eligible for static LOD generation",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_lods",
                description="Queue static mesh LOD chain generation (LOD1-LOD3) via meshoptimizer_lod",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                        "lod_preset": {
                            "type": "string",
                            "enum": ["cinematic", "high", "medium", "low", "mobile", "custom"],
                        },
                        "lod_count": {"type": "integer", "minimum": 1, "maximum": 3},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="check_collision_capability",
                description="Check whether a persisted workspace mesh is eligible for collision generation",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_collision",
                description="Queue static mesh collision generation (CoACD decomposition, hull, or primitive proxy)",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "asset_id": {"type": "string"},
                        "method": {
                            "type": "string",
                            "enum": ["convex_decomposition", "convex_hull", "primitive_proxy"],
                        },
                        "quality": {
                            "type": "string",
                            "enum": ["fast", "balanced", "precise", "custom"],
                        },
                    },
                    "required": ["workspace_id"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="check_bake_capability",
                description="Inspect UV0 readiness and spatial overlap for high-to-low Cycles texture baking",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "low_asset_id": {"type": "string"},
                        "high_asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "low_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="bake_textures",
                description="Queue high-to-low Cycles texture baking (normal, AO, curvature, ORM)",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "high_asset_id": {"type": "string"},
                        "low_asset_id": {"type": "string"},
                        "quality": {"type": "string", "enum": ["fast", "balanced", "high"]},
                        "resolution": {"type": "integer", "enum": [512, 1024, 2048, 4096]},
                        "normal_convention": {"type": "string", "enum": ["opengl", "directx"]},
                    },
                    "required": ["workspace_id", "high_asset_id", "low_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="get_export_profiles",
                description="List supported game engine export profiles (Unreal 5, Unity, Godot 4, Generic glTF)",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="check_export_inventory",
                description="Inspect persisted visual, baked, LOD, and collision readiness for a workspace source asset",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "source_asset_id": {"type": "string"},
                    },
                    "required": ["workspace_id", "source_asset_id"],
                },
                handler=None,
                requires_workspace=True,
                category="optimization",
            )
        )

        self.register(
            ToolDefinition(
                name="list_motion_checkpoints",
                description="List available motion generation checkpoints and compatibility metadata",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="animation",
            )
        )

        self.register(
            ToolDefinition(
                name="list_motion_presets",
                description="List bundled motion preset clips",
                parameters={"type": "object", "properties": {}},
                handler=None,
                requires_workspace=False,
                category="animation",
            )
        )

        self.register(
            ToolDefinition(
                name="generate_motion",
                description="Queue 3D motion generation for a rigged workspace mesh",
                parameters={
                    "type": "object",
                    "properties": {
                        "workspace_id": {"type": "string"},
                        "prompt": {"type": "string", "minLength": 1, "maxLength": 500},
                        "duration": {"type": "number", "minimum": 0.5, "maximum": 30.0},
                        "input_asset_id": {"type": "string"},
                        "checkpoint": {"type": "string"},
                        "seed": {"type": "integer", "minimum": 0},
                    },
                    "required": ["workspace_id", "prompt"],
                },
                handler=None,
                requires_workspace=True,
                destructive=True,
                category="animation",
            )
        )

    def register(self, tool: ToolDefinition) -> None:
        if tool.name in self._tools:
            raise ValueError(f"Tool already registered: {tool.name}")
        if tool.parameters.get("type") == "object":
            tool.parameters.setdefault("additionalProperties", False)
        self._tools[tool.name] = tool

    def get(self, name: str) -> Optional[ToolDefinition]:
        return self._tools.get(name)

    def get_all(self) -> List[ToolDefinition]:
        return list(self._tools.values())

    def get_definitions_for_names(self, names: List[str]) -> List[ToolDefinition]:
        return [self._tools[name] for name in names if name in self._tools]

    def get_schemas(self) -> List[Dict[str, Any]]:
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
        tool = self.get(name)
        if not tool:
            return False, f"Unknown tool: {name}"
        if not isinstance(arguments, dict):
            return False, "Tool arguments must be a JSON object"
        error = _validate_schema_value(arguments, tool.parameters, "arguments")
        return (False, error) if error else (True, None)


_global_registry: Optional[ToolRegistry] = None


def get_tool_registry() -> ToolRegistry:
    global _global_registry
    if _global_registry is None:
        _global_registry = ToolRegistry()
    return _global_registry

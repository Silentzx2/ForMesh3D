"""LOD, collision, texture bake, and engine export tools backed by direct scheduler routes."""

from __future__ import annotations

import math
from typing import Any
from urllib.parse import urlencode

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import (
    backend_call,
    direct_job_response,
    safe_nested_error,
    strip_internal_paths,
    validate_id,
)

_JOB_FIELDS = (
    "job_id",
    "operation_id",
    "workspace_id",
    "source_asset_id",
    "high_asset_id",
    "low_asset_id",
    "method",
    "quality",
    "status",
    "message",
    "reused",
)
_BAKE_MAP_KEYS = frozenset({"normal", "ao", "curvature", "base_color", "orm_pack"})
_BAKE_MAP_CHANNELS = frozenset({"normal", "ao", "curvature", "orm", "base_color", "thumb"})


def _history(payload: Any) -> dict[str, Any]:
    result = strip_internal_paths(payload)
    if not isinstance(result, dict):
        raise ToolError("ForMesh3D returned an invalid operation history response")
    operations = result.get("operations")
    if isinstance(operations, list):
        for operation in operations:
            if isinstance(operation, dict):
                operation["error"] = safe_nested_error(operation.get("error"))
    return result


def _optional_id(value: str | None, label: str) -> str | None:
    return validate_id(value, label) if value is not None else None


def _truthy_query(raw: str | None, name: str, default: bool) -> bool:
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if normalized not in {"true", "false"}:
        raise ToolError(f"{name} must be true or false")
    return normalized == "true"


def register_mesh_postprocess_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def get_lod_profiles() -> dict[str, Any]:
        """Get backend-owned LOD profiles, format support, and parameter bounds."""
        result = await backend_call(backend.request_json("GET", "/api/v1/lod/profiles"))
        return strip_internal_paths(result) if isinstance(result, dict) else {"profiles": result}

    @server.tool()
    async def check_lod_capability(
        workspace_id: str,
        asset_id: str | None = None,
    ) -> dict[str, Any]:
        """Check whether a persisted workspace mesh is eligible for static LOD generation."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        params: dict[str, Any] = {"workspace_id": safe_workspace_id}
        if asset_id is not None:
            params["asset_id"] = validate_id(asset_id, "asset_id")
        result = await backend_call(
            backend.request_json("GET", "/api/v1/lod/capability", params=params)
        )
        return strip_internal_paths(result)

    @server.tool()
    async def list_lod_operations(workspace_id: str, source_asset_id: str) -> dict[str, Any]:
        """List persisted LOD operations and verified levels for a workspace source mesh."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_asset_id = validate_id(source_asset_id, "source_asset_id")
        result = await backend_call(
            backend.request_json(
                "GET",
                f"/api/v1/lod/workspace/{safe_workspace_id}/assets/{safe_asset_id}",
            )
        )
        return _history(result)

    @server.tool()
    async def generate_lods(
        workspace_id: str,
        asset_id: str | None = None,
        mesh_file_id: str | None = None,
        lod_preset: str = "high",
        lod_count: int = 3,
        level_ratios: list[float] | None = None,
        max_error: float | None = None,
        preserve_boundary: bool | None = None,
        protect_sharp_features: bool | None = None,
        preserve_uv_seams: bool | None = None,
        model_preference: str | None = None,
        model_parameters: dict[str, Any] | None = None,
        parent_operation_id: str | None = None,
    ) -> dict[str, Any]:
        """Queue static LOD chain generation; returns scheduler job_id and operation_id."""
        payload: dict[str, Any] = {
            "workspace_id": validate_id(workspace_id, "workspace_id"),
            "lod_preset": lod_preset,
            "lod_count": lod_count,
        }
        for key, value in (
            ("asset_id", _optional_id(asset_id, "asset_id")),
            ("mesh_file_id", _optional_id(mesh_file_id, "mesh_file_id")),
            ("level_ratios", level_ratios),
            ("max_error", max_error),
            ("preserve_boundary", preserve_boundary),
            ("protect_sharp_features", protect_sharp_features),
            ("preserve_uv_seams", preserve_uv_seams),
            ("model_preference", _optional_id(model_preference, "model_preference")),
            ("model_parameters", model_parameters),
            ("parent_operation_id", _optional_id(parent_operation_id, "parent_operation_id")),
        ):
            if value is not None:
                payload[key] = value
        result = await backend_call(backend.request_json("POST", "/api/v1/lod", payload=payload))
        return direct_job_response(result, _JOB_FIELDS)

    @server.tool()
    async def get_collision_profiles() -> dict[str, Any]:
        """Get collision methods, quality presets, parameter schemas, and format support."""
        result = await backend_call(
            backend.request_json("GET", "/api/v1/collision/profiles")
        )
        return strip_internal_paths(result) if isinstance(result, dict) else {"profiles": result}

    @server.tool()
    async def check_collision_capability(
        workspace_id: str,
        asset_id: str | None = None,
    ) -> dict[str, Any]:
        """Check whether a persisted workspace mesh is eligible for collision generation."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        params: dict[str, Any] = {"workspace_id": safe_workspace_id}
        if asset_id is not None:
            params["asset_id"] = validate_id(asset_id, "asset_id")
        result = await backend_call(
            backend.request_json("GET", "/api/v1/collision/capability", params=params)
        )
        return strip_internal_paths(result)

    @server.tool()
    async def list_collision_operations(
        workspace_id: str,
        source_asset_id: str,
    ) -> dict[str, Any]:
        """List persisted collision operations and artifacts for a workspace source mesh."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_asset_id = validate_id(source_asset_id, "source_asset_id")
        result = await backend_call(
            backend.request_json(
                "GET",
                f"/api/v1/collision/workspace/{safe_workspace_id}/assets/{safe_asset_id}",
            )
        )
        return _history(result)

    @server.tool()
    async def generate_collision(
        workspace_id: str,
        asset_id: str | None = None,
        mesh_file_id: str | None = None,
        method: str = "convex_decomposition",
        quality: str | None = None,
        parameters: dict[str, Any] | None = None,
        parent_operation_id: str | None = None,
    ) -> dict[str, Any]:
        """Queue static collision generation (convex decomposition, hull, or primitive proxy)."""
        payload: dict[str, Any] = {
            "workspace_id": validate_id(workspace_id, "workspace_id"),
            "method": method,
        }
        for key, value in (
            ("asset_id", _optional_id(asset_id, "asset_id")),
            ("mesh_file_id", _optional_id(mesh_file_id, "mesh_file_id")),
            ("quality", quality),
            ("parameters", parameters),
            ("parent_operation_id", _optional_id(parent_operation_id, "parent_operation_id")),
        ):
            if value is not None:
                payload[key] = value
        result = await backend_call(
            backend.request_json("POST", "/api/v1/collision", payload=payload)
        )
        return direct_job_response(result, _JOB_FIELDS)

    @server.tool()
    async def get_bake_profiles() -> dict[str, Any]:
        """Get texture bake presets, parameter bounds, and Blender runtime readiness."""
        result = await backend_call(backend.request_json("GET", "/api/v1/bake/profiles"))
        return strip_internal_paths(result) if isinstance(result, dict) else {"profiles": result}

    @server.tool()
    async def list_bake_candidates(workspace_id: str) -> dict[str, Any]:
        """List persisted workspace meshes eligible as high-poly source or low-poly bake target."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        result = await backend_call(
            backend.request_json(
                "GET", f"/api/v1/bake/workspace/{safe_workspace_id}/candidates"
            )
        )
        return strip_internal_paths(result)

    @server.tool()
    async def check_bake_capability(
        workspace_id: str,
        low_asset_id: str,
        high_asset_id: str | None = None,
    ) -> dict[str, Any]:
        """Check UV0 readiness and high/low spatial overlap before texture baking."""
        params: dict[str, Any] = {
            "workspace_id": validate_id(workspace_id, "workspace_id"),
            "low_asset_id": validate_id(low_asset_id, "low_asset_id"),
        }
        if high_asset_id is not None:
            params["high_asset_id"] = validate_id(high_asset_id, "high_asset_id")
        result = await backend_call(
            backend.request_json("GET", "/api/v1/bake/capability", params=params)
        )
        return strip_internal_paths(result)

    @server.tool()
    async def list_bake_operations(workspace_id: str, low_asset_id: str) -> dict[str, Any]:
        """List persisted bake operations, QA metrics, baked GLB, and PNG maps for a low-poly asset."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_low_id = validate_id(low_asset_id, "low_asset_id")
        result = await backend_call(
            backend.request_json(
                "GET",
                f"/api/v1/bake/workspace/{safe_workspace_id}/assets/{safe_low_id}",
            )
        )
        return _history(result)

    @server.tool()
    async def bake_textures(
        workspace_id: str,
        high_asset_id: str,
        low_asset_id: str,
        quality: str = "balanced",
        resolution: int = 2048,
        normal_convention: str = "opengl",
        bit_depth_normal: int = 8,
        cage_extrusion: float = 0.02,
        max_ray_distance: float = 0.08,
        ao_samples: int = 32,
        normal_samples: int = 4,
        ao_distance: float = 0.25,
        curvature_contrast: float = 1.5,
        margin_px: int = 16,
        maps: dict[str, bool] | None = None,
        parent_operation_id: str | None = None,
        regenerate: bool = False,
    ) -> dict[str, Any]:
        """Queue high-to-low Cycles texture baking and ORM packing."""
        payload: dict[str, Any] = {
            "workspace_id": validate_id(workspace_id, "workspace_id"),
            "high_asset_id": validate_id(high_asset_id, "high_asset_id"),
            "low_asset_id": validate_id(low_asset_id, "low_asset_id"),
            "quality": quality,
            "resolution": resolution,
            "normal_convention": normal_convention,
            "bit_depth_normal": bit_depth_normal,
            "cage_extrusion": cage_extrusion,
            "max_ray_distance": max_ray_distance,
            "ao_samples": ao_samples,
            "normal_samples": normal_samples,
            "ao_distance": ao_distance,
            "curvature_contrast": curvature_contrast,
            "margin_px": margin_px,
            "regenerate": regenerate,
        }
        if maps is not None:
            if set(maps) - _BAKE_MAP_KEYS or any(not isinstance(v, bool) for v in maps.values()):
                raise ToolError(
                    "maps accepts only boolean normal, ao, curvature, base_color, and orm_pack"
                )
            payload["maps"] = maps
        if parent_operation_id is not None:
            payload["parent_operation_id"] = validate_id(
                parent_operation_id, "parent_operation_id"
            )
        result = await backend_call(
            backend.request_json("POST", "/api/v1/bake", payload=payload)
        )
        return direct_job_response(result, _JOB_FIELDS)

    @server.tool()
    async def get_baked_map_route(
        workspace_id: str,
        operation_id: str,
        map_name: str,
    ) -> dict[str, Any]:
        """Return the authenticated relative route that streams one baked PNG map; bytes stay out of JSON."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_operation_id = validate_id(operation_id, "operation_id")
        clean_map = map_name.strip().lower()
        if clean_map not in _BAKE_MAP_CHANNELS:
            raise ToolError(
                "map_name must be one of normal, ao, curvature, orm, base_color, thumb"
            )
        return {
            "workspace_id": safe_workspace_id,
            "operation_id": safe_operation_id,
            "map_name": clean_map,
            "download_url": (
                f"/mcp/api/v1/bake/workspace/{safe_workspace_id}/operations/"
                f"{safe_operation_id}/map/{clean_map}"
            ),
            "next_step": "GET the relative route with the MCP Bearer token to stream the PNG.",
        }

    @server.tool()
    async def get_engine_export_profiles() -> dict[str, Any]:
        """Get game engine export profiles, conventions, and container support."""
        result = await backend_call(
            backend.request_json("GET", "/api/v1/system/export/profiles")
        )
        return strip_internal_paths(result) if isinstance(result, dict) else {"profiles": result}

    @server.tool()
    async def get_engine_export_inventory(
        workspace_id: str,
        source_asset_id: str,
    ) -> dict[str, Any]:
        """Inspect available LODs, collision, baked maps, and baked GLB for an export source asset."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_asset_id = validate_id(source_asset_id, "source_asset_id")
        result = await backend_call(
            backend.request_json(
                "GET",
                f"/api/v1/system/workspaces/{safe_workspace_id}/export-inventory",
                params={"source_asset_id": safe_asset_id},
            )
        )
        return strip_internal_paths(result)

    @server.tool()
    async def export_engine_package(
        workspace_id: str,
        source_asset_id: str,
        engine_profile: str = "unreal_5",
        container_format: str = "auto",
        include_lods: bool = True,
        include_collision: bool = True,
        include_baked_maps: bool = True,
        pivot_mode: str = "keep",
        target_height_m: float | None = None,
        texture_resolution: str = "original",
        pack_orm: bool = True,
        normal_convention: str = "auto",
        asset_name: str | None = None,
    ) -> dict[str, Any]:
        """Return the authenticated relative route that builds and streams an engine-ready .zip package."""
        safe_workspace_id = validate_id(workspace_id, "workspace_id")
        safe_asset_id = validate_id(source_asset_id, "source_asset_id")
        if not engine_profile.strip() or len(engine_profile) > 64:
            raise ToolError("engine_profile must be a non-empty profile ID")
        if not container_format.strip() or len(container_format) > 16:
            raise ToolError("container_format must be a non-empty container ID")
        if not pivot_mode.strip() or len(pivot_mode) > 32:
            raise ToolError("pivot_mode must be a non-empty mode")
        if not texture_resolution.strip() or len(texture_resolution) > 16:
            raise ToolError("texture_resolution must be a non-empty value")
        if not normal_convention.strip() or len(normal_convention) > 16:
            raise ToolError("normal_convention must be a non-empty convention")
        if asset_name is not None and len(asset_name) > 64:
            raise ToolError("asset_name must be at most 64 characters")
        if target_height_m is not None and (
            not math.isfinite(target_height_m) or target_height_m <= 0
        ):
            raise ToolError("target_height_m must be a positive finite number")
        options: dict[str, Any] = {
            "source_asset_id": safe_asset_id,
            "engine_profile": engine_profile.strip(),
            "container_format": container_format.strip(),
            "include_lods": include_lods,
            "include_collision": include_collision,
            "include_baked_maps": include_baked_maps,
            "pivot_mode": pivot_mode.strip(),
            "texture_resolution": texture_resolution.strip(),
            "pack_orm": pack_orm,
            "normal_convention": normal_convention.strip(),
        }
        if target_height_m is not None:
            options["target_height_m"] = target_height_m
        if asset_name is not None:
            options["asset_name"] = asset_name
        query = urlencode(
            {
                key: str(value).lower() if isinstance(value, bool) else value
                for key, value in options.items()
            }
        )
        return {
            "workspace_id": safe_workspace_id,
            "source_asset_id": safe_asset_id,
            "download_url": (
                f"/mcp/api/v1/system/workspaces/{safe_workspace_id}/export-package?{query}"
            ),
            "method": "GET",
            "options": options,
            "next_step": (
                "GET the relative route with the MCP Bearer token to build and stream the .zip; "
                "package bytes are never returned inside MCP JSON."
            ),
        }


def validate_engine_export_query(
    workspace_id: str,
    query_items: list[tuple[str, str]],
) -> tuple[str, dict[str, Any]]:
    """Validate the GET proxy query and build the canonical backend POST payload."""
    safe_workspace_id = validate_id(workspace_id, "workspace_id")
    allowed = {
        "source_asset_id",
        "engine_profile",
        "container_format",
        "include_lods",
        "include_collision",
        "include_baked_maps",
        "pivot_mode",
        "target_height_m",
        "texture_resolution",
        "pack_orm",
        "normal_convention",
        "asset_name",
    }
    raw = dict(query_items)
    if set(raw) - allowed:
        raise ToolError("Unsupported export package query parameter")
    if "source_asset_id" not in raw:
        raise ToolError("source_asset_id is required")

    def text(name: str, default: str, max_len: int) -> str:
        value = raw.get(name, default).strip()
        if not value or len(value) > max_len:
            raise ToolError(f"{name} is invalid")
        return value

    payload: dict[str, Any] = {
        "source_asset_id": validate_id(raw["source_asset_id"], "source_asset_id"),
        "engine_profile": text("engine_profile", "unreal_5", 64),
        "container_format": text("container_format", "auto", 16),
        "include_lods": _truthy_query(raw.get("include_lods"), "include_lods", True),
        "include_collision": _truthy_query(
            raw.get("include_collision"), "include_collision", True
        ),
        "include_baked_maps": _truthy_query(
            raw.get("include_baked_maps"), "include_baked_maps", True
        ),
        "pivot_mode": text("pivot_mode", "keep", 32),
        "texture_resolution": text("texture_resolution", "original", 16),
        "pack_orm": _truthy_query(raw.get("pack_orm"), "pack_orm", True),
        "normal_convention": text("normal_convention", "auto", 16),
    }
    if "target_height_m" in raw:
        try:
            height = float(raw["target_height_m"])
        except ValueError as exc:
            raise ToolError("target_height_m must be a number") from exc
        if not math.isfinite(height) or height <= 0:
            raise ToolError("target_height_m must be a positive finite number")
        payload["target_height_m"] = height
    if "asset_name" in raw:
        name = raw["asset_name"]
        if len(name) > 64:
            raise ToolError("asset_name must be at most 64 characters")
        payload["asset_name"] = name
    return safe_workspace_id, payload

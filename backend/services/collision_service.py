"""Static-mesh Collision Generation, Preflight Inspection, and QA Validation Service."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import resource
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import trimesh
from scipy.spatial import cKDTree

logger = logging.getLogger(__name__)

SUPPORTED_COLLISION_EXTS = frozenset({".glb", ".gltf", ".obj", ".ply", ".stl"})
UNSUPPORTED_COLLISION_EXTS = frozenset({".fbx", ".usdz", ".dae", ".vrm"})
MAX_SOURCE_BYTES = 200 * 1024 * 1024
MIN_SOURCE_TRIANGLES = 4
MAX_TOTAL_HULLS = 256
MAX_TOTAL_OUTPUT_TRIANGLES = 250_000
COACD_DENSE_DECIMATE_THRESHOLD = 20_000
COACD_WORKING_TARGET_FACES = 16_000
COACD_TIMEOUT_SECONDS = 300
COACD_VERSION = "1.0.14"

COLLISION_METHODS: Dict[str, Dict[str, Any]] = {
    "convex_decomposition": {
        "id": "convex_decomposition",
        "label": "Convex Decomposition",
        "description": "Splits concave shapes into multiple tight convex hulls via CoACD 1.0.14.",
        "backend": f"CoACD {COACD_VERSION}",
        "supports_quality_profiles": True,
        "default_quality": "balanced",
    },
    "convex_hull": {
        "id": "convex_hull",
        "label": "Single Convex Hull",
        "description": "Wraps geometry in one convex hull. Fills holes and concavities cleanly for cheap contacts.",
        "backend": f"Trimesh {trimesh.__version__} (Qhull)",
        "supports_quality_profiles": False,
        "default_quality": None,
    },
    "primitive_proxy": {
        "id": "primitive_proxy",
        "label": "Primitive Proxy",
        "description": "Fits analytical Box, Sphere, or Capsule geometry for fast physics proxies.",
        "backend": f"Trimesh {trimesh.__version__}",
        "supports_quality_profiles": False,
        "default_quality": None,
    },
}

# Benchmark-derived presets for CoACD 1.0.14 (see PLANS/02 & 04)
COACD_QUALITY_PRESETS: Dict[str, Dict[str, Any]] = {
    "fast": {
        "id": "fast",
        "label": "Fast",
        "description": "Low latency and low hull triangle budget (decimated <=128 verts/hull, max 32 hulls).",
        "params": {
            "threshold": 0.08,
            "preprocess_mode": "auto",
            "preprocess_resolution": 30,
            "resolution": 1000,
            "mcts_nodes": 12,
            "mcts_iterations": 60,
            "mcts_max_depth": 2,
            "pca": False,
            "merge": True,
            "max_convex_hull": 32,
            "decimate": True,
            "max_ch_vertex": 128,
            "extrude": False,
            "extrude_margin": 0.01,
            "seed": 42,
            "component_scope": "per_node",
        },
    },
    "balanced": {
        "id": "balanced",
        "label": "Balanced",
        "description": "Recommended concave fit with decimated hulls (<=256 verts/hull).",
        "params": {
            "threshold": 0.05,
            "preprocess_mode": "auto",
            "preprocess_resolution": 36,
            "resolution": 1400,
            "mcts_nodes": 14,
            "mcts_iterations": 90,
            "mcts_max_depth": 2,
            "pca": False,
            "merge": True,
            "max_convex_hull": 48,
            "decimate": True,
            "max_ch_vertex": 256,
            "extrude": False,
            "extrude_margin": 0.01,
            "seed": 42,
            "component_scope": "per_node",
        },
    },
    "precise": {
        "id": "precise",
        "label": "Precise",
        "description": "Tighter concavity threshold and higher sampling/MCTS search budget.",
        "params": {
            "threshold": 0.035,
            "preprocess_mode": "auto",
            "preprocess_resolution": 45,
            "resolution": 1800,
            "mcts_nodes": 16,
            "mcts_iterations": 120,
            "mcts_max_depth": 3,
            "pca": False,
            "merge": True,
            "max_convex_hull": -1,
            "decimate": True,
            "max_ch_vertex": 384,
            "extrude": False,
            "extrude_margin": 0.01,
            "seed": 42,
            "component_scope": "per_node",
        },
    },
}

METHOD_PARAMETER_SCHEMAS: Dict[str, List[Dict[str, Any]]] = {
    "convex_decomposition": [
        {
            "key": "threshold",
            "label": "Concavity threshold",
            "type": "number",
            "min": 0.01,
            "max": 0.5,
            "step": 0.005,
            "default": 0.05,
            "unit": "normalized",
            "section": "quality",
            "description": "Concavity limit (normalized bbox metric). Lower values split into finer/more hulls and increase runtime.",
        },
        {
            "key": "resolution",
            "label": "Sampling resolution",
            "type": "integer",
            "min": 500,
            "max": 5000,
            "step": 100,
            "default": 1400,
            "unit": "samples",
            "section": "quality",
            "description": "Surface sampling resolution used to score concavity error during MCTS cuts.",
        },
        {
            "key": "mcts_nodes",
            "label": "MCTS candidate nodes",
            "type": "integer",
            "min": 8,
            "max": 40,
            "step": 2,
            "default": 14,
            "unit": "nodes",
            "section": "quality",
            "description": "Candidate cutting planes explored per tree node.",
        },
        {
            "key": "mcts_iterations",
            "label": "MCTS iterations",
            "type": "integer",
            "min": 40,
            "max": 300,
            "step": 10,
            "default": 90,
            "unit": "iterations",
            "section": "quality",
            "description": "Search budget per decomposition split. Higher values take longer with non-monotonic gains.",
        },
        {
            "key": "mcts_max_depth",
            "label": "MCTS max depth",
            "type": "integer",
            "min": 1,
            "max": 4,
            "step": 1,
            "default": 2,
            "unit": "depth",
            "section": "quality",
            "description": "Lookahead cutting depth. Depth 3+ markedly increases runtime on dense meshes.",
        },
        {
            "key": "preprocess_mode",
            "label": "Preprocess mode",
            "type": "enum",
            "options": ["auto", "on", "off"],
            "default": "auto",
            "unit": None,
            "section": "preprocess",
            "warning": "Off bypasses manifold remeshing and is unsafe on open or non-manifold geometry.",
            "description": "Manifold repair before CoACD cutting (Auto repairs only when input is non-manifold/open).",
        },
        {
            "key": "preprocess_resolution",
            "label": "Preprocess resolution",
            "type": "integer",
            "min": 20,
            "max": 100,
            "step": 5,
            "default": 36,
            "unit": "voxels",
            "section": "preprocess",
            "depends_on": {"key": "preprocess_mode", "not_equals": "off"},
            "description": "Voxel grid resolution for manifold preprocessing. Higher values keep detail at higher CPU/RAM cost.",
        },
        {
            "key": "merge",
            "label": "Merge adjacent hulls",
            "type": "boolean",
            "default": True,
            "unit": None,
            "section": "complexity",
            "description": "Combines neighboring convex parts that remain within concavity tolerance.",
        },
        {
            "key": "max_convex_hull",
            "label": "Max convex hulls",
            "type": "integer",
            "min": -1,
            "max": 128,
            "step": 1,
            "default": 48,
            "unit": "hulls",
            "section": "complexity",
            "depends_on": {"key": "merge", "equals": True},
            "warning": "Capping hulls below natural concavity may increase overfill.",
            "description": "Upper limit on merged hulls per component (-1 means unlimited).",
        },
        {
            "key": "decimate",
            "label": "Decimate hull vertices",
            "type": "boolean",
            "default": True,
            "unit": None,
            "section": "complexity",
            "description": "Caps vertex count per convex hull to reduce physics solver cost.",
        },
        {
            "key": "max_ch_vertex",
            "label": "Max vertices per hull",
            "type": "integer",
            "min": 16,
            "max": 1024,
            "step": 16,
            "default": 256,
            "unit": "vertices",
            "section": "complexity",
            "depends_on": {"key": "decimate", "equals": True},
            "description": "Per-hull vertex cap applied when hull decimation is enabled.",
        },
        {
            "key": "pca",
            "label": "PCA alignment",
            "type": "boolean",
            "default": False,
            "unit": None,
            "section": "adjustments",
            "description": "Aligns non-axis-oriented geometry along principal axes before cutting.",
        },
        {
            "key": "extrude",
            "label": "Extrude hulls",
            "type": "boolean",
            "default": False,
            "unit": None,
            "section": "adjustments",
            "warning": "Expands hulls outward and increases overlap/overfill.",
            "description": "Expands adjacent convex parts along shared cut planes to close narrow gaps.",
        },
        {
            "key": "extrude_margin",
            "label": "Extrude margin",
            "type": "number",
            "min": 0.001,
            "max": 0.1,
            "step": 0.005,
            "default": 0.01,
            "unit": "normalized",
            "section": "adjustments",
            "depends_on": {"key": "extrude", "equals": True},
            "description": "Extrusion distance in normalized units when Extrude hulls is enabled.",
        },
        {
            "key": "component_scope",
            "label": "Scene component scope",
            "type": "enum",
            "options": ["per_node", "whole_asset"],
            "default": "per_node",
            "unit": None,
            "section": "adjustments",
            "description": "Decompose each transformed scene node individually or combine the entire scene first.",
        },
        {
            "key": "seed",
            "label": "Random seed",
            "type": "integer",
            "min": 0,
            "max": 2147483647,
            "step": 1,
            "default": 42,
            "unit": None,
            "section": "adjustments",
            "description": "Deterministic MCTS sampling seed saved into operation metadata.",
        },
    ],
    "convex_hull": [
        {
            "key": "component_scope",
            "label": "Scene component scope",
            "type": "enum",
            "options": ["per_node", "whole_asset"],
            "default": "whole_asset",
            "unit": None,
            "section": "adjustments",
            "warning": "Whole-asset scope wraps disconnected nodes in one broad hull.",
            "description": "Fit one global convex hull across the scene or one hull per transformed node.",
        },
        {
            "key": "margin",
            "label": "Hull padding margin",
            "type": "number",
            "min": 0.0,
            "max": 0.05,
            "step": 0.002,
            "default": 0.0,
            "unit": "source units",
            "section": "adjustments",
            "description": "Uniform outward radial offset around the hull centroid in source units.",
        },
    ],
    "primitive_proxy": [
        {
            "key": "primitive_type",
            "label": "Primitive shape",
            "type": "enum",
            "options": ["box", "sphere", "capsule"],
            "default": "box",
            "unit": None,
            "section": "shape",
            "description": "Analytical primitive fitted around each component or whole asset.",
        },
        {
            "key": "fit_orientation",
            "label": "Fit orientation",
            "type": "enum",
            "options": ["oriented", "axis_aligned"],
            "default": "oriented",
            "unit": None,
            "section": "shape",
            "depends_on": {"key": "primitive_type", "in": ["box", "capsule"]},
            "description": "Minimum-volume oriented fit (OBB) or world axis-aligned fit for Box/Capsule.",
        },
        {
            "key": "component_scope",
            "label": "Scene component scope",
            "type": "enum",
            "options": ["per_node", "whole_asset"],
            "default": "per_node",
            "unit": None,
            "section": "adjustments",
            "description": "Fit one primitive per transformed scene node or a single proxy around the whole asset.",
        },
        {
            "key": "margin",
            "label": "Padding margin",
            "type": "number",
            "min": 0.0,
            "max": 0.1,
            "step": 0.005,
            "default": 0.0,
            "unit": "source units",
            "section": "adjustments",
            "description": "Uniform expansion added to primitive half-extents/radius in source units.",
        },
    ],
}


class CollisionPreflightError(ValueError):
    """Raised when collision input or parameters fail deterministic preflight/QA checks."""

    def __init__(self, message: str, error_code: str = "COLLISION_PREFLIGHT_FAILED"):
        super().__init__(message)
        self.error_code = error_code


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def get_collision_profiles_metadata() -> Dict[str, Any]:
    """Return authoritative backend-owned methods, schemas, presets, and format contracts."""
    return {
        "default_method": "convex_decomposition",
        "methods": list(COLLISION_METHODS.values()),
        "quality_presets": {
            "convex_decomposition": [
                {
                    "id": p["id"],
                    "label": p["label"],
                    "description": p["description"],
                    "parameters": dict(p["params"]),
                }
                for p in COACD_QUALITY_PRESETS.values()
            ]
        },
        "parameter_schemas": METHOD_PARAMETER_SCHEMAS,
        "supported_formats": sorted(ext.lstrip(".") for ext in SUPPORTED_COLLISION_EXTS),
        "unsupported_formats": sorted(ext.lstrip(".") for ext in UNSUPPORTED_COLLISION_EXTS),
        "limits": {
            "max_source_bytes": MAX_SOURCE_BYTES,
            "min_source_triangles": MIN_SOURCE_TRIANGLES,
            "max_total_hulls": MAX_TOTAL_HULLS,
            "max_total_output_triangles": MAX_TOTAL_OUTPUT_TRIANGLES,
            "coacd_timeout_seconds": COACD_TIMEOUT_SECONDS,
        },
    }


def _coerce_parameter_value(spec: Dict[str, Any], raw_val: Any) -> Any:
    key = spec["key"]
    ptype = spec["type"]
    if raw_val is None:
        raise CollisionPreflightError(f"Parameter '{key}' cannot be null.", "INVALID_COLLISION_PARAMETERS")

    if ptype == "boolean":
        if not isinstance(raw_val, bool):
            raise CollisionPreflightError(f"Parameter '{key}' must be a boolean.", "INVALID_COLLISION_PARAMETERS")
        return raw_val

    if ptype == "integer":
        if isinstance(raw_val, bool) or not isinstance(raw_val, (int, float)) or not math.isfinite(float(raw_val)):
            raise CollisionPreflightError(f"Parameter '{key}' must be a finite integer.", "INVALID_COLLISION_PARAMETERS")
        if isinstance(raw_val, float) and not raw_val.is_integer():
            raise CollisionPreflightError(f"Parameter '{key}' must be an exact integer.", "INVALID_COLLISION_PARAMETERS")
        val = int(raw_val)
        if val < spec["min"] or val > spec["max"]:
            raise CollisionPreflightError(
                f"Parameter '{key}' ({val}) must be between {spec['min']} and {spec['max']}.",
                "INVALID_COLLISION_PARAMETERS",
            )
        return val

    if ptype == "number":
        if isinstance(raw_val, bool) or not isinstance(raw_val, (int, float)) or not math.isfinite(float(raw_val)):
            raise CollisionPreflightError(f"Parameter '{key}' must be a finite number.", "INVALID_COLLISION_PARAMETERS")
        val = float(raw_val)
        if val < spec["min"] or val > spec["max"]:
            raise CollisionPreflightError(
                f"Parameter '{key}' ({val}) must be between {spec['min']} and {spec['max']}.",
                "INVALID_COLLISION_PARAMETERS",
            )
        return round(val, 6)

    if ptype == "enum":
        val = str(raw_val).strip()
        if val not in spec["options"]:
            raise CollisionPreflightError(
                f"Parameter '{key}' must be one of {spec['options']}.",
                "INVALID_COLLISION_PARAMETERS",
            )
        return val

    raise CollisionPreflightError(f"Unsupported parameter type for '{key}'.", "INVALID_COLLISION_PARAMETERS")


def resolve_collision_config(
    method: str = "convex_decomposition",
    quality: Optional[str] = None,
    parameters: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Validate and normalize method + quality + full parameter map from backend schemas."""
    clean_method = str(method or "convex_decomposition").strip().lower()
    if clean_method not in COLLISION_METHODS:
        raise CollisionPreflightError(
            f"Unsupported collision method '{method}'. Allowed: {sorted(COLLISION_METHODS)}.",
            "INVALID_COLLISION_METHOD",
        )

    method_meta = COLLISION_METHODS[clean_method]
    schemas = METHOD_PARAMETER_SCHEMAS[clean_method]
    schema_by_key = {item["key"]: item for item in schemas}

    raw_params = dict(parameters or {})
    unknown_keys = sorted(set(raw_params.keys()) - set(schema_by_key.keys()))
    if unknown_keys:
        raise CollisionPreflightError(
            f"Unsupported parameter(s) for '{clean_method}': {', '.join(unknown_keys)}.",
            "INVALID_COLLISION_PARAMETERS",
        )

    if method_meta["supports_quality_profiles"]:
        req_quality = str(quality or method_meta["default_quality"] or "balanced").strip().lower()
        if req_quality == "custom":
            base_params = dict(COACD_QUALITY_PRESETS["balanced"]["params"])
        elif req_quality in COACD_QUALITY_PRESETS:
            base_params = dict(COACD_QUALITY_PRESETS[req_quality]["params"])
        else:
            raise CollisionPreflightError(
                f"Invalid quality preset '{quality}'. Expected fast, balanced, precise, or custom.",
                "INVALID_COLLISION_QUALITY",
            )
    else:
        if quality is not None and str(quality).strip().lower() not in {"", "default", "fixed"}:
            raise CollisionPreflightError(
                f"Method '{clean_method}' uses deterministic fitting and does not accept quality preset '{quality}'.",
                "INVALID_COLLISION_QUALITY",
            )
        req_quality = None
        base_params = {item["key"]: item["default"] for item in schemas}

    resolved_params: Dict[str, Any] = {}
    for spec in schemas:
        key = spec["key"]
        raw_val = raw_params[key] if key in raw_params else base_params[key]
        resolved_params[key] = _coerce_parameter_value(spec, raw_val)

    # Cross-field constraints (fail explicitly if caller overrides disabled sub-fields inconsistently)
    if clean_method == "convex_decomposition":
        if resolved_params["merge"] and resolved_params["max_convex_hull"] == 0:
            raise CollisionPreflightError(
                "max_convex_hull must be -1 (unlimited) or >= 2 when merge is enabled.",
                "INVALID_COLLISION_PARAMETERS",
            )
        if resolved_params["merge"] and resolved_params["max_convex_hull"] == 1:
            raise CollisionPreflightError(
                "max_convex_hull cannot be 1 when merge is enabled; use Single Convex Hull method instead.",
                "INVALID_COLLISION_PARAMETERS",
            )
        # Check if resolved parameters match named preset or custom
        if req_quality in COACD_QUALITY_PRESETS:
            preset_vals = COACD_QUALITY_PRESETS[req_quality]["params"]
            if any(resolved_params[k] != preset_vals[k] for k in preset_vals):
                req_quality = "custom"
        else:
            matched_preset = next(
                (pid for pid, p in COACD_QUALITY_PRESETS.items() if all(resolved_params[k] == p["params"][k] for k in p["params"])),
                None,
            )
            req_quality = matched_preset or "custom"

    return {
        "method": clean_method,
        "quality": req_quality,
        "parameters": resolved_params,
    }


def _inspect_gltf_json(source_path: Path) -> Dict[str, Any]:
    ext = source_path.suffix.lower()
    if ext == ".glb":
        with source_path.open("rb") as fh:
            header = fh.read(12)
            if len(header) < 12:
                raise CollisionPreflightError("Corrupt GLB file (truncated header).", "CORRUPT_MESH")
            magic, version, _length = struct.unpack("<4sII", header)
            if magic != b"glTF" or version != 2:
                raise CollisionPreflightError("Unsupported or invalid GLB binary header.", "CORRUPT_MESH")
            chunk_hdr = fh.read(8)
            if len(chunk_hdr) < 8:
                raise CollisionPreflightError("Corrupt GLB JSON chunk header.", "CORRUPT_MESH")
            chunk_len, chunk_type = struct.unpack("<II", chunk_hdr)
            if chunk_type != 0x4E4F534A or chunk_len > 32 * 1024 * 1024:
                raise CollisionPreflightError("Corrupt GLB JSON chunk.", "CORRUPT_MESH")
            json_bytes = fh.read(chunk_len)
            if len(json_bytes) != chunk_len:
                raise CollisionPreflightError("Corrupt GLB JSON payload.", "CORRUPT_MESH")
            return json.loads(json_bytes.decode("utf-8"))
    with source_path.open("rb") as fh:
        return json.loads(fh.read().decode("utf-8"))


def _extract_scene_components(source_path: Path) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Load scene-aware geometry keeping node world transforms intact."""
    ext = source_path.suffix.lower()
    if ext in {".glb", ".gltf"}:
        try:
            gltf = _inspect_gltf_json(source_path)
        except CollisionPreflightError:
            raise
        except Exception as exc:
            raise CollisionPreflightError(f"Failed to parse glTF structure: {exc}", "CORRUPT_MESH") from exc

        if gltf.get("skins"):
            raise CollisionPreflightError(
                "Skinned character meshes with bone weights are unsupported for static collision generation.",
                "UNSUPPORTED_SKINNED_MESH",
            )
        if gltf.get("animations"):
            raise CollisionPreflightError(
                "Animated meshes with timeline clips are unsupported for static collision generation.",
                "UNSUPPORTED_ANIMATED_MESH",
            )
        for mesh_def in gltf.get("meshes") or []:
            for prim in mesh_def.get("primitives") or []:
                if prim.get("targets"):
                    raise CollisionPreflightError(
                        "Meshes with morph targets / blend shapes are unsupported for static collision.",
                        "UNSUPPORTED_MORPH_TARGETS",
                    )

    try:
        loaded = trimesh.load(str(source_path), force="scene", process=False)
    except Exception as exc:
        raise CollisionPreflightError(f"Failed to load 3D geometry: {exc}", "CORRUPT_MESH") from exc

    if isinstance(loaded, trimesh.Trimesh):
        scene = trimesh.Scene()
        scene.add_geometry(loaded, node_name="mesh_0", geom_name="mesh_0")
    elif isinstance(loaded, trimesh.Scene):
        scene = loaded
    else:
        raise CollisionPreflightError("Loaded asset does not contain a valid triangle scene.", "CORRUPT_MESH")

    components: List[Dict[str, Any]] = []
    total_tris = 0
    total_verts = 0
    open_edge_total = 0
    non_manifold_edge_total = 0
    watertight_all = True

    nodes = list(scene.graph.nodes_geometry)
    if not nodes and scene.geometry:
        for idx, (gname, geom) in enumerate(scene.geometry.items()):
            if isinstance(geom, trimesh.Trimesh):
                nodes.append((str(gname or f"node_{idx}"), gname))
    else:
        nodes = [(n, None) for n in nodes]

    for idx, entry in enumerate(nodes):
        node_name, explicit_geom = entry
        if explicit_geom is None:
            transform, geom_name = scene.graph[node_name]
        else:
            transform, geom_name = np.eye(4), explicit_geom
        geom = scene.geometry.get(geom_name)
        if not isinstance(geom, trimesh.Trimesh):
            continue
        verts = np.asarray(geom.vertices, dtype=np.float64)
        faces = np.asarray(geom.faces, dtype=np.int64)
        if verts.ndim != 2 or verts.shape[1] != 3 or faces.ndim != 2 or faces.shape[1] != 3 or len(faces) == 0:
            continue
        if not np.all(np.isfinite(verts)):
            raise CollisionPreflightError("Source mesh contains non-finite (NaN/Inf) vertex coordinates.", "INVALID_GEOMETRY")
        if faces.min() < 0 or faces.max() >= len(verts):
            raise CollisionPreflightError("Source mesh contains out-of-range face indices.", "INVALID_GEOMETRY")

        work = trimesh.Trimesh(vertices=verts.copy(), faces=faces.copy(), process=False)
        if transform is not None:
            work.apply_transform(np.asarray(transform, dtype=np.float64))

        # Count open boundary & non-manifold edges on working copy
        edges = work.edges_sorted
        if len(edges) > 0:
            _, edge_counts = np.unique(edges, axis=0, return_counts=True)
            open_edges = int(np.sum(edge_counts == 1))
            non_manifold = int(np.sum(edge_counts > 2))
        else:
            open_edges = 0
            non_manifold = 0
        is_wt = bool(work.is_watertight)
        if not is_wt:
            watertight_all = False
        open_edge_total += open_edges
        non_manifold_edge_total += non_manifold
        total_tris += len(work.faces)
        total_verts += len(work.vertices)

        components.append({
            "index": len(components),
            "node_name": str(node_name),
            "geom_name": str(geom_name),
            "transform": np.asarray(transform if transform is not None else np.eye(4), dtype=np.float64).tolist(),
            "mesh": work,
            "triangle_count": int(len(work.faces)),
            "vertex_count": int(len(work.vertices)),
            "watertight": is_wt,
            "open_boundary_edges": open_edges,
            "non_manifold_edges": non_manifold,
        })

    if not components or total_tris < MIN_SOURCE_TRIANGLES:
        raise CollisionPreflightError(
            f"Mesh has too few triangles ({total_tris}; minimum {MIN_SOURCE_TRIANGLES}) for collision generation.",
            "EMPTY_OR_DEGENERATE_MESH",
        )

    all_bounds_min = np.min([c["mesh"].bounds[0] for c in components], axis=0)
    all_bounds_max = np.max([c["mesh"].bounds[1] for c in components], axis=0)
    extent = all_bounds_max - all_bounds_min
    diag = float(np.linalg.norm(extent))
    if not math.isfinite(diag) or diag < 1e-7:
        raise CollisionPreflightError("Source mesh bounding volume is degenerate / zero-size.", "DEGENERATE_BOUNDS")

    summary = {
        "format": ext.lstrip("."),
        "byte_size": int(source_path.stat().st_size),
        "component_count": len(components),
        "triangle_count": int(total_tris),
        "vertex_count": int(total_verts),
        "watertight": bool(watertight_all),
        "open_boundary_edges": int(open_edge_total),
        "non_manifold_edges": int(non_manifold_edge_total),
        "bounds": {
            "min": [round(float(x), 6) for x in all_bounds_min],
            "max": [round(float(x), 6) for x in all_bounds_max],
            "extent": [round(float(x), 6) for x in extent],
            "diagonal": round(diag, 6),
        },
        "components": [
            {
                "index": c["index"],
                "node_name": c["node_name"],
                "triangle_count": c["triangle_count"],
                "vertex_count": c["vertex_count"],
                "watertight": c["watertight"],
                "open_boundary_edges": c["open_boundary_edges"],
                "non_manifold_edges": c["non_manifold_edges"],
            }
            for c in components
        ],
    }
    return components, summary


def inspect_source_mesh(source_path: Path) -> Dict[str, Any]:
    """Validate and summarize a persisted source mesh without modifying it."""
    if not source_path.exists() or source_path.is_symlink() or not source_path.is_file():
        raise CollisionPreflightError("Persisted source mesh is missing or invalid.", "SOURCE_MISSING")
    ext = source_path.suffix.lower()
    if ext not in SUPPORTED_COLLISION_EXTS:
        raise CollisionPreflightError(
            f"Format '{ext.lstrip('.')}' is unsupported for collision generation. Supported: GLB, glTF, OBJ, PLY, STL.",
            "UNSUPPORTED_FORMAT",
        )
    byte_size = source_path.stat().st_size
    if byte_size <= 0 or byte_size > MAX_SOURCE_BYTES:
        raise CollisionPreflightError(
            f"Mesh size ({byte_size} bytes) exceeds allowed collision input limit.",
            "SIZE_LIMIT_EXCEEDED",
        )

    sha256 = compute_file_sha256(source_path)
    _, summary = _extract_scene_components(source_path)
    summary["filename"] = source_path.name
    summary["sha256"] = sha256
    warnings: List[str] = []
    if summary["open_boundary_edges"] > 0 or summary["non_manifold_edges"] > 0:
        warnings.append(
            f"Source contains open boundaries ({summary['open_boundary_edges']}) or non-manifold edges "
            f"({summary['non_manifold_edges']}); CoACD preprocess mode 'off' is blocked."
        )
    if summary["component_count"] > 1:
        warnings.append(
            f"Scene contains {summary['component_count']} geometry nodes; per-node scope avoids oversized global hulls."
        )
    summary["warnings"] = warnings
    return summary


def _run_coacd_worker_cli(in_npz: Path, out_npz: Path, cfg_json: Path) -> None:
    """Subprocess entrypoint: isolates blocking C++ CoACD call for safe kill on cancel/timeout."""
    import coacd

    coacd.set_log_level("error")
    data = np.load(in_npz)
    verts = np.ascontiguousarray(data["vertices"], dtype=np.float64)
    faces = np.ascontiguousarray(data["faces"], dtype=np.int32)
    with cfg_json.open("r", encoding="utf-8") as fh:
        cfg = json.load(fh)

    parts = coacd.run_coacd(
        coacd.Mesh(verts, faces),
        threshold=float(cfg["threshold"]),
        max_convex_hull=int(cfg["max_convex_hull"]),
        preprocess_mode=str(cfg["preprocess_mode"]),
        preprocess_resolution=int(cfg["preprocess_resolution"]),
        resolution=int(cfg["resolution"]),
        mcts_nodes=int(cfg["mcts_nodes"]),
        mcts_iterations=int(cfg["mcts_iterations"]),
        mcts_max_depth=int(cfg["mcts_max_depth"]),
        pca=bool(cfg["pca"]),
        merge=bool(cfg["merge"]),
        decimate=bool(cfg["decimate"]),
        max_ch_vertex=int(cfg["max_ch_vertex"]),
        extrude=bool(cfg["extrude"]),
        extrude_margin=float(cfg["extrude_margin"]),
        apx_mode="ch",
        seed=int(cfg["seed"]),
        real_metric=False,
    )
    save_dict: Dict[str, Any] = {"part_count": np.array([len(parts)], dtype=np.int64)}
    for idx, (vs, fs) in enumerate(parts):
        save_dict[f"v_{idx}"] = np.asarray(vs, dtype=np.float64)
        save_dict[f"f_{idx}"] = np.asarray(fs, dtype=np.int32)
    np.savez(out_npz, **save_dict)


def _execute_coacd_isolated(
    vertices: np.ndarray,
    faces: np.ndarray,
    params: Dict[str, Any],
    cancel_checker: Optional[Callable[[], bool]] = None,
    timeout_seconds: int = COACD_TIMEOUT_SECONDS,
) -> List[Tuple[np.ndarray, np.ndarray]]:
    """Execute CoACD inside a disposable child process that can be cleanly terminated."""
    with tempfile.TemporaryDirectory(prefix="coacd_sub_") as tmp_dir:
        tmp = Path(tmp_dir)
        in_npz = tmp / "in.npz"
        out_npz = tmp / "out.npz"
        cfg_json = tmp / "cfg.json"
        np.savez(
            in_npz,
            vertices=np.ascontiguousarray(vertices, dtype=np.float64),
            faces=np.ascontiguousarray(faces, dtype=np.int32),
        )
        with cfg_json.open("w", encoding="utf-8") as fh:
            json.dump(params, fh)

        env = os.environ.copy()
        backend_dir = str(Path(__file__).resolve().parents[1])
        existing_pp = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{backend_dir}{os.pathsep}{existing_pp}" if existing_pp else backend_dir

        def _set_pdeathsig() -> None:
            try:
                import ctypes
                import signal as _sig

                libc = ctypes.CDLL("libc.so.6")
                libc.prctl(1, _sig.SIGTERM)
            except Exception:
                pass

        proc = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--coacd-worker", str(in_npz), str(out_npz), str(cfg_json)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            preexec_fn=_set_pdeathsig if os.name == "posix" else None,
        )
        start_t = time.monotonic()
        try:
            while proc.poll() is None:
                if cancel_checker is not None and cancel_checker():
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=2)
                    raise InterruptedError("Collision generation cancelled by user.")
                if (time.monotonic() - start_t) > timeout_seconds:
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=2)
                    raise TimeoutError(f"CoACD exceeded {timeout_seconds}s time limit.")
                time.sleep(0.25)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=1)

        stdout_bytes, stderr_bytes = proc.communicate()
        if proc.returncode != 0:
            err_tail = (stderr_bytes or stdout_bytes or b"").decode("utf-8", errors="replace").strip()[-400:]
            raise CollisionPreflightError(
                f"CoACD decomposition failed (exit {proc.returncode}): {err_tail or 'native worker error'}",
                "COACD_NATIVE_ERROR",
            )
        if not out_npz.is_file():
            raise CollisionPreflightError("CoACD worker finished without writing parts.", "COACD_NATIVE_ERROR")

        res = np.load(out_npz)
        count = int(res["part_count"][0])
        return [(res[f"v_{i}"], res[f"f_{i}"]) for i in range(count)]


def _fit_enclosing_sphere(points: np.ndarray, margin: float) -> trimesh.Trimesh:
    p_min = points.min(axis=0)
    p_max = points.max(axis=0)
    center = (p_min + p_max) * 0.5
    # Deterministic tightening step toward minimal enclosing sphere center
    for step in range(250):
        dists = np.linalg.norm(points - center, axis=1)
        idx = int(np.argmax(dists))
        alpha = 0.25 / (1.0 + 0.05 * step)
        center = center + alpha * (points[idx] - center)
    radius = max(float(np.linalg.norm(points - center, axis=1).max()) + margin, 1e-4)
    sphere = trimesh.creation.icosphere(subdivisions=3, radius=radius)
    sphere.apply_translation(center)
    return sphere


def _fit_enclosing_capsule(
    mesh: trimesh.Trimesh, fit_orientation: str, margin: float
) -> trimesh.Trimesh:
    pts = np.asarray(mesh.vertices, dtype=np.float64)
    use_obb = fit_orientation == "oriented" and len(pts) >= 4
    if use_obb:
        try:
            to_origin, extents = trimesh.bounds.oriented_bounds(mesh)
            to_world = np.linalg.inv(to_origin)
        except Exception:
            use_obb = False
    if not use_obb:
        p_min, p_max = pts.min(axis=0), pts.max(axis=0)
        extents = p_max - p_min
        longest_axis = int(np.argmax(extents))
        center = (p_min + p_max) * 0.5
        # Rotate world longest axis onto local Z
        rot = np.eye(4)
        if longest_axis == 0:
            rot[:3, :3] = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]
        elif longest_axis == 1:
            rot[:3, :3] = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]
        to_world = np.eye(4)
        to_world[:3, 3] = center
        to_world = to_world @ rot
        to_origin = np.linalg.inv(to_world)

    pts_local = trimesh.transform_points(pts, to_origin)
    xy_r = np.linalg.norm(pts_local[:, :2], axis=1)
    r = max(float(xy_r.max()) + margin, 1e-4)
    # Solve minimal half-segment along Z so hemispherical endcaps strictly enclose every corner point
    inside_z_reach = np.sqrt(np.maximum(0.0, (r * r) - (xy_r * xy_r)))
    req_half_h = float(np.max(np.abs(pts_local[:, 2]) - inside_z_reach))
    half_h = max(0.0, req_half_h)
    cap = trimesh.creation.capsule(height=max(1e-4, 2.0 * half_h), radius=r, count=[16, 16])
    cap.apply_transform(to_world)
    return cap


def _fit_box_proxy(mesh: trimesh.Trimesh, fit_orientation: str, margin: float) -> trimesh.Trimesh:
    pts = np.asarray(mesh.vertices, dtype=np.float64)
    if fit_orientation == "oriented" and len(pts) >= 4:
        try:
            to_origin, extents = trimesh.bounds.oriented_bounds(mesh)
            safe_ext = np.maximum(np.asarray(extents, dtype=np.float64) + 2.0 * margin, 1e-4)
            return trimesh.creation.box(extents=safe_ext, transform=np.linalg.inv(to_origin))
        except Exception:
            pass
    p_min, p_max = pts.min(axis=0), pts.max(axis=0)
    safe_ext = np.maximum((p_max - p_min) + 2.0 * margin, 1e-4)
    xf = np.eye(4)
    xf[:3, 3] = (p_min + p_max) * 0.5
    return trimesh.creation.box(extents=safe_ext, transform=xf)


def _pad_convex_hull(hull_mesh: trimesh.Trimesh, margin: float) -> trimesh.Trimesh:
    if margin <= 0.0:
        return hull_mesh
    verts = np.asarray(hull_mesh.vertices, dtype=np.float64)
    centroid = verts.mean(axis=0)
    offsets = verts - centroid
    norms = np.linalg.norm(offsets, axis=1, keepdims=True)
    safe_norms = np.where(norms > 1e-8, norms, 1.0)
    padded_pts = verts + (offsets / safe_norms) * float(margin)
    return trimesh.convex.convex_hull(padded_pts)


def _sanitize_node_name(raw: str, prefix: str, idx: int) -> str:
    clean = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(raw or "")).strip("_")[:28]
    if clean:
        return f"{prefix}_{clean}_{idx:03d}"[:64]
    return f"{prefix}_{idx:03d}"[:64]


def generate_collision_artifact(
    source_path: Path,
    staging_dir: Path,
    method: str = "convex_decomposition",
    quality: Optional[str] = None,
    parameters: Optional[Dict[str, Any]] = None,
    progress_callback: Optional[Callable[[float, str, str], None]] = None,
    cancel_checker: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """Generate, QA-validate, and write compound collision GLB + collision.json + qa.json into staging."""
    t0 = time.perf_counter()

    def _report(progress: float, stage: str, msg: str) -> None:
        if progress_callback:
            progress_callback(progress, stage, msg)

    _report(0.05, "preflight", "Validating source mesh and parameters")
    resolved_cfg = resolve_collision_config(method=method, quality=quality, parameters=parameters)
    source_sha_before = compute_file_sha256(source_path)
    components, src_summary = _extract_scene_components(source_path)

    eff_method = resolved_cfg["method"]
    eff_quality = resolved_cfg["quality"]
    eff_params = resolved_cfg["parameters"]
    scope = eff_params.get("component_scope", "per_node")

    if (
        eff_method == "convex_decomposition"
        and eff_params.get("preprocess_mode") == "off"
        and (src_summary["open_boundary_edges"] > 0 or src_summary["non_manifold_edges"] > 0)
    ):
        raise CollisionPreflightError(
            "Preprocess mode 'off' cannot be used on open or non-manifold geometry.",
            "UNSAFE_PREPROCESS_OFF",
        )

    if cancel_checker and cancel_checker():
        raise InterruptedError("Collision generation cancelled.")

    # Prepare evaluation targets according to component scope
    if scope == "whole_asset" and len(components) > 1:
        merged_mesh = trimesh.util.concatenate([c["mesh"] for c in components])
        targets = [{"node_name": "whole_asset", "mesh": merged_mesh}]
    else:
        targets = [{"node_name": c["node_name"], "mesh": c["mesh"]} for c in components]

    _report(0.20, "generating", f"Running {COLLISION_METHODS[eff_method]['label']}")
    generated_parts: List[Dict[str, Any]] = []

    for comp_idx, target in enumerate(targets):
        if cancel_checker and cancel_checker():
            raise InterruptedError("Collision generation cancelled.")
        tmesh: trimesh.Trimesh = target["mesh"]
        comp_name = target["node_name"]

        if eff_method == "convex_decomposition":
            work_mesh = tmesh
            if len(tmesh.faces) > COACD_DENSE_DECIMATE_THRESHOLD:
                # Simplify only an ephemeral working copy so 100k+ meshes decompose fast while QA still measures full source
                try:
                    simplified = tmesh.simplify_quadric_decimation(face_count=COACD_WORKING_TARGET_FACES)
                    if (
                        simplified is not None
                        and len(simplified.faces) >= MIN_SOURCE_TRIANGLES
                        and np.all(np.isfinite(simplified.vertices))
                    ):
                        work_mesh = simplified
                        logger.info(
                            "Simplified dense working copy %s for CoACD: %d -> %d faces",
                            comp_name,
                            len(tmesh.faces),
                            len(work_mesh.faces),
                        )
                except Exception as dec_exc:
                    logger.warning("Dense working simplification skipped for %s: %s", comp_name, dec_exc)
            coacd_parts = _execute_coacd_isolated(
                vertices=np.asarray(work_mesh.vertices, dtype=np.float64),
                faces=np.asarray(work_mesh.faces, dtype=np.int32),
                params=eff_params,
                cancel_checker=cancel_checker,
                timeout_seconds=COACD_TIMEOUT_SECONDS,
            )
            for vs, fs in coacd_parts:
                part_mesh = trimesh.Trimesh(vertices=np.asarray(vs, dtype=np.float64), faces=np.asarray(fs, dtype=np.int32), process=False)
                generated_parts.append({
                    "part_index": len(generated_parts),
                    "node_name": _sanitize_node_name(comp_name, "hull", len(generated_parts)),
                    "source_component": comp_name,
                    "shape_type": "convex_hull",
                    "mesh": part_mesh,
                })
        elif eff_method == "convex_hull":
            hull = trimesh.convex.convex_hull(np.asarray(tmesh.vertices, dtype=np.float64))
            hull = _pad_convex_hull(hull, float(eff_params.get("margin", 0.0)))
            generated_parts.append({
                "part_index": len(generated_parts),
                "node_name": _sanitize_node_name(comp_name, "hull", len(generated_parts)),
                "source_component": comp_name,
                "shape_type": "convex_hull",
                "mesh": hull,
            })
        elif eff_method == "primitive_proxy":
            ptype = eff_params["primitive_type"]
            margin = float(eff_params.get("margin", 0.0))
            orient = eff_params.get("fit_orientation", "oriented")
            if ptype == "box":
                pmesh = _fit_box_proxy(tmesh, orient, margin)
            elif ptype == "sphere":
                pmesh = _fit_enclosing_sphere(np.asarray(tmesh.vertices, dtype=np.float64), margin)
            elif ptype == "capsule":
                pmesh = _fit_enclosing_capsule(tmesh, orient, margin)
            else:
                raise CollisionPreflightError(f"Unsupported primitive type '{ptype}'.", "INVALID_COLLISION_PARAMETERS")
            generated_parts.append({
                "part_index": len(generated_parts),
                "node_name": _sanitize_node_name(comp_name, f"proxy_{ptype}", len(generated_parts)),
                "source_component": comp_name,
                "shape_type": ptype,
                "mesh": pmesh,
            })

    if not generated_parts:
        raise CollisionPreflightError("Collision generator produced zero parts.", "EMPTY_COLLISION_OUTPUT")
    if len(generated_parts) > MAX_TOTAL_HULLS:
        raise CollisionPreflightError(
            f"Generated {len(generated_parts)} hulls, exceeding limit of {MAX_TOTAL_HULLS}.",
            "HULL_LIMIT_EXCEEDED",
        )

    _report(0.75, "qa", "Running structural and approximation QA")
    total_tris = 0
    total_verts = 0
    total_vol = 0.0
    part_reports: List[Dict[str, Any]] = []
    scene = trimesh.Scene()

    for p in generated_parts:
        pm: trimesh.Trimesh = p["mesh"]
        pm.fix_normals()
        verts = np.asarray(pm.vertices, dtype=np.float64)
        faces = np.asarray(pm.faces, dtype=np.int32)
        if len(faces) == 0 or len(verts) < 4 or not np.all(np.isfinite(verts)):
            raise CollisionPreflightError(f"Part {p['node_name']} has invalid geometry.", "INVALID_COLLISION_PART")
        vol = float(abs(pm.volume)) if pm.is_watertight else 0.0
        if not pm.is_watertight or vol <= 1e-12:
            raise CollisionPreflightError(
                f"Part {p['node_name']} failed watertight/positive-volume structural check.",
                "NON_WATERTIGHT_COLLISION_PART",
            )
        if not pm.is_convex:
            raise CollisionPreflightError(
                f"Part {p['node_name']} failed convexity check.",
                "NON_CONVEX_COLLISION_PART",
            )
        total_tris += len(faces)
        total_verts += len(verts)
        total_vol += vol
        bmin, bmax = pm.bounds[0], pm.bounds[1]
        part_reports.append({
            "index": p["part_index"],
            "node_name": p["node_name"],
            "source_component": p["source_component"],
            "shape_type": p["shape_type"],
            "vertex_count": int(len(verts)),
            "triangle_count": int(len(faces)),
            "volume": round(vol, 8),
            "watertight": True,
            "convex": True,
            "bounds": {
                "min": [round(float(x), 6) for x in bmin],
                "max": [round(float(x), 6) for x in bmax],
            },
        })
        scene.add_geometry(pm, node_name=p["node_name"], geom_name=f"{p['node_name']}_geom")

    if total_tris > MAX_TOTAL_OUTPUT_TRIANGLES:
        raise CollisionPreflightError(
            f"Total collision triangles ({total_tris}) exceeded safety cap ({MAX_TOTAL_OUTPUT_TRIANGLES}).",
            "COMPLEXITY_LIMIT_EXCEEDED",
        )

    staging_dir.mkdir(parents=True, exist_ok=True)
    staged_glb = staging_dir / "collision.glb"
    staged_meta = staging_dir / "collision.json"
    staged_qa = staging_dir / "qa.json"

    glb_bytes = scene.export(file_type="glb")
    staged_glb.write_bytes(glb_bytes)

    # Re-open serialized GLB and confirm round-trip structural integrity
    reopened = trimesh.load(str(staged_glb), force="scene", process=False)
    if not isinstance(reopened, trimesh.Scene) or len(reopened.geometry) != len(generated_parts):
        raise CollisionPreflightError(
            "Serialized collision.glb round-trip check failed node/geometry count match.",
            "SERIALIZATION_QA_FAILED",
        )

    # Approximation QA: source surface -> union collision surface distance
    all_src_mesh = trimesh.util.concatenate([c["mesh"] for c in components])
    all_col_mesh = trimesh.util.concatenate([p["mesh"] for p in generated_parts])
    diag = max(float(src_summary["bounds"]["diagonal"]), 1e-7)
    src_pts, _ = trimesh.sample.sample_surface(all_src_mesh, 2000)
    col_pts, _ = trimesh.sample.sample_surface(all_col_mesh, 2000)
    dists, _ = cKDTree(col_pts).query(src_pts)
    max_dist_pct = float(np.max(dists) / diag * 100.0)
    p95_dist_pct = float(np.percentile(dists, 95) / diag * 100.0)
    mean_dist_pct = float(np.mean(dists) / diag * 100.0)

    src_volume = float(abs(all_src_mesh.volume)) if src_summary["watertight"] else None
    overfill_ratio = round(total_vol / max(src_volume, 1e-12), 4) if (src_volume and src_volume > 1e-12) else None

    warnings: List[str] = list(src_summary.get("warnings") or [])
    if src_volume is None:
        warnings.append("Source surface is not watertight; volume overfill ratio is marked N/A.")
    if eff_method == "convex_hull":
        warnings.append("Single Convex Hull fills holes and concavities; tight concave slots will be blocked.")
    if eff_method == "primitive_proxy":
        warnings.append(
            f"Primitive Proxy ({eff_params['primitive_type']}) simplifies detailed silhouettes."
        )
    if scope == "whole_asset" and src_summary["component_count"] > 1:
        warnings.append("Whole-asset scope merges disconnected nodes into broad shared bounds.")
    if overfill_ratio is not None and overfill_ratio > 2.2:
        warnings.append(f"High volume overfill ({overfill_ratio:.2f}x source volume).")
    if p95_dist_pct > 8.0:
        warnings.append(f"Coarse surface fit (95th-percentile surface gap {p95_dist_pct:.2f}% of bounds).")
    if eff_method == "convex_decomposition" and eff_params.get("merge") and eff_params.get("max_convex_hull", -1) > 0:
        if len(generated_parts) >= int(eff_params["max_convex_hull"]):
            warnings.append(f"Reached max_convex_hull cap ({eff_params['max_convex_hull']}); concavity limit may be exceeded.")

    qa_status = "warn" if warnings else "pass"

    source_sha_after = compute_file_sha256(source_path)
    if source_sha_after != source_sha_before:
        raise CollisionPreflightError(
            "Source mesh integrity violation: SHA-256 digest changed during processing.",
            "SOURCE_MUTATED",
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    peak_rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 1)
    glb_sha256 = compute_file_sha256(staged_glb)

    metrics = {
        "part_count": len(generated_parts),
        "total_vertices": int(total_verts),
        "total_triangles": int(total_tris),
        "total_volume": round(total_vol, 6),
        "source_volume": round(src_volume, 6) if src_volume is not None else None,
        "overfill_ratio": overfill_ratio,
        "coverage_distance": {
            "unit": "pct_bbox_diagonal",
            "max_pct": round(max_dist_pct, 3),
            "p95_pct": round(p95_dist_pct, 3),
            "mean_pct": round(mean_dist_pct, 3),
        },
        "byte_size": int(staged_glb.stat().st_size),
        "elapsed_ms": elapsed_ms,
        "peak_rss_mb": peak_rss_mb,
    }

    collision_manifest = {
        "schema_version": 1,
        "method": eff_method,
        "quality": eff_quality,
        "effective_parameters": eff_params,
        "backend": {
            "engine": COLLISION_METHODS[eff_method]["backend"],
            "coacd_version": COACD_VERSION if eff_method == "convex_decomposition" else None,
            "trimesh_version": str(trimesh.__version__),
            "seed": eff_params.get("seed"),
        },
        "source": {
            "filename": source_path.name,
            "sha256": source_sha_before,
            "immutable_verified": True,
            **{k: v for k, v in src_summary.items() if k != "warnings"},
        },
        "artifact": {
            "filename": "collision.glb",
            "format": "glb",
            "byte_size": int(staged_glb.stat().st_size),
            "sha256": glb_sha256,
        },
        "parts": part_reports,
        "qa_status": qa_status,
        "warnings": warnings,
    }

    qa_report = {
        "schema_version": 1,
        "qa_status": qa_status,
        "structural_checks": {
            "all_parts_watertight": True,
            "all_parts_convex": True,
            "all_parts_positive_volume": True,
            "glb_roundtrip_verified": True,
            "source_immutable_verified": True,
        },
        "metrics": metrics,
        "warnings": warnings,
        "parts": part_reports,
    }

    staged_meta.write_text(json.dumps(collision_manifest, indent=2), encoding="utf-8")
    staged_qa.write_text(json.dumps(qa_report, indent=2), encoding="utf-8")
    _report(0.95, "qa", "Collision QA validated")

    return {
        "staged_glb_path": str(staged_glb),
        "staged_meta_path": str(staged_meta),
        "staged_qa_path": str(staged_qa),
        "staging_dir": str(staging_dir),
        "glb_sha256": glb_sha256,
        "method": eff_method,
        "quality": eff_quality,
        "effective_parameters": eff_params,
        "source": collision_manifest["source"],
        "metrics": metrics,
        "parts": part_reports,
        "qa_status": qa_status,
        "warnings": warnings,
        "backend": collision_manifest["backend"],
    }


if __name__ == "__main__":
    if len(sys.argv) == 5 and sys.argv[1] == "--coacd-worker":
        _run_coacd_worker_cli(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]))

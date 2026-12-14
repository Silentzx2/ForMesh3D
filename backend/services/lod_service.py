"""Static-mesh LOD generation, preflight inspection, and QA validation service."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import resource
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import trimesh
from scipy.spatial import cKDTree

logger = logging.getLogger(__name__)

_SERVICES_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _SERVICES_DIR.parents[1]
_LOD_ENGINE_JS = _SERVICES_DIR / "lod_engine.mjs"

GLTF_EXTS = frozenset({".glb", ".gltf"})
PYMESHLAB_EXTS = frozenset({".obj", ".ply", ".stl"})
SUPPORTED_LOD_EXTS = GLTF_EXTS | PYMESHLAB_EXTS
UNSUPPORTED_LOD_EXTS = frozenset({".fbx", ".usdz", ".dae", ".vrm"})

DEFAULT_LOD_COUNT = 3
MIN_LOD_COUNT = 1
MAX_LOD_COUNT = 3
MIN_SOURCE_TRIANGLES = 12
MIN_LEVEL_RATIO = 0.02
MAX_LEVEL_RATIO = 0.95
MIN_MAX_ERROR = 0.001
MAX_MAX_ERROR = 0.25
BLOCKING_HAUSDORFF_PCT = 15.0
WARNING_HAUSDORFF_PCT = 5.0
SUBPROCESS_TIMEOUT_SECONDS = 120

LOD_PROFILES: Dict[str, Dict[str, Any]] = {
    "cinematic": {
        "id": "cinematic",
        "label": "Cinematic",
        "description": "Gentle reduction preserving fine silhouette and surface detail (70% / 45% / 25%).",
        "ratios": [0.70, 0.45, 0.25],
        "max_error": 0.015,
        "preserve_boundary": True,
        "protect_sharp_features": True,
        "preserve_uv_seams": True,
    },
    "high": {
        "id": "high",
        "label": "High",
        "description": "Balanced high-fidelity game-prop LOD chain (55% / 30% / 15%).",
        "ratios": [0.55, 0.30, 0.15],
        "max_error": 0.025,
        "preserve_boundary": True,
        "protect_sharp_features": True,
        "preserve_uv_seams": True,
    },
    "medium": {
        "id": "medium",
        "label": "Medium",
        "description": "Standard real-time prop reduction (45% / 22% / 10%).",
        "ratios": [0.45, 0.22, 0.10],
        "max_error": 0.040,
        "preserve_boundary": True,
        "protect_sharp_features": False,
        "preserve_uv_seams": True,
    },
    "low": {
        "id": "low",
        "label": "Low",
        "description": "Aggressive reduction for background props (35% / 16% / 6%).",
        "ratios": [0.35, 0.16, 0.06],
        "max_error": 0.060,
        "preserve_boundary": False,
        "protect_sharp_features": False,
        "preserve_uv_seams": True,
    },
    "mobile": {
        "id": "mobile",
        "label": "Mobile",
        "description": "Tight triangle budget for mobile/WebGL targets (25% / 10% / 4%).",
        "ratios": [0.25, 0.10, 0.04],
        "max_error": 0.085,
        "preserve_boundary": False,
        "protect_sharp_features": False,
        "preserve_uv_seams": True,
    },
    "custom": {
        "id": "custom",
        "label": "Custom",
        "description": "User-tuned per-level triangle ratios and error bounds.",
        "ratios": [0.55, 0.30, 0.15],
        "max_error": 0.025,
        "preserve_boundary": True,
        "protect_sharp_features": True,
        "preserve_uv_seams": True,
    },
}


class LODPreflightError(ValueError):
    """Raised when an input mesh or configuration fails preflight validation."""

    def __init__(self, message: str, error_code: str = "LOD_PREFLIGHT_FAILED"):
        super().__init__(message)
        self.error_code = error_code


def resolve_node_binary() -> str:
    """Resolve the Node.js binary for glTF Transform + meshoptimizer execution."""
    candidates = [
        os.environ.get("FORMESH_NODE_BIN", "").strip(),
        str(Path.home() / ".formash3d" / "node" / "current" / "bin" / "node"),
        "/teamspace/studios/this_studio/.formash3d/node/current/bin/node",
        shutil.which("node") or "",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return candidate
    raise LODPreflightError(
        "Node.js runtime is unavailable for GLB/glTF LOD generation.",
        error_code="NODE_RUNTIME_UNAVAILABLE",
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def get_lod_profiles_metadata() -> Dict[str, Any]:
    """Return backend-owned profile definitions and parameter bounds."""
    return {
        "default_profile": "high",
        "default_lod_count": DEFAULT_LOD_COUNT,
        "min_lod_count": MIN_LOD_COUNT,
        "max_lod_count": MAX_LOD_COUNT,
        "lod0_semantics": "LOD0 is the immutable persisted source mesh and is excluded from lod_count.",
        "supported_formats": sorted(ext.lstrip(".") for ext in SUPPORTED_LOD_EXTS),
        "unsupported_formats": sorted(ext.lstrip(".") for ext in UNSUPPORTED_LOD_EXTS),
        "bounds": {
            "ratio": {"min": MIN_LEVEL_RATIO, "max": MAX_LEVEL_RATIO, "unit": "fraction"},
            "max_error": {"min": MIN_MAX_ERROR, "max": MAX_MAX_ERROR, "unit": "bounding_radius_fraction"},
        },
        "profiles": [dict(v) for v in LOD_PROFILES.values()],
    }


def resolve_lod_config(
    *,
    lod_preset: str = "high",
    lod_count: int = DEFAULT_LOD_COUNT,
    level_ratios: Optional[List[float]] = None,
    max_error: Optional[float] = None,
    preserve_boundary: Optional[bool] = None,
    protect_sharp_features: Optional[bool] = None,
    preserve_uv_seams: Optional[bool] = None,
) -> Dict[str, Any]:
    """Validate and resolve a backend-owned LOD configuration."""
    preset_key = str(lod_preset or "high").strip().lower()
    if preset_key not in LOD_PROFILES:
        raise LODPreflightError(
            f"Unsupported LOD preset '{lod_preset}'. Expected one of: {sorted(LOD_PROFILES)}",
            error_code="INVALID_LOD_PRESET",
        )

    if isinstance(lod_count, bool) or not isinstance(lod_count, int):
        raise LODPreflightError("lod_count must be an integer between 1 and 3", error_code="INVALID_LOD_COUNT")
    if lod_count < MIN_LOD_COUNT or lod_count > MAX_LOD_COUNT:
        raise LODPreflightError(
            f"lod_count must be between {MIN_LOD_COUNT} and {MAX_LOD_COUNT} (excluding LOD0)",
            error_code="INVALID_LOD_COUNT",
        )

    base = LOD_PROFILES[preset_key]
    if level_ratios is not None:
        if len(level_ratios) < lod_count:
            raise LODPreflightError(
                f"Expected at least {lod_count} target ratios, got {len(level_ratios)}",
                error_code="INVALID_LOD_RATIOS",
            )
        selected_ratios: List[float] = []
        for idx in range(lod_count):
            val = float(level_ratios[idx])
            if not math.isfinite(val) or val < MIN_LEVEL_RATIO or val > MAX_LEVEL_RATIO:
                raise LODPreflightError(
                    f"LOD{idx + 1} ratio {val} must be finite and within [{MIN_LEVEL_RATIO}, {MAX_LEVEL_RATIO}]",
                    error_code="INVALID_LOD_RATIOS",
                )
            if idx > 0 and val >= selected_ratios[idx - 1]:
                raise LODPreflightError(
                    f"Target ratios must be strictly decreasing (LOD{idx} >= LOD{idx + 1})",
                    error_code="INVALID_LOD_RATIOS",
                )
            selected_ratios.append(round(val, 4))
    else:
        selected_ratios = list(base["ratios"][:lod_count])

    resolved_max_error = float(base["max_error"] if max_error is None else max_error)
    if not math.isfinite(resolved_max_error) or resolved_max_error < MIN_MAX_ERROR or resolved_max_error > MAX_MAX_ERROR:
        raise LODPreflightError(
            f"max_error must be finite and within [{MIN_MAX_ERROR}, {MAX_MAX_ERROR}]",
            error_code="INVALID_MAX_ERROR",
        )

    return {
        "lod_preset": preset_key,
        "lod_count": lod_count,
        "ratios": selected_ratios,
        "max_error": resolved_max_error,
        "preserve_boundary": base["preserve_boundary"] if preserve_boundary is None else bool(preserve_boundary),
        "protect_sharp_features": (
            base["protect_sharp_features"] if protect_sharp_features is None else bool(protect_sharp_features)
        ),
        "preserve_uv_seams": base["preserve_uv_seams"] if preserve_uv_seams is None else bool(preserve_uv_seams),
    }


def _run_node_engine(args: List[str], timeout_seconds: int = SUBPROCESS_TIMEOUT_SECONDS) -> Dict[str, Any]:
    node_bin = resolve_node_binary()
    if not _LOD_ENGINE_JS.is_file():
        raise LODPreflightError("LOD glTF engine script is missing", error_code="ENGINE_MISSING")
    try:
        proc = subprocess.run(
            [node_bin, str(_LOD_ENGINE_JS), *args],
            cwd=str(_REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"LOD simplification timed out after {timeout_seconds}s") from exc

    stdout = (proc.stdout or "").strip()
    if not stdout:
        stderr_tail = (proc.stderr or "").strip()[-400:]
        raise RuntimeError(f"LOD engine produced no output (exit={proc.returncode}): {stderr_tail}")
    last_line = stdout.splitlines()[-1]
    try:
        parsed = json.loads(last_line)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Invalid LOD engine output: {last_line[:300]}") from exc
    if not isinstance(parsed, dict):
        raise RuntimeError("Unexpected LOD engine payload type")
    return parsed


def _check_obj_sidecar(source_path: Path) -> Optional[str]:
    """Reject OBJ files referencing missing external MTL sidecars."""
    base_dir = source_path.parent.resolve()
    try:
        with source_path.open("r", encoding="utf-8", errors="ignore") as handle:
            for idx, line in enumerate(handle):
                if idx > 5000:
                    break
                stripped = line.strip()
                if stripped.lower().startswith("mtllib "):
                    mtl_name = stripped[7:].strip()
                    if not mtl_name:
                        continue
                    cand = (base_dir / mtl_name).resolve()
                    if not cand.is_relative_to(base_dir) or not cand.is_file():
                        return f"OBJ references missing external material sidecar '{mtl_name}'."
    except OSError as exc:
        return f"Unable to inspect OBJ file: {exc}"
    return None


def _load_trimesh_combined(path: Path) -> Tuple[trimesh.Trimesh, int, int]:
    loaded = trimesh.load(str(path), process=False)
    if isinstance(loaded, trimesh.Scene):
        geoms = [g for g in loaded.geometry.values() if isinstance(g, trimesh.Trimesh) and len(g.faces) > 0]
        if not geoms:
            raise LODPreflightError("Mesh contains zero triangle geometry.", error_code="EMPTY_GEOMETRY")
        combined = loaded.to_geometry()
        mesh_count = len(geoms)
        node_count = len(loaded.graph.nodes)
    elif isinstance(loaded, trimesh.Trimesh):
        combined = loaded
        mesh_count = 1
        node_count = 1
    else:
        raise LODPreflightError("Unsupported geometry container.", error_code="EMPTY_GEOMETRY")

    if len(combined.faces) == 0 or len(combined.vertices) == 0:
        raise LODPreflightError("Mesh contains zero vertices or faces.", error_code="EMPTY_GEOMETRY")
    verts = np.asarray(combined.vertices, dtype=np.float64)
    faces = np.asarray(combined.faces, dtype=np.int64)
    if not np.all(np.isfinite(verts)):
        raise LODPreflightError("Mesh contains NaN or Inf coordinates.", error_code="CORRUPT_GEOMETRY")
    if faces.ndim != 2 or faces.shape[1] != 3 or np.any(faces < 0) or np.any(faces >= len(verts)):
        raise LODPreflightError("Mesh contains invalid triangle indices.", error_code="CORRUPT_GEOMETRY")
    return combined, mesh_count, node_count


def _compute_surface_deviation(
    src_mesh: trimesh.Trimesh,
    lod_mesh: trimesh.Trimesh,
    sample_count: int = 2500,
) -> Dict[str, float]:
    """Compute symmetric surface-sample Hausdorff and mean deviation as % of bbox diagonal."""
    bounds = src_mesh.bounds
    diag = float(np.linalg.norm(bounds[1] - bounds[0]))
    if not math.isfinite(diag) or diag <= 1e-9:
        return {"bbox_diagonal": 0.0, "hausdorff_pct": 0.0, "mean_deviation_pct": 0.0}

    n_src = min(sample_count, max(300, len(src_mesh.faces)))
    n_lod = min(sample_count, max(300, len(lod_mesh.faces)))
    src_pts, _ = trimesh.sample.sample_surface_even(src_mesh, n_src)
    if len(src_pts) == 0:
        src_pts = np.asarray(src_mesh.vertices, dtype=np.float64)
    lod_pts, _ = trimesh.sample.sample_surface_even(lod_mesh, n_lod)
    if len(lod_pts) == 0:
        lod_pts = np.asarray(lod_mesh.vertices, dtype=np.float64)

    tree_lod = cKDTree(lod_pts)
    tree_src = cKDTree(src_pts)
    d_src_to_lod, _ = tree_lod.query(src_pts, k=1)
    d_lod_to_src, _ = tree_src.query(lod_pts, k=1)

    max_dist = float(max(np.max(d_src_to_lod), np.max(d_lod_to_src)))
    mean_dist = float(0.5 * (np.mean(d_src_to_lod) + np.mean(d_lod_to_src)))
    return {
        "bbox_diagonal": round(diag, 6),
        "hausdorff_pct": round((max_dist / diag) * 100.0, 4),
        "mean_deviation_pct": round((mean_dist / diag) * 100.0, 4),
    }


def inspect_source_mesh(source_path: Path) -> Dict[str, Any]:
    """Inspect a persisted mesh and report static-LOD eligibility and source metrics."""
    if not source_path.is_file() or source_path.stat().st_size <= 0:
        raise LODPreflightError("Source mesh file is missing or empty.", error_code="SOURCE_MISSING")

    ext = source_path.suffix.lower()
    if ext in UNSUPPORTED_LOD_EXTS or ext not in SUPPORTED_LOD_EXTS:
        raise LODPreflightError(
            f"Format '{ext or 'unknown'}' is unsupported for static LOD generation. "
            f"Supported formats: {', '.join(sorted(e.lstrip('.').upper() for e in SUPPORTED_LOD_EXTS))}.",
            error_code="UNSUPPORTED_FORMAT",
        )

    if ext in GLTF_EXTS:
        probe = _run_node_engine(["inspect", str(source_path)])
        if not probe.get("ok"):
            raise LODPreflightError(
                str(probe.get("error") or "Failed to parse GLB/glTF source mesh."),
                error_code=str(probe.get("error_code") or "CORRUPT_GEOMETRY"),
            )
        summary = probe["summary"]
        if summary.get("skin_count", 0) > 0 or summary.get("has_skin_attributes"):
            raise LODPreflightError(
                "Skinned characters with skeletons/weights are unsupported by static LOD generation.",
                error_code="UNSUPPORTED_SKINNED_MESH",
            )
        if summary.get("animation_count", 0) > 0:
            raise LODPreflightError(
                "Animated scenes are unsupported by static LOD generation.",
                error_code="UNSUPPORTED_ANIMATED_SCENE",
            )
        if summary.get("morph_target_count", 0) > 0:
            raise LODPreflightError(
                "Meshes with morph targets / blendshapes are unsupported by static LOD generation.",
                error_code="UNSUPPORTED_MORPH_TARGETS",
            )
        if summary.get("unsupported_draw_modes", 0) > 0:
            raise LODPreflightError(
                "Non-triangle primitive draw modes (lines/points) are unsupported.",
                error_code="UNSUPPORTED_DRAW_MODE",
            )
        tris = int(summary.get("triangle_count", 0))
        if tris < MIN_SOURCE_TRIANGLES:
            raise LODPreflightError(
                f"Source mesh has {tris} triangles; at least {MIN_SOURCE_TRIANGLES} are required for LOD generation.",
                error_code="INSUFFICIENT_TRIANGLES",
            )
        # Validate geometry via trimesh as well so NaN/Inf/corrupt indices fail preflight
        src_mesh, _, _ = _load_trimesh_combined(source_path)
        return {
            "format": ext.lstrip("."),
            "output_format": "glb",
            "engine": "gltf_transform_meshoptimizer",
            "triangle_count": tris,
            "vertex_count": int(summary.get("vertex_count", 0)),
            "mesh_count": int(summary.get("mesh_count", 1)),
            "primitive_count": int(summary.get("primitive_count", 1)),
            "material_count": int(summary.get("material_count", 0)),
            "texture_count": int(summary.get("texture_count", 0)),
            "node_count": int(summary.get("node_count", 1)),
            "attributes": list(summary.get("attributes") or []),
            "node_transforms": summary.get("node_transforms") or [],
            "material_assignments": summary.get("material_assignments") or [],
            "texture_refs": summary.get("texture_refs") or [],
            "byte_size": source_path.stat().st_size,
            "sha256": sha256_file(source_path),
            "_trimesh": src_mesh,
        }

    # OBJ / PLY / STL path via PyMeshLab
    if ext == ".obj":
        sidecar_err = _check_obj_sidecar(source_path)
        if sidecar_err:
            raise LODPreflightError(sidecar_err, error_code="UNSUPPORTED_EXTERNAL_SIDECAR")

    try:
        src_mesh, mesh_count, node_count = _load_trimesh_combined(source_path)
    except LODPreflightError:
        raise
    except Exception as exc:
        raise LODPreflightError(f"Failed to load {ext} source mesh: {exc}", error_code="CORRUPT_GEOMETRY") from exc

    tris = int(len(src_mesh.faces))
    if tris < MIN_SOURCE_TRIANGLES:
        raise LODPreflightError(
            f"Source mesh has {tris} triangles; at least {MIN_SOURCE_TRIANGLES} are required for LOD generation.",
            error_code="INSUFFICIENT_TRIANGLES",
        )

    attrs = ["POSITION"]
    if getattr(src_mesh, "vertex_normals", None) is not None and len(src_mesh.vertex_normals) == len(src_mesh.vertices):
        attrs.append("NORMAL")
    visual = getattr(src_mesh, "visual", None)
    if visual is not None and getattr(visual, "uv", None) is not None and len(visual.uv) > 0:
        attrs.append("TEXCOORD_0")
    if visual is not None and getattr(visual, "kind", None) == "vertex" and getattr(visual, "vertex_colors", None) is not None:
        attrs.append("COLOR_0")

    return {
        "format": ext.lstrip("."),
        "output_format": ext.lstrip("."),
        "engine": "pymeshlab_quadric",
        "triangle_count": tris,
        "vertex_count": int(len(src_mesh.vertices)),
        "mesh_count": mesh_count,
        "primitive_count": 1,
        "material_count": 0,
        "texture_count": 0,
        "node_count": node_count,
        "attributes": sorted(attrs),
        "node_transforms": [],
        "material_assignments": [],
        "texture_refs": [],
        "byte_size": source_path.stat().st_size,
        "sha256": sha256_file(source_path),
        "_trimesh": src_mesh,
    }


def _simplify_pymeshlab(
    source_path: Path,
    output_path: Path,
    target_faces: int,
    config: Dict[str, Any],
) -> float:
    import pymeshlab

    ms = pymeshlab.MeshSet()
    ms.load_new_mesh(str(source_path))
    m = ms.current_mesh()
    has_uv = bool(m.has_wedge_tex_coord() or m.has_vertex_tex_coord())
    if m.has_vertex_tex_coord() and not m.has_wedge_tex_coord():
        try:
            ms.apply_filter("compute_texcoord_transfer_vertex_to_wedge")
            has_uv = True
        except Exception:
            has_uv = False

    if has_uv:
        ms.meshing_decimation_quadric_edge_collapse_with_texture(
            targetfacenum=int(target_faces),
            qualitythr=0.3,
            extratcoordw=1.5 if config["preserve_uv_seams"] else 0.75,
            preserveboundary=bool(config["preserve_boundary"]),
            optimalplacement=True,
            preservenormal=True,
            planarquadric=bool(config["protect_sharp_features"]),
            autoclean=True,
        )
    else:
        ms.meshing_decimation_quadric_edge_collapse(
            targetfacenum=int(target_faces),
            qualitythr=0.3,
            preserveboundary=bool(config["preserve_boundary"]),
            optimalplacement=True,
            preservenormal=True,
            planarquadric=bool(config["protect_sharp_features"]),
            autoclean=True,
        )

    ms.meshing_remove_unreferenced_vertices()
    ms.save_current_mesh(str(output_path))
    return 0.0


def generate_lod_chain(
    *,
    source_path: Path,
    staging_dir: Path,
    lod_preset: str = "high",
    lod_count: int = DEFAULT_LOD_COUNT,
    level_ratios: Optional[List[float]] = None,
    max_error: Optional[float] = None,
    preserve_boundary: Optional[bool] = None,
    protect_sharp_features: Optional[bool] = None,
    preserve_uv_seams: Optional[bool] = None,
    progress_callback: Optional[Callable[[float, str, str], None]] = None,
    cancel_checker: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """Generate and validate LOD1..LODN in staging_dir without touching source_path."""
    t_start = time.perf_counter()
    source_path = Path(source_path).resolve(strict=True)
    staging_dir = Path(staging_dir)
    staging_dir.mkdir(parents=True, exist_ok=True)

    config = resolve_lod_config(
        lod_preset=lod_preset,
        lod_count=lod_count,
        level_ratios=level_ratios,
        max_error=max_error,
        preserve_boundary=preserve_boundary,
        protect_sharp_features=protect_sharp_features,
        preserve_uv_seams=preserve_uv_seams,
    )

    if progress_callback:
        progress_callback(0.08, "lod_preflight", "Inspecting source geometry and attributes")

    src_info = inspect_source_mesh(source_path)
    src_trimesh: trimesh.Trimesh = src_info.pop("_trimesh")
    source_digest_before = src_info["sha256"]
    prev_tris = int(src_info["triangle_count"])
    out_ext = f".{src_info['output_format']}"
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", source_path.stem).strip("._-") or "mesh"

    levels: List[Dict[str, Any]] = []
    warnings: List[str] = []
    ratios = config["ratios"]

    for idx, ratio in enumerate(ratios, start=1):
        if cancel_checker and cancel_checker():
            raise InterruptedError("LOD generation cancelled")

        level_label = f"LOD{idx}"
        frac_base = 0.12 + ((idx - 1) / len(ratios)) * 0.72
        if progress_callback:
            progress_callback(frac_base, f"lod_{idx}", f"Generating {level_label} ({round(ratio * 100)}% target)")

        out_path = staging_dir / f"{stem}_lod{idx}{out_ext}"
        target_tris = max(4, int(round(src_info["triangle_count"] * ratio)))
        if target_tris >= prev_tris:
            target_tris = max(4, int(prev_tris * 0.75))

        effective_ratio = target_tris / max(1, src_info["triangle_count"])
        quadric_error = 0.0

        if src_info["engine"] == "gltf_transform_meshoptimizer":
            payload = {
                "input_path": str(source_path),
                "output_path": str(out_path),
                "ratio": effective_ratio,
                "max_error": config["max_error"],
                "preserve_boundary": config["preserve_boundary"],
                "protect_sharp_features": config["protect_sharp_features"],
                "preserve_uv_seams": config["preserve_uv_seams"],
            }
            eng = _run_node_engine(["simplify", json.dumps(payload)])
            if not eng.get("ok"):
                raise RuntimeError(f"{level_label} simplification failed: {eng.get('error')}")
            out_summary = eng["output_summary"]
            quadric_error = float(eng.get("max_quadric_error") or 0.0)
        else:
            quadric_error = _simplify_pymeshlab(source_path, out_path, target_tris, config)
            out_summary = None

        if not out_path.is_file() or out_path.stat().st_size <= 0:
            raise RuntimeError(f"{level_label} output file was not serialized")

        # Post-serialization QA & attribute verification
        if progress_callback:
            progress_callback(frac_base + 0.12, f"lod_{idx}_qa", f"Validating {level_label} quality and attributes")

        lod_trimesh, lod_meshes, lod_nodes = _load_trimesh_combined(out_path)
        measured_tris = int(out_summary["triangle_count"]) if out_summary else int(len(lod_trimesh.faces))
        measured_verts = int(out_summary["vertex_count"]) if out_summary else int(len(lod_trimesh.vertices))

        if measured_tris <= 0:
            raise RuntimeError(f"{level_label} produced zero triangles")
        if measured_tris >= prev_tris:
            raise RuntimeError(
                f"{level_label} failed strict triangle reduction ({measured_tris} >= previous {prev_tris}); "
                "try relaxing max_error or reducing lod_count."
            )

        # Preservation verification
        preserved = {
            "uvs": True,
            "normals": True,
            "tangents": True,
            "vertex_colors": True,
            "materials": True,
            "textures": True,
            "hierarchy": True,
            "transforms": True,
        }
        missing_attrs: List[str] = []
        if out_summary:
            out_attrs = set(out_summary.get("attributes") or [])
            for attr in src_info["attributes"]:
                if attr not in out_attrs:
                    missing_attrs.append(attr)
            preserved["uvs"] = all(a in out_attrs for a in src_info["attributes"] if a.startswith("TEXCOORD_"))
            preserved["normals"] = "NORMAL" not in src_info["attributes"] or "NORMAL" in out_attrs
            preserved["tangents"] = "TANGENT" not in src_info["attributes"] or "TANGENT" in out_attrs
            preserved["vertex_colors"] = all(a in out_attrs for a in src_info["attributes"] if a.startswith("COLOR_"))
            preserved["materials"] = (
                out_summary["material_count"] == src_info["material_count"]
                and out_summary["primitive_count"] == src_info["primitive_count"]
                and out_summary["material_assignments"] == src_info["material_assignments"]
            )
            preserved["textures"] = out_summary["texture_count"] == src_info["texture_count"]
            preserved["hierarchy"] = (
                out_summary["mesh_count"] == src_info["mesh_count"]
                and out_summary["node_count"] == src_info["node_count"]
            )
            preserved["transforms"] = out_summary["node_transforms"] == src_info["node_transforms"]
        else:
            out_attrs = set(["POSITION"])
            if getattr(lod_trimesh, "vertex_normals", None) is not None and len(lod_trimesh.vertex_normals) == len(lod_trimesh.vertices):
                out_attrs.add("NORMAL")
            vis = getattr(lod_trimesh, "visual", None)
            if vis is not None and getattr(vis, "uv", None) is not None and len(vis.uv) > 0:
                out_attrs.add("TEXCOORD_0")
            if "NORMAL" in src_info["attributes"] and "NORMAL" not in out_attrs:
                preserved["normals"] = False
                missing_attrs.append("NORMAL")
            if "TEXCOORD_0" in src_info["attributes"] and "TEXCOORD_0" not in out_attrs:
                preserved["uvs"] = False
                missing_attrs.append("TEXCOORD_0")

        if missing_attrs or not all(preserved.values()):
            failed_keys = [k for k, ok in preserved.items() if not ok]
            raise RuntimeError(
                f"{level_label} failed mandatory preservation check ({', '.join(failed_keys)}; missing={missing_attrs})"
            )

        deviation = _compute_surface_deviation(src_trimesh, lod_trimesh)
        hausdorff_pct = deviation["hausdorff_pct"]
        level_warnings: List[str] = []
        qa_status = "pass"
        if hausdorff_pct > BLOCKING_HAUSDORFF_PCT:
            raise RuntimeError(
                f"{level_label} geometry deviation {hausdorff_pct:.2f}% exceeds blocking threshold {BLOCKING_HAUSDORFF_PCT:.1f}%"
            )
        if hausdorff_pct > WARNING_HAUSDORFF_PCT:
            qa_status = "warn"
            msg = f"{level_label} surface deviation is {hausdorff_pct:.2f}% of bounds diagonal (>{WARNING_HAUSDORFF_PCT:.1f}%)."
            level_warnings.append(msg)
            warnings.append(msg)

        actual_vs_source_pct = round((measured_tris / max(1, src_info["triangle_count"])) * 100.0, 2)
        target_pct = round(ratio * 100.0, 2)
        if actual_vs_source_pct - target_pct > 10.0:
            qa_status = "warn" if qa_status == "pass" else qa_status
            msg = (
                f"{level_label} achieved {actual_vs_source_pct:.1f}% of source triangles "
                f"(target {target_pct:.1f}%) due to error/boundary constraints."
            )
            level_warnings.append(msg)
            warnings.append(msg)
        reduction_from_prev_pct = round(((prev_tris - measured_tris) / max(1, prev_tris)) * 100.0, 2)
        prev_tris = measured_tris

        levels.append({
            "level": idx,
            "label": level_label,
            "path": str(out_path),
            "filename": out_path.name,
            "format": out_ext.lstrip("."),
            "byte_size": int(out_path.stat().st_size),
            "sha256": sha256_file(out_path),
            "target_ratio": ratio,
            "target_triangles": target_tris,
            "triangle_count": measured_tris,
            "vertex_count": measured_verts,
            "actual_ratio_pct": actual_vs_source_pct,
            "reduction_from_prev_pct": reduction_from_prev_pct,
            "material_count": int(out_summary["material_count"]) if out_summary else src_info["material_count"],
            "submesh_count": int(out_summary["primitive_count"]) if out_summary else lod_meshes,
            "node_count": int(out_summary["node_count"]) if out_summary else lod_nodes,
            "deviation_metric": {
                "name": "surface_hausdorff_pct",
                "unit": "percent_bbox_diagonal",
                "threshold": BLOCKING_HAUSDORFF_PCT,
                "warning_threshold": WARNING_HAUSDORFF_PCT,
                "value": hausdorff_pct,
                "mean_deviation_pct": deviation["mean_deviation_pct"],
                "quadric_error": round(quadric_error, 6),
                "status": qa_status,
            },
            "preservation": preserved,
            "qa_status": qa_status,
            "warnings": level_warnings,
        })

    # Verify source immutability after all levels finish
    source_digest_after = sha256_file(source_path)
    if source_digest_after != source_digest_before:
        raise RuntimeError("Source integrity violation: source mesh digest changed during processing")

    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    peak_rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 2)
    overall_qa = "warn" if warnings else "pass"

    if progress_callback:
        progress_callback(0.95, "lod_validated", f"Validated {len(levels)} LOD levels")

    return {
        "success": True,
        "engine": src_info["engine"],
        "config": config,
        "source": {
            "filename": source_path.name,
            "format": src_info["format"],
            "byte_size": src_info["byte_size"],
            "sha256": source_digest_after,
            "triangle_count": src_info["triangle_count"],
            "vertex_count": src_info["vertex_count"],
            "material_count": src_info["material_count"],
            "submesh_count": src_info["primitive_count"],
            "texture_count": src_info["texture_count"],
            "node_count": src_info["node_count"],
            "attributes": src_info["attributes"],
            "immutable_verified": True,
        },
        "levels": levels,
        "qa_status": overall_qa,
        "warnings": warnings,
        "metrics": {
            "elapsed_ms": elapsed_ms,
            "peak_rss_mb": peak_rss_mb,
        },
    }

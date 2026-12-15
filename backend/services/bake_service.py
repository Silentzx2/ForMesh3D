"""Core CPU high-to-low texture baking, ORM channel packing, and QA service."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import logging
import math
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import trimesh
from PIL import Image

from pipelines.mesh_utils import find_blender_binary
from services.lod_service import LODPreflightError, resolve_node_binary

logger = logging.getLogger(__name__)

BAKE_TIMEOUT_SECONDS = int(os.environ.get("FORMASH_BAKE_TIMEOUT_SECONDS", "300"))
VALID_RESOLUTIONS = (512, 1024, 2048, 4096)
VALID_NORMAL_CONVENTIONS = ("opengl", "directx")
VALID_BIT_DEPTHS = (8, 16)

BAKE_QUALITY_PRESETS: Dict[str, Dict[str, Any]] = {
    "fast": {
        "id": "fast",
        "label": "Fast",
        "description": "Rapid draft preview & silhouette normal transfer.",
        "params": {
            "resolution": 1024,
            "normal_samples": 1,
            "ao_samples": 16,
            "ao_distance": 0.2,
            "cage_extrusion": 0.02,
            "max_ray_distance": 0.08,
            "curvature_contrast": 1.5,
            "margin_px": 8,
            "bit_depth_normal": 8,
        },
    },
    "balanced": {
        "id": "balanced",
        "label": "Balanced",
        "description": "Production default with crisp MikkTSpace normals and clean AO.",
        "params": {
            "resolution": 2048,
            "normal_samples": 4,
            "ao_samples": 32,
            "ao_distance": 0.25,
            "cage_extrusion": 0.02,
            "max_ray_distance": 0.08,
            "curvature_contrast": 1.5,
            "margin_px": 16,
            "bit_depth_normal": 8,
        },
    },
    "high": {
        "id": "high",
        "label": "High",
        "description": "Hero prop & character bake with dense AO sampling and wider padding.",
        "params": {
            "resolution": 2048,
            "normal_samples": 8,
            "ao_samples": 64,
            "ao_distance": 0.3,
            "cage_extrusion": 0.02,
            "max_ray_distance": 0.08,
            "curvature_contrast": 1.75,
            "margin_px": 24,
            "bit_depth_normal": 8,
        },
    },
    "custom": {
        "id": "custom",
        "label": "Custom",
        "description": "Explicit per-parameter control for fine cage & ray tuning.",
        "params": {},
    },
}

DEFAULT_MAPS = {
    "normal": True,
    "ao": True,
    "curvature": True,
    "base_color": False,
    "orm_pack": True,
}


class BakePreflightError(RuntimeError):
    """Structured error raised on invalid geometry, pairing, or bake execution."""

    def __init__(self, message: str, error_code: str = "BAKE_PREFLIGHT_FAILED") -> None:
        super().__init__(message)
        self.error_code = error_code


def compute_file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def is_blender_bake_available() -> Tuple[bool, str]:
    """Return whether Cycles baking can run via bpy wheel or Blender CLI."""
    if importlib.util.find_spec("bpy") is not None:
        return True, "bpy 4.0 (Cycles CPU)"
    blender_bin = find_blender_binary()
    if blender_bin:
        return True, f"Blender CLI ({Path(blender_bin).name})"
    return False, "Neither bpy Python package nor blender executable is installed"


def _set_pdeathsig() -> None:
    try:
        import ctypes
        import signal as _sig

        libc = ctypes.CDLL("libc.so.6")
        libc.prctl(1, _sig.SIGTERM)
    except Exception:
        pass


def normalize_bake_params(raw: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Validate and normalize bake parameters with preset inheritance."""
    src = dict(raw or {})
    quality = str(src.get("quality", "balanced") or "balanced").strip().lower()
    if quality not in BAKE_QUALITY_PRESETS:
        raise BakePreflightError(f"Unsupported bake quality preset: {quality}", "INVALID_BAKE_PARAM")

    preset_defaults = dict(BAKE_QUALITY_PRESETS["balanced"]["params"])
    if quality in ("fast", "balanced", "high"):
        preset_defaults.update(BAKE_QUALITY_PRESETS[quality]["params"])

    resolution = int(src.get("resolution", preset_defaults["resolution"]))
    if resolution not in VALID_RESOLUTIONS:
        raise BakePreflightError(
            f"Resolution must be one of {VALID_RESOLUTIONS}, got {resolution}",
            "INVALID_BAKE_PARAM",
        )

    normal_convention = str(src.get("normal_convention", "opengl") or "opengl").strip().lower()
    if normal_convention not in VALID_NORMAL_CONVENTIONS:
        raise BakePreflightError(
            f"normal_convention must be one of {VALID_NORMAL_CONVENTIONS}",
            "INVALID_BAKE_PARAM",
        )

    bit_depth_normal = int(src.get("bit_depth_normal", preset_defaults["bit_depth_normal"]))
    if bit_depth_normal not in VALID_BIT_DEPTHS:
        raise BakePreflightError(
            f"bit_depth_normal must be 8 or 16, got {bit_depth_normal}",
            "INVALID_BAKE_PARAM",
        )

    def _bounded_float(key: str, lo: float, hi: float) -> float:
        val = float(src.get(key, preset_defaults[key]))
        if not math.isfinite(val) or val < lo or val > hi:
            raise BakePreflightError(f"{key} must be between {lo} and {hi}, got {val}", "INVALID_BAKE_PARAM")
        return round(val, 5)

    def _bounded_int(key: str, lo: int, hi: int) -> int:
        val = int(src.get(key, preset_defaults[key]))
        if val < lo or val > hi:
            raise BakePreflightError(f"{key} must be between {lo} and {hi}, got {val}", "INVALID_BAKE_PARAM")
        return val

    cage_extrusion = _bounded_float("cage_extrusion", 0.001, 0.25)
    max_ray_distance = _bounded_float("max_ray_distance", 0.005, 0.5)
    ao_samples = _bounded_int("ao_samples", 8, 128)
    normal_samples = _bounded_int("normal_samples", 1, 16)
    ao_distance = _bounded_float("ao_distance", 0.02, 2.0)
    curvature_contrast = _bounded_float("curvature_contrast", 0.5, 4.0)
    margin_px = _bounded_int("margin_px", 2, 64)

    raw_maps = src.get("maps")
    maps = dict(DEFAULT_MAPS)
    if isinstance(raw_maps, dict):
        for k in DEFAULT_MAPS:
            if k in raw_maps:
                maps[k] = bool(raw_maps[k])

    if not any(maps[k] for k in ("normal", "ao", "curvature", "base_color")):
        raise BakePreflightError("At least one baked map channel must be enabled.", "INVALID_BAKE_PARAM")

    if maps["orm_pack"] and not maps["ao"]:
        # ORM pack needs AO for R channel; auto-include AO pass cleanly
        maps["ao"] = True

    return {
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
        "maps": maps,
    }


def _inspect_gltf_header(path: Path) -> Tuple[Optional[bool], bool]:
    """Return (has_uv0_or_none_if_unknown, has_skin) directly from GLB/glTF JSON metadata."""
    ext = path.suffix.lower()
    if ext not in (".glb", ".gltf"):
        return None, False
    try:
        meta: Optional[Dict[str, Any]] = None
        if ext == ".glb":
            with path.open("rb") as fh:
                header = fh.read(20)
                if len(header) < 20 or header[:4] != b"glTF":
                    return None, False
                chunk_len = int.from_bytes(header[12:16], "little")
                if header[16:20] != b"JSON" or chunk_len <= 0 or chunk_len > 32 * 1024 * 1024:
                    return None, False
                meta = json.loads(fh.read(chunk_len).decode("utf-8", errors="ignore"))
        else:
            if path.stat().st_size <= 32 * 1024 * 1024:
                meta = json.loads(path.read_text(encoding="utf-8", errors="ignore"))

        if not isinstance(meta, dict):
            return None, False
        has_skin = bool(meta.get("skins"))
        prim_count = 0
        has_uv0 = True
        for mesh in meta.get("meshes") or []:
            for prim in mesh.get("primitives") or []:
                prim_count += 1
                attrs = prim.get("attributes") or {}
                if "TEXCOORD_0" not in attrs:
                    has_uv0 = False
                if "JOINTS_0" in attrs or "WEIGHTS_0" in attrs:
                    has_skin = True
        return (has_uv0 if prim_count > 0 else False), has_skin
    except Exception:
        return None, False


def _inspect_mesh_summary(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        raise BakePreflightError(f"Mesh file not found: {path.name}", "ASSET_FILE_MISSING")
    try:
        loaded = trimesh.load(str(path), force="scene", process=False)
    except Exception as exc:
        raise BakePreflightError(f"Unable to read mesh {path.name}: {exc}", "UNSUPPORTED_SOURCE") from exc

    scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
    geoms = [g for g in scene.geometry.values() if isinstance(g, trimesh.Trimesh) and len(g.faces) > 0]
    if not geoms:
        raise BakePreflightError(f"No triangle geometry found in {path.name}", "UNSUPPORTED_SOURCE")

    vertices = sum(int(len(g.vertices)) for g in geoms)
    faces = sum(int(len(g.faces)) for g in geoms)

    bounds = scene.bounds
    if bounds is None or not np.all(np.isfinite(bounds)):
        raise BakePreflightError(f"Mesh bounds are non-finite in {path.name}", "UNSUPPORTED_SOURCE")
    bmin = [float(x) for x in bounds[0]]
    bmax = [float(x) for x in bounds[1]]
    diag = float(np.linalg.norm(bounds[1] - bounds[0]))

    gltf_has_uv0, has_skin = _inspect_gltf_header(path)
    has_uv = True if gltf_has_uv0 is None else gltf_has_uv0
    has_textures = False
    for g in geoms:
        if gltf_has_uv0 is None:
            uv = getattr(g.visual, "uv", None)
            if uv is None or len(uv) == 0 or not np.all(np.isfinite(uv)):
                has_uv = False
        mat = getattr(g.visual, "material", None)
        if mat is not None:
            for attr in ("image", "baseColorTexture", "normalTexture"):
                if getattr(mat, attr, None) is not None:
                    has_textures = True
        if hasattr(g.visual, "vertex_colors") and getattr(g.visual, "kind", None) == "vertex":
            has_textures = True

    if gltf_has_uv0 is None and not has_uv and path.suffix.lower() == ".obj":
        # Check raw vt texcoords when OBJ lacks usemtl (trimesh drops visual.uv without material)
        try:
            with path.open("r", encoding="utf-8", errors="ignore") as fh:
                for line in fh:
                    if line.startswith("vt "):
                        has_uv = True
                        break
        except Exception:
            pass
    return {
        "path": str(path),
        "vertices": vertices,
        "faces": faces,
        "has_uv": has_uv,
        "has_textures": has_textures,
        "has_skin": has_skin,
        "bounds_min": [round(v, 5) for v in bmin],
        "bounds_max": [round(v, 5) for v in bmax],
        "diagonal_m": round(max(diag, 1e-6), 5),
    }


def _bbox_metrics(a_min: List[float], a_max: List[float], b_min: List[float], b_max: List[float]) -> Tuple[float, float, float]:
    """Return (iou, containment_overlap_ratio, center_distance_vs_diag)."""
    inter = 1.0
    vol_a = 1.0
    vol_b = 1.0
    for i in range(3):
        lo = max(a_min[i], b_min[i])
        hi = min(a_max[i], b_max[i])
        inter *= max(0.0, hi - lo)
        vol_a *= max(1e-8, a_max[i] - a_min[i])
        vol_b *= max(1e-8, b_max[i] - b_min[i])
    union = max(1e-8, vol_a + vol_b - inter)
    iou = inter / union
    overlap_ratio = inter / max(1e-8, min(vol_a, vol_b))

    ca = [(a_min[i] + a_max[i]) * 0.5 for i in range(3)]
    cb = [(b_min[i] + b_max[i]) * 0.5 for i in range(3)]
    dist = math.sqrt(sum((ca[i] - cb[i]) ** 2 for i in range(3)))
    diag_max = max(
        math.sqrt(sum((a_max[i] - a_min[i]) ** 2 for i in range(3))),
        math.sqrt(sum((b_max[i] - b_min[i]) ** 2 for i in range(3))),
        1e-6,
    )
    return round(iou, 4), round(overlap_ratio, 4), round(dist / diag_max, 4)


def inspect_bake_capability(low_path: Path, high_path: Optional[Path] = None) -> Dict[str, Any]:
    """Evaluate low-poly UV0 readiness and high/low spatial pairing before queueing a job."""
    blender_ok, blender_runtime = is_blender_bake_available()
    low_info = _inspect_mesh_summary(low_path)
    warnings: List[str] = []
    blocking_reason: Optional[str] = None
    blocking_code: Optional[str] = None
    readiness_state = "single_only"

    if not blender_ok:
        readiness_state = "unsupported"
        blocking_code = "BLENDER_UNAVAILABLE"
        blocking_reason = blender_runtime
    elif not low_info["has_uv"]:
        readiness_state = "missing_uv"
        blocking_code = "LOW_POLY_NO_UV"
        blocking_reason = "Target low-poly mesh has no UV0 coordinates. Run Smart UV unwrap first."
    elif low_info["has_skin"]:
        readiness_state = "unsupported"
        blocking_code = "UNSUPPORTED_SKINNED_MESH"
        blocking_reason = "Skinned/rigged target meshes are not supported in texture bake v1."

    high_info: Optional[Dict[str, Any]] = None
    pair_info: Optional[Dict[str, Any]] = None
    bake_mode = "high_to_low"

    if high_path is not None:
        is_self_bake = Path(high_path).resolve() == Path(low_path).resolve()
        if is_self_bake:
            bake_mode = "self"
            high_info = dict(low_info)
            if not blocking_code:
                readiness_state = "ready"
            pair_info = {
                "bake_mode": "self",
                "bbox_iou": 1.0,
                "overlap_ratio": 1.0,
                "center_shift_ratio": 0.0,
                "scale_ratio": 1.0,
                "high_has_textures": low_info["has_textures"],
                "recommended_cage_extrusion": 0.02,
                "recommended_max_ray_distance": 0.08,
            }
        else:
            high_info = _inspect_mesh_summary(high_path)
            iou, overlap_ratio, center_shift = _bbox_metrics(
                high_info["bounds_min"],
                high_info["bounds_max"],
                low_info["bounds_min"],
                low_info["bounds_max"],
            )
            hi_d = max(high_info["diagonal_m"], 1e-6)
            lo_d = max(low_info["diagonal_m"], 1e-6)
            scale_ratio = round(max(hi_d, lo_d) / min(hi_d, lo_d), 3)

            if overlap_ratio <= 0.01 and center_shift > 0.75:
                if not blocking_code:
                    readiness_state = "disjoint"
                    blocking_code = "PAIR_BOUNDS_DISJOINT"
                    blocking_reason = (
                        "High-poly and low-poly meshes do not overlap in 3D space. Align origins or choose a matching LOD/retopo pair."
                    )
            else:
                if scale_ratio > 2.5:
                    warnings.append(f"Mesh scale differs by {scale_ratio}x; rays may miss without rescale.")
                elif iou < 0.25:
                    warnings.append(f"Bounding boxes only partially overlap (IoU {iou:.2f}); consider increasing Cage Extrusion.")
                if low_info["faces"] > high_info["faces"]:
                    warnings.append("Selected target mesh has more faces than the high-poly source.")

                if not blocking_code:
                    readiness_state = "ready"

            rec_cage = 0.02 if iou >= 0.5 else 0.05
            rec_ray = 0.08 if iou >= 0.5 else 0.16
            pair_info = {
                "bake_mode": "high_to_low",
                "bbox_iou": iou,
                "overlap_ratio": overlap_ratio,
                "center_shift_ratio": center_shift,
                "scale_ratio": scale_ratio,
                "high_has_textures": high_info["has_textures"],
                "recommended_cage_extrusion": rec_cage,
                "recommended_max_ray_distance": rec_ray,
            }

    return {
        "ready": blocking_code is None and high_info is not None,
        "readiness_state": readiness_state,
        "bake_mode": bake_mode,
        "blender_available": blender_ok,
        "blender_runtime": blender_runtime,
        "blocking_code": blocking_code,
        "blocking_reason": blocking_reason,
        "warnings": warnings,
        "low": low_info,
        "high": high_info,
        "pair": pair_info,
    }


def _ensure_glb_input(mesh_path: Path, staging_dir: Path) -> Path:
    """Ensure `bake_gltf_bind.mjs` receives a GLB preserving UVs and normals."""
    if mesh_path.suffix.lower() in (".glb", ".gltf"):
        return mesh_path
    loaded = trimesh.load(str(mesh_path), force="scene", process=False)
    scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
    tmp_glb = staging_dir / "_low_base.glb"
    scene.export(str(tmp_glb), file_type="glb")
    return tmp_glb


def _ensure_obj_inputs(high_path: Path, low_path: Path, staging_dir: Path) -> Tuple[Path, Path]:
    """Fallback converter only when Blender CLI lacks Python numpy/gltf addon."""
    out_paths: List[Path] = []
    for tag, src in (("high", high_path), ("low", low_path)):
        if src.suffix.lower() == ".obj":
            out_paths.append(src)
            continue
        loaded = trimesh.load(str(src), force="scene", process=False)
        scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
        obj_out = staging_dir / f"_{tag}_fallback.obj"
        scene.export(str(obj_out), file_type="obj")
        out_paths.append(obj_out)
    return out_paths[0], out_paths[1]


def _pack_orm_and_prepare_maps(
    outputs: Dict[str, str],
    staging_dir: Path,
    *,
    resolution: int,
    normal_convention: str,
    pack_orm: bool,
) -> Tuple[Dict[str, str], Optional[Path], bool, List[str]]:
    """Validate Cycles PNG outputs, pack ORM (R=AO, G=Roughness, B=Metallic), and render thumbnail."""
    warnings: List[str] = []
    final_maps: Dict[str, str] = {}

    for key in ("normal", "ao", "curvature", "base_color"):
        raw_p = outputs.get(key)
        if not raw_p:
            continue
        p = Path(raw_p)
        if not p.is_file() or p.stat().st_size == 0:
            raise BakePreflightError(f"Expected baked map missing: {key}", "BAKE_QA_FAILED")
        with Image.open(p) as im:
            w, h = im.size
            if w != resolution or h != resolution:
                raise BakePreflightError(
                    f"Map {key} dimensions {w}x{h} do not match requested {resolution}x{resolution}",
                    "BAKE_QA_FAILED",
                )
        final_maps[key] = str(p)

    # Normal GL conversion for glTF 2.0 (+Y) if user requested DirectX (-Y)
    normal_gl_temp: Optional[Path] = None
    if "normal" in final_maps and normal_convention == "directx":
        norm_src = Path(final_maps["normal"])
        with Image.open(norm_src) as im:
            rgb = im.convert("RGB")
            arr = np.asarray(rgb, dtype=np.uint8).copy()
            arr[:, :, 1] = 255 - arr[:, :, 1]
            normal_gl_temp = staging_dir / "_normal_gl_temp.png"
            Image.fromarray(arr, mode="RGB").save(normal_gl_temp, format="PNG")

    has_metallic = False
    if pack_orm:
        if "ao" in outputs and Path(outputs["ao"]).is_file():
            with Image.open(outputs["ao"]) as im_ao:
                r_ch = np.asarray(im_ao.convert("L"), dtype=np.uint8)
        else:
            r_ch = np.full((resolution, resolution), 255, dtype=np.uint8)

        rough_src = outputs.get("roughness")
        if rough_src and Path(rough_src).is_file():
            with Image.open(rough_src) as im_r:
                g_ch = np.asarray(im_r.convert("L"), dtype=np.uint8)
        else:
            # Neutral matte dielectric ~0.72 roughness when source had no roughness map
            g_ch = np.full((resolution, resolution), 184, dtype=np.uint8)

        metal_src = outputs.get("metallic")
        if metal_src and Path(metal_src).is_file():
            with Image.open(metal_src) as im_m:
                b_ch = np.asarray(im_m.convert("L"), dtype=np.uint8)
                has_metallic = bool(int(b_ch.max()) > 2)
        else:
            b_ch = np.zeros((resolution, resolution), dtype=np.uint8)

        orm_arr = np.stack([r_ch, g_ch, b_ch], axis=-1)
        orm_path = staging_dir / "orm.png"
        Image.fromarray(orm_arr, mode="RGB").save(orm_path, format="PNG")
        final_maps["orm"] = str(orm_path)

    # Render clean 512x512 composite preview thumbnail (Normal | AO | Curvature | ORM/Base)
    thumb_candidates = [
        final_maps.get("normal"),
        final_maps.get("ao"),
        final_maps.get("curvature"),
        final_maps.get("base_color") or final_maps.get("orm"),
    ]
    available_thumbs = [Path(p) for p in thumb_candidates if p and Path(p).is_file()]
    if available_thumbs:
        canvas = Image.new("RGB", (512, 512), (24, 24, 28))
        if len(available_thumbs) == 1:
            with Image.open(available_thumbs[0]) as im:
                canvas.paste(im.convert("RGB").resize((512, 512), Image.Resampling.LANCZOS), (0, 0))
        else:
            slots = [(0, 0), (256, 0), (0, 256), (256, 256)]
            for idx, pos in enumerate(slots):
                src_p = available_thumbs[idx % len(available_thumbs)]
                with Image.open(src_p) as im:
                    tile = im.convert("RGB").resize((256, 256), Image.Resampling.LANCZOS)
                    canvas.paste(tile, pos)
        canvas.save(staging_dir / "bake_thumb.png", format="PNG")

    return final_maps, normal_gl_temp, has_metallic, warnings


def run_bake_pipeline(
    *,
    high_path: Path,
    low_path: Path,
    staging_dir: Path,
    raw_params: Optional[Dict[str, Any]] = None,
    high_asset_id: Optional[str] = None,
    low_asset_id: Optional[str] = None,
    progress_callback: Optional[Callable[[int, str, str], None]] = None,
    cancel_checker: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """Execute full Cycles high->low bake, ORM pack, glTF bind, and QA in staging_dir."""
    t0 = time.monotonic()
    staging_dir.mkdir(parents=True, exist_ok=True)
    params = normalize_bake_params(raw_params)

    cap = inspect_bake_capability(low_path, high_path)
    if not cap["ready"]:
        raise BakePreflightError(
            cap.get("blocking_reason") or "Bake capability check failed",
            cap.get("blocking_code") or "BAKE_PREFLIGHT_FAILED",
        )

    is_self_bake = Path(high_path).resolve() == Path(low_path).resolve()
    low_sha_before = compute_file_sha256(low_path)
    high_sha_before = low_sha_before if is_self_bake else compute_file_sha256(high_path)

    if progress_callback:
        progress_callback(8, "preflight", "Source geometry and UVs verified")

    script_path = Path(__file__).resolve().parent / "blender_scripts" / "bake_cycles.py"
    bind_script = Path(__file__).resolve().parent / "bake_gltf_bind.mjs"
    use_bpy_wheel = importlib.util.find_spec("bpy") is not None

    if use_bpy_wheel:
        in_high, in_low = high_path, low_path
        cmd_prefix = [sys.executable, str(script_path)]
    else:
        blender_bin = find_blender_binary()
        if not blender_bin:
            raise BakePreflightError("Blender executable not found on host", "BLENDER_UNAVAILABLE")
        in_high, in_low = _ensure_obj_inputs(high_path, low_path, staging_dir)
        cmd_prefix = [blender_bin, "-b", "-noaudio", "--python", str(script_path), "--"]

    cfg_path = staging_dir / "_bake_config.json"
    with cfg_path.open("w", encoding="utf-8") as fh:
        json.dump(
            {
                "high_path": str(in_high),
                "low_path": str(in_low),
                "self_bake": is_self_bake,
                "staging_dir": str(staging_dir),
                **params,
            },
            fh,
            indent=2,
        )

    env = os.environ.copy()
    stderr_lines: List[str] = []
    cycles_result: Optional[Dict[str, Any]] = None

    proc = subprocess.Popen(
        [*cmd_prefix, "--config", str(cfg_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        env=env,
        preexec_fn=_set_pdeathsig if os.name == "posix" else None,
    )

    def _drain_stderr() -> None:
        if proc.stderr is None:
            return
        for line in proc.stderr:
            stderr_lines.append(line.rstrip())

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()

    try:
        assert proc.stdout is not None
        last_cancel_check = time.monotonic()
        # Non-blocking line polling via selector or timed readline with daemon reader
        stdout_lines: List[str] = []
        eof_event = threading.Event()

        def _read_stdout() -> None:
            nonlocal cycles_result
            try:
                for line in proc.stdout:
                    s = line.strip()
                    stdout_lines.append(s)
                    if s.startswith("BAKE_PROGRESS:") and progress_callback:
                        try:
                            payload = json.loads(s[len("BAKE_PROGRESS:") :])
                            progress_callback(
                                int(payload.get("progress", 25)),
                                str(payload.get("stage", "baking")),
                                str(payload.get("message", "Baking maps")),
                            )
                        except Exception:
                            pass
                    elif s.startswith("BAKE_RESULT:"):
                        try:
                            cycles_result = json.loads(s[len("BAKE_RESULT:") :])
                        except Exception:
                            pass
            finally:
                eof_event.set()

        out_thread = threading.Thread(target=_read_stdout, daemon=True)
        out_thread.start()

        while not eof_event.wait(timeout=0.25):
            now = time.monotonic()
            if cancel_checker is not None and (now - last_cancel_check) >= 0.8:
                last_cancel_check = now
                if cancel_checker():
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=2)
                    raise InterruptedError("Texture bake cancelled by user.")
            if (now - t0) > BAKE_TIMEOUT_SECONDS:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)
                raise TimeoutError(f"Blender Cycles bake exceeded {BAKE_TIMEOUT_SECONDS}s limit.")

        ret = proc.wait(timeout=5)
        err_thread.join(timeout=2)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=1)

    if ret != 0:
        tail = "\n".join(stderr_lines[-12:] or stdout_lines[-12:]).strip()
        if "LOW_POLY_NO_UV" in tail:
            raise BakePreflightError("Target low-poly mesh has no UV0 coordinates.", "LOW_POLY_NO_UV")
        raise BakePreflightError(
            f"Cycles bake failed (exit {ret}): {tail[-400:] or 'unknown Blender error'}",
            "BAKE_SUBPROCESS_ERROR",
        )

    manifest_file = staging_dir / "_cycles_manifest.json"
    if cycles_result is None and manifest_file.is_file():
        cycles_result = json.loads(manifest_file.read_text(encoding="utf-8"))
    if not cycles_result:
        raise BakePreflightError("Bake completed without producing manifest output.", "BAKE_SUBPROCESS_ERROR")

    if progress_callback:
        progress_callback(88, "packing_orm", "Packing ORM channels and assembling baked GLB")

    final_maps, normal_gl_temp, has_metallic, qa_warnings = _pack_orm_and_prepare_maps(
        cycles_result.get("outputs", {}),
        staging_dir,
        resolution=params["resolution"],
        normal_convention=params["normal_convention"],
        pack_orm=bool(params["maps"].get("orm_pack", True)),
    )

    # Bind maps & tangents into baked.glb
    base_glb = _ensure_glb_input(low_path, staging_dir)
    baked_glb = staging_dir / "baked.glb"
    bind_cfg = staging_dir / "_bind_config.json"
    with bind_cfg.open("w", encoding="utf-8") as fh:
        json.dump(
            {
                "base_glb": str(base_glb),
                "out_glb": str(baked_glb),
                "normal_png": final_maps.get("normal"),
                "normal_gl_png": str(normal_gl_temp) if normal_gl_temp else None,
                "orm_png": final_maps.get("orm"),
                "ao_png": final_maps.get("ao"),
                "base_color_png": final_maps.get("base_color"),
                "has_metallic": has_metallic,
            },
            fh,
            indent=2,
        )

    try:
        node_bin = resolve_node_binary()
    except LODPreflightError as exc:
        raise BakePreflightError(str(exc), "BAKE_SUBPROCESS_ERROR") from exc

    repo_root = str(Path(__file__).resolve().parents[2])
    bind_proc = subprocess.run(
        [node_bin, str(bind_script), "--config", str(bind_cfg)],
        cwd=repo_root,
        capture_output=True,
        text=True,
        timeout=60,
        preexec_fn=_set_pdeathsig if os.name == "posix" else None,
    )
    if bind_proc.returncode != 0 or not baked_glb.is_file():
        raise BakePreflightError(
            f"GLB texture binding failed: {(bind_proc.stderr or bind_proc.stdout)[-300:]}",
            "BAKE_QA_FAILED",
        )
    bind_summary = json.loads(bind_proc.stdout.strip().splitlines()[-1])

    # Verify source immutability before finalizing
    if compute_file_sha256(high_path) != high_sha_before or compute_file_sha256(low_path) != low_sha_before:
        raise BakePreflightError("Source mesh was modified during baking; aborting publication.", "SOURCE_MUTATED")

    ray_miss_pct = float(cycles_result.get("ray_miss_pct", 0.0))
    all_warnings = list(cap.get("warnings", [])) + qa_warnings
    if ray_miss_pct >= 99.9:
        raise BakePreflightError(
            "All bake rays missed the high-poly mesh. Verify mesh alignment and Cage Extrusion.",
            "BAKE_QA_FAILED",
        )
    if ray_miss_pct > 5.0:
        all_warnings.append(
            f"High ray-miss rate ({ray_miss_pct:.1f}%); increase Cage Extrusion or Max Ray Distance in Advanced Settings."
        )

    qa_status = "warn" if all_warnings else "pass"
    total_ms = int((time.monotonic() - t0) * 1000)

    qa_report = {
        "qa_status": qa_status,
        "ray_miss_pct": ray_miss_pct,
        "resolution": params["resolution"],
        "normal_convention": params["normal_convention"],
        "bit_depth_normal": params["bit_depth_normal"],
        "has_tangents": bool(bind_summary.get("has_tangents", False)),
        "textures_embedded": int(bind_summary.get("textures", 0)),
        "baked_glb_bytes": int(bind_summary.get("bytes", baked_glb.stat().st_size)),
        "elapsed_ms": total_ms,
        "cycles_elapsed_ms": int(cycles_result.get("elapsed_ms", total_ms)),
        "warnings": all_warnings,
    }
    bake_meta = {
        "method": "blender_bake",
        "bake_mode": "self" if is_self_bake else "high_to_low",
        "blender_version": cycles_result.get("blender_version", cap["blender_runtime"]),
        "high_asset_id": high_asset_id,
        "low_asset_id": low_asset_id,
        "high_sha256": high_sha_before,
        "low_sha256": low_sha_before,
        "settings": params,
        "maps": {k: Path(v).name for k, v in final_maps.items()},
        "baked_glb": "baked.glb",
        "thumb": "bake_thumb.png" if (staging_dir / "bake_thumb.png").is_file() else None,
        "world_diagonal_m": cycles_result.get("world_diagonal_m"),
        "cage_extrusion_m": cycles_result.get("cage_extrusion_m"),
        "max_ray_distance_m": cycles_result.get("max_ray_distance_m"),
    }

    (staging_dir / "qa.json").write_text(json.dumps(qa_report, indent=2), encoding="utf-8")
    (staging_dir / "bake.json").write_text(json.dumps(bake_meta, indent=2), encoding="utf-8")

    # Remove intermediate helper files so published bake/vNNN stays crystal clean
    for scratch_name in (
        "_bake_config.json",
        "_bind_config.json",
        "_cycles_manifest.json",
        "_low_base.glb",
        "_normal_gl_temp.png",
        "_high_fallback.obj",
        "_low_fallback.obj",
        "roughness.png",
        "metallic.png",
    ):
        scratch_p = staging_dir / scratch_name
        if scratch_p.is_file():
            scratch_p.unlink(missing_ok=True)

    return {
        "baked_glb": str(baked_glb),
        "maps": final_maps,
        "thumb": str(staging_dir / "bake_thumb.png") if (staging_dir / "bake_thumb.png").is_file() else None,
        "qa": qa_report,
        "metadata": bake_meta,
    }

"""Game Engine Export Profile packager (Unreal 5, Unity, Godot 4, Generic glTF)."""

from __future__ import annotations

import importlib.util
import json
import logging
import math
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import trimesh
from PIL import Image

from core.utils.file_utils import get_workspace_storage_manager
from services.bake_service import _set_pdeathsig, is_blender_bake_available
from services.lod_service import resolve_node_binary

logger = logging.getLogger(__name__)

_ENGINE_EXPORT_TIMEOUT_SECONDS = 180
_VALID_TEXTURE_RESOLUTIONS = ("original", "512", "1024", "2048", "4096")
_VALID_PIVOT_MODES = ("keep", "bottom_center")

ENGINE_PROFILES: Dict[str, Dict[str, Any]] = {
    "unreal_5": {
        "id": "unreal_5",
        "label": "Unreal Engine 5",
        "short_desc": "FBX + DX Normal",
        "default_container": "fbx",
        "supported_containers": ["fbx", "glb"],
        "axes_summary": "+Z Up · cm",
        "normal_summary": "DirectX (-Y)",
        "collision_summary": "UCX_/UBX_ external to LodGroup",
        "lod_summary": "SM_<Name> LodGroup + LOD0..N",
        "notes": [
            "Import SM_<Name>.fbx into Unreal Content Browser.",
            "Enable 'Import Mesh LODs' and DISABLE 'Auto Generate Collision' to preserve exact UCX_/UBX_ hulls.",
            "Import T_<Name>_ORM.png with sRGB UNCHECKED (Masks compression) and T_<Name>_N.png as Normalmap.",
        ],
    },
    "unity": {
        "id": "unity",
        "label": "Unity",
        "short_desc": "GLB / FBX",
        "default_container": "glb",
        "supported_containers": ["glb", "fbx"],
        "axes_summary": "+Y Up · m",
        "normal_summary": "OpenGL (+Y)",
        "collision_summary": "Sibling <Name>_Collision mesh",
        "lod_summary": "<Name>_LOD0..N parented",
        "notes": [
            "GLB mode targets Unity glTFast 6+ natively; FBX mode outputs MaskMap (R:Metal, G:AO, A:Smoothness) in Textures/.",
            "Collider geometry is placed in sibling <Name>_Collision so LODGroup rendering stays clean.",
        ],
    },
    "godot_4": {
        "id": "godot_4",
        "label": "Godot 4",
        "short_desc": "GLB Native",
        "default_container": "glb",
        "supported_containers": ["glb"],
        "axes_summary": "+Y Up · m",
        "normal_summary": "OpenGL (+Y)",
        "collision_summary": "-convcolonly StaticBody nodes",
        "lod_summary": "Suffix-free root (native HLOD)",
        "notes": [
            "Drop <Name>.glb directly into Godot 4 res:// — no _LOD0 suffix so meshes render cleanly.",
            "Nodes ending in -convcolonly automatically create StaticBody3D convex colliders cleanly without visible meshes.",
        ],
    },
    "generic_gltf": {
        "id": "generic_gltf",
        "label": "Generic glTF",
        "short_desc": "Standard PBR",
        "default_container": "glb",
        "supported_containers": ["glb"],
        "axes_summary": "+Y Up · m",
        "normal_summary": "OpenGL (+Y)",
        "collision_summary": "Separate collision/<Name>_Collision.glb",
        "lod_summary": "lods/<Name>_LOD1..N.glb",
        "notes": [
            "Standard glTF 2.0 PBR bundle compatible with Blender, Babylon.js, Three.js, and WebXR.",
        ],
    },
}


class EngineExportError(RuntimeError):
    def __init__(self, message: str, error_code: str = "ENGINE_EXPORT_FAILED") -> None:
        super().__init__(message)
        self.error_code = error_code


def sanitize_asset_name(raw_name: Optional[str], fallback: str = "MeshAsset") -> str:
    candidate = re.sub(r"[^A-Za-z0-9_-]+", "_", str(raw_name or "").strip()).strip("_")
    if not candidate:
        candidate = fallback
    return candidate[:64]


def get_export_profiles_metadata() -> Dict[str, Any]:
    fbx_ok, fbx_runtime = is_blender_bake_available()
    bpy_wheel = importlib.util.find_spec("bpy") is not None
    fbx_supported = bool(bpy_wheel or fbx_ok)
    return {
        "profiles": list(ENGINE_PROFILES.values()),
        "fbx_supported": fbx_supported,
        "fbx_runtime": fbx_runtime,
        "texture_resolutions": list(_VALID_TEXTURE_RESOLUTIONS),
        "pivot_modes": [
            {"id": "keep", "label": "Keep Original Pivot"},
            {"id": "bottom_center", "label": "Bottom-Center (Ground)"},
        ],
    }


def discover_workspace_export_inventory(db: Any, workspace_id: str, source_asset_id: str) -> Dict[str, Any]:
    """Read authoritative SQLite workspace records for visual, baked, LOD, and collision assets."""
    ws = db.get_workspace(workspace_id)
    if not ws:
        raise EngineExportError("Workspace not found", "WORKSPACE_NOT_FOUND")

    ws_mgr = get_workspace_storage_manager()
    ws_dir = ws_mgr.get_workspace_dir(workspace_id)
    assets = db.list_workspace_assets(workspace_id)
    assets_by_id = {a.asset_id: a for a in assets}

    source_asset = assets_by_id.get(source_asset_id) or db.get_asset(source_asset_id)
    if (
        not source_asset
        or source_asset.workspace_id != workspace_id
        or source_asset.file_type != "mesh"
        or not source_asset.is_retained
        or source_asset.status not in (None, "available")
    ):
        raise EngineExportError("Source mesh asset not found in workspace", "SOURCE_NOT_FOUND")
    if (source_asset.asset_type or "") == "collision_glb":
        raise EngineExportError("Collision hulls cannot be exported as primary visual mesh", "INVALID_SOURCE")

    def _resolve_file(rel: Optional[str]) -> Optional[Path]:
        if not rel:
            return None
        try:
            p = ws_mgr.resolve_workspace_path(workspace_id, rel, strict=True)
            if p.is_file() and p.is_relative_to(ws_dir):
                return p
        except Exception:
            return None
        return None

    source_path = _resolve_file(source_asset.relative_path)
    if not source_path:
        raise EngineExportError("Persisted source mesh file is missing on disk", "SOURCE_FILE_MISSING")

    ops = sorted(db.list_workspace_operations(workspace_id), key=lambda o: o.created_at or 0, reverse=True)

    # Latest completed LOD chain matching source_asset_id
    lods: List[Dict[str, Any]] = []
    for op in ops:
        if op.operation_type not in {"lod", "mesh_lod"} or op.input_asset_id != source_asset_id:
            continue
        if op.execution_status != "completed" or op.persistence_status != "saved":
            continue
        res = json.loads(op.result_json or "{}")
        for lvl in res.get("levels") or []:
            lvl_asset_id = lvl.get("asset_id")
            lvl_asset = assets_by_id.get(lvl_asset_id) if lvl_asset_id else None
            rel = lvl.get("relative_path") or (lvl_asset.relative_path if lvl_asset else None)
            p = _resolve_file(rel)
            if p:
                raw_lvl = str(lvl.get("level") or (len(lods) + 1)).strip().upper()
                lbl = raw_lvl if raw_lvl.startswith("LOD") else f"LOD{raw_lvl}"
                lods.append({"label": lbl, "path": p})
        if lods:
            break

    # Latest completed Collision for source_asset_id
    collision_glb: Optional[Path] = None
    collision_parts: List[str] = []
    for op in ops:
        if op.operation_type not in {"collision", "mesh_collision"} or op.input_asset_id != source_asset_id:
            continue
        if op.execution_status != "completed" or op.persistence_status != "saved":
            continue
        res = json.loads(op.result_json or "{}")
        c_asset = assets_by_id.get(res.get("asset_id") or "")
        p = _resolve_file(res.get("relative_mesh_path") or (c_asset.relative_path if c_asset else None))
        if p:
            collision_glb = p
            collision_parts = [str(part.get("shape_type") or "convex_hull") for part in (res.get("parts") or [])]
            break

    # Latest completed Bake matching source_asset_id (as either low_asset_id or high_asset_id)
    baked_glb: Optional[Path] = None
    baked_maps: Dict[str, Path] = {}
    baked_meta: Dict[str, Any] = {}
    for op in ops:
        if op.operation_type not in {"bake", "mesh_bake"}:
            continue
        if op.execution_status != "completed" or op.persistence_status != "saved":
            continue
        res = json.loads(op.result_json or "{}")
        if source_asset_id not in (op.input_asset_id, res.get("low_asset_id"), res.get("high_asset_id")):
            continue
        b_asset = assets_by_id.get(res.get("asset_id") or "")
        bp = _resolve_file(res.get("relative_mesh_path") or (b_asset.relative_path if b_asset else None))
        if bp:
            baked_glb = bp
            baked_meta = res.get("settings") or {}
            for k, rel in (res.get("maps") or {}).items():
                mp = _resolve_file(rel)
                if mp:
                    baked_maps[k] = mp
            break

    return {
        "workspace_id": workspace_id,
        "source_asset": source_asset,
        "source_path": source_path,
        "lods": lods,
        "collision_glb": collision_glb,
        "collision_parts": collision_parts,
        "baked_glb": baked_glb,
        "baked_maps": baked_maps,
        "baked_settings": baked_meta,
    }


def _compute_mesh_bounds_and_transform(
    primary_mesh_path: Path,
    *,
    pivot_mode: str,
    target_height_m: Optional[float],
) -> Tuple[List[float], float]:
    """Compute unified ephemeral (delta, scale) in glTF +Y-up coordinates from visual LOD0 bounds."""
    if pivot_mode == "keep" and target_height_m is None:
        return [0.0, 0.0, 0.0], 1.0

    loaded = trimesh.load(str(primary_mesh_path), force="scene", process=False)
    scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
    bounds = scene.bounds
    if bounds is None or not np.all(np.isfinite(bounds)):
        return [0.0, 0.0, 0.0], 1.0

    bmin = bounds[0]
    bmax = bounds[1]
    delta = [0.0, 0.0, 0.0]
    if pivot_mode == "bottom_center":
        delta = [
            float(-0.5 * (bmin[0] + bmax[0])),
            float(-bmin[1]),
            float(-0.5 * (bmin[2] + bmax[2])),
        ]

    scale = 1.0
    if target_height_m is not None:
        height = float(max(bmax[1] - bmin[1], 1e-6))
        scale = float(target_height_m / height)
    return delta, scale


def _resize_png_if_needed(src: Path, dst: Path, max_res: Optional[int], *, flip_green: bool = False) -> Path:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        out_im = im.convert("RGB") if flip_green or im.mode not in ("RGB", "RGBA", "L") else im.copy()
        if max_res and (out_im.width > max_res or out_im.height > max_res):
            out_im = out_im.resize((max_res, max_res), Image.Resampling.LANCZOS)
        if flip_green:
            arr = np.asarray(out_im.convert("RGB"), dtype=np.uint8).copy()
            arr[:, :, 1] = 255 - arr[:, :, 1]
            out_im = Image.fromarray(arr, mode="RGB")
        out_im.save(dst, format="PNG")
    return dst


def _build_unity_mask_map(orm_path: Path, dst: Path, max_res: Optional[int]) -> Path:
    """Build Unity URP/HDRP MaskMap PNG: R=Metallic, G=AO, B=0, A=Smoothness (1-Roughness)."""
    with Image.open(orm_path) as im:
        rgb = im.convert("RGB")
        if max_res and (rgb.width > max_res or rgb.height > max_res):
            rgb = rgb.resize((max_res, max_res), Image.Resampling.LANCZOS)
        arr = np.asarray(rgb, dtype=np.uint8)
        ao = arr[:, :, 0]
        rough = arr[:, :, 1]
        metal = arr[:, :, 2]
        smooth = 255 - rough
        zero_b = np.zeros_like(ao)
        rgba = np.stack([metal, ao, zero_b, smooth], axis=-1)
        dst.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(rgba, mode="RGBA").save(dst, format="PNG")
    return dst


def _ensure_glb_file(mesh_path: Path, scratch_dir: Path, name: str) -> Path:
    if mesh_path.suffix.lower() in (".glb", ".gltf"):
        return mesh_path
    loaded = trimesh.load(str(mesh_path), force="scene", process=False)
    scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
    out = scratch_dir / f"{name}.glb"
    scene.export(str(out), file_type="glb")
    return out


def _run_node_packager(cfg: Dict[str, Any]) -> Dict[str, Any]:
    node_bin = resolve_node_binary()
    script_path = Path(__file__).resolve().parent / "engine_gltf_package.mjs"
    repo_root = str(Path(__file__).resolve().parents[2])
    cfg_path = Path(cfg["_cfg_path"])
    cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")

    proc = subprocess.run(
        [node_bin, str(script_path), "--config", str(cfg_path)],
        cwd=repo_root,
        capture_output=True,
        text=True,
        timeout=_ENGINE_EXPORT_TIMEOUT_SECONDS,
        preexec_fn=_set_pdeathsig if os.name == "posix" else None,
    )
    if proc.returncode != 0:
        raise EngineExportError(
            f"glTF engine packager failed: {(proc.stderr or proc.stdout)[-300:]}",
            "GLTF_PACK_ERROR",
        )
    return json.loads(proc.stdout.strip().splitlines()[-1])


def _run_fbx_packager(cfg: Dict[str, Any]) -> Dict[str, Any]:
    script_path = Path(__file__).resolve().parent / "blender_scripts" / "export_engine_fbx.py"
    cfg_path = Path(cfg["_cfg_path"])
    cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")

    if importlib.util.find_spec("bpy") is not None:
        cmd = [sys.executable, str(script_path), "--config", str(cfg_path)]
    else:
        raise EngineExportError(
            "FBX engine packaging requires bpy Python runtime in backend environment.",
            "FBX_RUNTIME_UNAVAILABLE",
        )

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=_ENGINE_EXPORT_TIMEOUT_SECONDS,
        preexec_fn=_set_pdeathsig if os.name == "posix" else None,
    )
    if proc.returncode != 0:
        raise EngineExportError(
            f"FBX engine export failed: {(proc.stderr or proc.stdout)[-350:]}",
            "FBX_PACK_ERROR",
        )
    return json.loads(proc.stdout.strip().splitlines()[-1])


def build_engine_export_package(
    db: Any,
    *,
    workspace_id: str,
    source_asset_id: str,
    engine_profile: str,
    container_format: str = "auto",
    include_lods: bool = True,
    include_collision: bool = True,
    include_baked_maps: bool = True,
    pivot_mode: str = "keep",
    target_height_m: Optional[float] = None,
    texture_resolution: str = "original",
    pack_orm: bool = True,
    normal_convention: str = "auto",
    asset_name: Optional[str] = None,
    scratch_root: Optional[Path] = None,
) -> Tuple[Path, Path, str]:
    """Assemble verified engine-specific .zip bundle and return (zip_path, cleanup_dir, download_filename)."""
    if engine_profile not in ENGINE_PROFILES:
        raise EngineExportError(f"Unsupported engine profile: {engine_profile}", "INVALID_PROFILE")
    if pivot_mode not in _VALID_PIVOT_MODES:
        raise EngineExportError(f"Unsupported pivot mode: {pivot_mode}", "INVALID_PARAM")
    if str(texture_resolution) not in _VALID_TEXTURE_RESOLUTIONS:
        raise EngineExportError(f"Invalid texture resolution cap: {texture_resolution}", "INVALID_PARAM")
    if target_height_m is not None:
        if not math.isfinite(target_height_m) or target_height_m < 0.05 or target_height_m > 200.0:
            raise EngineExportError("target_height_m must be between 0.05 and 200.0 meters", "INVALID_PARAM")

    profile_meta = ENGINE_PROFILES[engine_profile]
    chosen_container = profile_meta["default_container"] if container_format == "auto" else str(container_format).lower()
    if chosen_container not in profile_meta["supported_containers"]:
        raise EngineExportError(
            f"Container '{chosen_container}' is not supported for {profile_meta['label']}",
            "INVALID_CONTAINER",
        )

    inv = discover_workspace_export_inventory(db, workspace_id, source_asset_id)
    src_asset = inv["source_asset"]
    clean_name = sanitize_asset_name(
        asset_name,
        fallback=sanitize_asset_name(Path(src_asset.original_filename or "MeshAsset").stem),
    )

    tmp_root = Path(tempfile.mkdtemp(prefix="engine_exp_", dir=str(scratch_root) if scratch_root else None))
    work_dir = tmp_root / "scratch"
    work_dir.mkdir(parents=True, exist_ok=True)
    bundle_folder_name = f"{clean_name}_{engine_profile}"
    pkg_dir = tmp_root / bundle_folder_name
    pkg_dir.mkdir(parents=True, exist_ok=True)

    # Choose base visual mesh (prefer baked GLB when requested and present!)
    raw_visual = inv["baked_glb"] if (include_baked_maps and inv["baked_glb"]) else inv["source_path"]
    visual_glb = _ensure_glb_file(raw_visual, work_dir, "visual_src")

    max_tex_px = None if str(texture_resolution) == "original" else int(texture_resolution)
    delta, scale = _compute_mesh_bounds_and_transform(
        visual_glb,
        pivot_mode=pivot_mode,
        target_height_m=target_height_m,
    )

    # Prepare normalized/capped textures for package Textures/ + glTF overrides
    baked_maps = inv["baked_maps"] if include_baked_maps else {}
    src_normal_conv = str(inv.get("baked_settings", {}).get("normal_convention", "opengl")).lower()
    target_normal_conv = (
        ("directx" if engine_profile == "unreal_5" else "opengl")
        if normal_convention == "auto"
        else str(normal_convention).lower()
    )

    exported_textures: List[str] = []
    gltf_tex_overrides: Dict[str, str] = {}
    tex_out_dir = pkg_dir / "Textures"

    if baked_maps:
        norm_p = baked_maps.get("normal")
        if norm_p:
            # For GLB containers glTF 2.0 spec requires OpenGL +Y; UE5 FBX expects DirectX -Y
            want_flip_file = (src_normal_conv == "opengl" and target_normal_conv == "directx") or (
                src_normal_conv == "directx" and target_normal_conv == "opengl"
            )
            dst_norm = tex_out_dir / f"T_{clean_name}_N.png"
            _resize_png_if_needed(norm_p, dst_norm, max_tex_px, flip_green=want_flip_file)
            exported_textures.append(f"Textures/{dst_norm.name}")

            # OpenGL copy for GLB embedding if texture cap or DX->GL conversion needed
            gl_override = work_dir / "_tex_normal_gl.png"
            _resize_png_if_needed(norm_p, gl_override, max_tex_px, flip_green=(src_normal_conv == "directx"))
            gltf_tex_overrides["normal"] = str(gl_override)

        orm_p = baked_maps.get("orm")
        if orm_p and pack_orm:
            dst_orm = tex_out_dir / f"T_{clean_name}_ORM.png"
            _resize_png_if_needed(orm_p, dst_orm, max_tex_px)
            exported_textures.append(f"Textures/{dst_orm.name}")
            gltf_tex_overrides["orm"] = str(dst_orm)

            if engine_profile == "unity" and chosen_container == "fbx":
                dst_mask = tex_out_dir / f"T_{clean_name}_MaskMap.png"
                _build_unity_mask_map(orm_p, dst_mask, max_tex_px)
                exported_textures.append(f"Textures/{dst_mask.name}")

        for key, suffix in (("ao", "AO"), ("curvature", "Curv"), ("base_color", "BC")):
            mp = baked_maps.get(key)
            if mp:
                dst_m = tex_out_dir / f"T_{clean_name}_{suffix}.png"
                _resize_png_if_needed(mp, dst_m, max_tex_px)
                exported_textures.append(f"Textures/{dst_m.name}")
                gltf_tex_overrides[key] = str(dst_m)

    # Prepare normalized LOD list
    lod_entries = inv["lods"] if include_lods else []
    extra_lods_for_node: List[Dict[str, str]] = []
    for idx, lod in enumerate(lod_entries):
        lbl = f"LOD{idx + 1}"
        out_sub = (
            pkg_dir / "extra_lods" / f"{clean_name}_{lbl}.glb"
            if engine_profile == "godot_4"
            else pkg_dir / "lods" / f"{clean_name}_{lbl}.glb"
        )
        if chosen_container == "glb" and engine_profile in ("godot_4", "generic_gltf"):
            out_sub.parent.mkdir(parents=True, exist_ok=True)
        extra_lods_for_node.append(
            {"label": lbl, "path": str(_ensure_glb_file(lod["path"], work_dir, lbl)), "out_path": str(out_sub)}
        )

    col_glb = (
        _ensure_glb_file(inv["collision_glb"], work_dir, "col_src")
        if (include_collision and inv["collision_glb"])
        else None
    )

    exported_files: List[str] = []

    if chosen_container == "fbx":
        # Transform visual, LODs, and collision identically in +Y meters first, then import to Blender FBX
        norm_lods: List[Dict[str, str]] = []
        vis_norm = work_dir / "norm_lod0.glb"
        _run_node_packager(
            {
                "_cfg_path": str(work_dir / "cfg_norm_0.json"),
                "mode": "transform_only",
                "src_glb": str(visual_glb),
                "out_glb": str(vis_norm),
                "delta": delta,
                "scale": scale,
                "asset_name": clean_name,
                "texture_overrides": gltf_tex_overrides,
            }
        )
        norm_lods.append({"label": "LOD0", "path": str(vis_norm)})

        for idx, lod in enumerate(extra_lods_for_node):
            lod_norm = work_dir / f"norm_lod{idx + 1}.glb"
            _run_node_packager(
                {
                    "_cfg_path": str(work_dir / f"cfg_norm_{idx + 1}.json"),
                    "mode": "transform_only",
                    "src_glb": lod["path"],
                    "out_glb": str(lod_norm),
                    "delta": delta,
                    "scale": scale,
                    "asset_name": clean_name,
                    "texture_overrides": gltf_tex_overrides,
                }
            )
            norm_lods.append({"label": lod["label"], "path": str(lod_norm)})

        col_norm = None
        if col_glb:
            col_norm = work_dir / "norm_col.glb"
            _run_node_packager(
                {
                    "_cfg_path": str(work_dir / "cfg_norm_col.json"),
                    "mode": "transform_only",
                    "src_glb": str(col_glb),
                    "out_glb": str(col_norm),
                    "delta": delta,
                    "scale": scale,
                    "asset_name": clean_name,
                }
            )

        out_fbx = pkg_dir / (f"SM_{clean_name}.fbx" if engine_profile == "unreal_5" else f"{clean_name}.fbx")
        out_col_fbx = (pkg_dir / f"{clean_name}_Collision.fbx") if (engine_profile == "unity" and col_norm) else None
        fbx_res = _run_fbx_packager(
            {
                "_cfg_path": str(work_dir / "cfg_fbx.json"),
                "engine_profile": engine_profile,
                "asset_name": clean_name,
                "lods": norm_lods,
                "collision_glb": str(col_norm) if col_norm else None,
                "collision_shapes": inv["collision_parts"],
                "out_fbx": str(out_fbx),
                "out_collision_fbx": str(out_col_fbx) if out_col_fbx else None,
            }
        )
        if not out_fbx.is_file() or out_fbx.read_bytes()[:18] != b"Kaydara FBX Binary":
            raise EngineExportError("FBX output failed binary header validation", "FBX_VERIFY_FAILED")
        exported_files.append(out_fbx.relative_to(pkg_dir).as_posix())
        if out_col_fbx and out_col_fbx.is_file():
            exported_files.append(out_col_fbx.relative_to(pkg_dir).as_posix())
        _ = fbx_res
    else:
        # GLB packaging via @gltf-transform (godot_4, unity glb, generic_gltf, unreal_5 glb Interchange)
        out_visual = pkg_dir / (f"SM_{clean_name}.glb" if engine_profile == "unreal_5" else f"{clean_name}.glb")
        out_col = (
            pkg_dir / "collision" / f"{clean_name}_Collision.glb"
            if engine_profile == "generic_gltf" and col_glb
            else (pkg_dir / f"{clean_name}_Collision.glb" if engine_profile in ("unity", "unreal_5") and col_glb else None)
        )
        if out_col:
            out_col.parent.mkdir(parents=True, exist_ok=True)

        pack_res = _run_node_packager(
            {
                "_cfg_path": str(work_dir / "cfg_gltf_pkg.json"),
                "engine_profile": engine_profile,
                "container_format": chosen_container,
                "asset_name": clean_name,
                "visual_glb": str(visual_glb),
                "extra_lods": extra_lods_for_node,
                "collision_glb": str(col_glb) if col_glb else None,
                "out_visual_glb": str(out_visual),
                "out_collision_glb": str(out_col) if out_col else None,
                "delta": delta,
                "scale": scale,
                "texture_overrides": gltf_tex_overrides,
            }
        )
        for produced in pack_res.get("outputs") or []:
            p = Path(produced)
            if not p.is_file() or p.read_bytes()[:4] != b"glTF":
                raise EngineExportError(f"Generated GLB failed header verification: {p.name}", "GLTF_VERIFY_FAILED")
            exported_files.append(p.relative_to(pkg_dir).as_posix())

    # Manifest & Engine Import Notes
    manifest = {
        "schema_version": 1,
        "workspace_id": workspace_id,
        "source_asset_id": source_asset_id,
        "asset_name": clean_name,
        "engine_profile": engine_profile,
        "container_format": chosen_container,
        "pivot_mode": pivot_mode,
        "target_height_m": target_height_m,
        "texture_resolution": texture_resolution,
        "normal_convention": target_normal_conv,
        "pack_orm": pack_orm,
        "included_lods": len(extra_lods_for_node),
        "included_collision_parts": len(inv["collision_parts"]) if col_glb else 0,
        "meshes": exported_files,
        "textures": exported_textures,
    }
    (pkg_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    notes_lines = [
        f"ForMesh3D Export Package — {profile_meta['label']} ({chosen_container.upper()})",
        f"Asset Name: {clean_name}",
        f"Axes & Units: {profile_meta['axes_summary']} | Normal Space: {target_normal_conv.upper()}",
        f"LODs Included: {len(extra_lods_for_node)} extra level(s) | Colliders: {len(inv['collision_parts']) if col_glb else 0}",
        "",
        "Recommended Engine Import Settings:",
        *[f"  - {line}" for line in profile_meta["notes"]],
    ]
    (pkg_dir / "IMPORT_NOTES.txt").write_text("\n".join(notes_lines) + "\n", encoding="utf-8")

    zip_filename = f"{bundle_folder_name}.zip"
    zip_path = tmp_root / zip_filename
    pkg_resolved = pkg_dir.resolve()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(pkg_dir.rglob("*")):
            if file_path.is_symlink() or not file_path.is_file():
                continue
            resolved = file_path.resolve()
            if not resolved.is_relative_to(pkg_resolved):
                continue
            rel_entry = resolved.relative_to(tmp_root).as_posix()
            if any(part.startswith(".") or part == ".." for part in Path(rel_entry).parts):
                continue
            zf.write(resolved, arcname=rel_entry)

    return zip_path, tmp_root, zip_filename

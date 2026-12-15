"""Headless Blender Cycles high-to-low texture baking worker.

Invoked in a child process (via ``python -m ...`` when ``bpy`` wheel is available,
or ``blender -b --python bake_cycles.py -- --config <json>``) so C/Cycles allocations
stay completely isolated from the FastAPI/worker process.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


def _emit_progress(progress: int, stage: str, message: str) -> None:
    print(f"BAKE_PROGRESS:{json.dumps({'progress': progress, 'stage': stage, 'message': message})}", flush=True)


def _import_mesh(filepath: Path) -> List[Any]:
    import bpy

    before = set(bpy.data.objects.keys())
    ext = filepath.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(filepath))
    elif ext == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=str(filepath))
        else:
            bpy.ops.import_scene.obj(filepath=str(filepath))
    elif ext == ".ply":
        if hasattr(bpy.ops.wm, "ply_import"):
            bpy.ops.wm.ply_import(filepath=str(filepath))
        else:
            bpy.ops.import_mesh.ply(filepath=str(filepath))
    elif ext == ".stl":
        if hasattr(bpy.ops.wm, "stl_import"):
            bpy.ops.wm.stl_import(filepath=str(filepath))
        else:
            bpy.ops.import_mesh.stl(filepath=str(filepath))
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(filepath))
    else:
        raise ValueError(f"Unsupported mesh extension for Blender bake: {ext}")

    imported = [
        bpy.data.objects[name]
        for name in bpy.data.objects.keys()
        if name not in before and bpy.data.objects[name].type == "MESH"
    ]
    if not imported:
        raise RuntimeError(f"No mesh geometry found in {filepath.name}")
    return imported


def _apply_transforms(objs: List[Any]) -> None:
    import bpy

    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    if objs:
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def _join_objects(objs: List[Any], name: str) -> Any:
    import bpy

    if len(objs) == 1:
        objs[0].name = name
        return objs[0]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


def _world_bbox(objs: List[Any]) -> Tuple[List[float], List[float], float]:
    from mathutils import Vector

    mins = [float("inf"), float("inf"), float("inf")]
    maxs = [float("-inf"), float("-inf"), float("-inf")]
    for obj in objs:
        for corner in obj.bound_box:
            pt = obj.matrix_world @ Vector(corner)
            for idx in range(3):
                mins[idx] = min(mins[idx], float(pt[idx]))
                maxs[idx] = max(maxs[idx], float(pt[idx]))
    dx = maxs[0] - mins[0]
    dy = maxs[1] - mins[1]
    dz = maxs[2] - mins[2]
    diag = math.sqrt(dx * dx + dy * dy + dz * dz)
    return mins, maxs, max(diag, 1e-4)


def _save_image_file(img: Any, out_path: Path, *, is_data: bool, bit_depth: int = 8) -> None:
    import bpy

    scene = bpy.context.scene
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "16" if bit_depth == 16 else "8"

    scene.display_settings.display_device = "sRGB"
    if is_data:
        scene.view_settings.view_transform = "Raw"
    else:
        scene.view_settings.view_transform = "Standard"

    img.save_render(str(out_path), scene=scene)


def _create_target_image(name: str, res: int, *, is_data: bool, float_buffer: bool = False) -> Any:
    import bpy

    img = bpy.data.images.new(name=name, width=res, height=res, alpha=True, float_buffer=float_buffer)
    img.colorspace_settings.name = "Non-Color" if is_data else "sRGB"
    return img


def _set_active_bake_image(mat: Any, img: Any) -> Any:
    nodes = mat.node_tree.nodes
    tex_node = nodes.get("__BakeTargetImage")
    if tex_node is None:
        tex_node = nodes.new("ShaderNodeTexImage")
        tex_node.name = "__BakeTargetImage"
    tex_node.image = img
    nodes.active = tex_node
    return tex_node


def _snapshot_materials(objs: List[Any]) -> Dict[str, List[Any]]:
    return {obj.name: list(obj.data.materials) for obj in objs}


def _restore_materials(objs: List[Any], snapshot: Dict[str, List[Any]]) -> None:
    for obj in objs:
        mats = snapshot.get(obj.name, [])
        obj.data.materials.clear()
        for mat in mats:
            obj.data.materials.append(mat)


def _build_flat_emit_material(name: str, color: Tuple[float, float, float, float]) -> Any:
    import bpy

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    emit = nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = color
    emit.inputs["Strength"].default_value = 1.0
    links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def _build_curvature_material(contrast: float) -> Any:
    import bpy

    mat = bpy.data.materials.new(name="__BakeCurvature")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    geom = nodes.new("ShaderNodeNewGeometry")
    map_range = nodes.new("ShaderNodeMapRange")
    emit = nodes.new("ShaderNodeEmission")

    half_span = 0.5 / max(contrast, 0.1)
    map_range.clamp = True
    map_range.inputs["From Min"].default_value = max(0.0, 0.5 - half_span)
    map_range.inputs["From Max"].default_value = min(1.0, 0.5 + half_span)
    map_range.inputs["To Min"].default_value = 0.0
    map_range.inputs["To Max"].default_value = 1.0

    links.new(geom.outputs["Pointiness"], map_range.inputs["Value"])
    links.new(map_range.outputs["Result"], emit.inputs["Color"])
    links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def _find_principled(mat: Any) -> Optional[Any]:
    if not mat or not mat.use_nodes or not mat.node_tree:
        return None
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def _build_channel_emit_override(orig_mat: Optional[Any], obj: Any, socket_name: str, default_scalar: float) -> Any:
    """Create a cloned material that emits the requested Principled BSDF socket (Base Color / Roughness / Metallic)."""
    import bpy

    if orig_mat is not None and orig_mat.use_nodes and orig_mat.node_tree:
        cloned = orig_mat.copy()
        cloned.name = f"__EmitClone_{socket_name}_{orig_mat.name}"
        nodes = cloned.node_tree.nodes
        links = cloned.node_tree.links
        bsdf = _find_principled(cloned)
        out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
        if out is None:
            out = nodes.new("ShaderNodeOutputMaterial")
        emit = nodes.new("ShaderNodeEmission")
        emit.inputs["Strength"].default_value = 1.0

        sock = bsdf.inputs.get(socket_name) if bsdf is not None else None
        if sock is not None and sock.is_linked:
            src_socket = sock.links[0].from_socket
            links.new(src_socket, emit.inputs["Color"])
        elif sock is not None:
            val = sock.default_value
            if isinstance(val, (float, int)):
                c = float(val)
                emit.inputs["Color"].default_value = (c, c, c, 1.0)
            else:
                emit.inputs["Color"].default_value = tuple(float(v) for v in val[:3]) + (1.0,)
        elif socket_name == "Base Color" and obj.data.color_attributes:
            vcol = nodes.new("ShaderNodeVertexColor")
            vcol.layer_name = obj.data.color_attributes[0].name
            links.new(vcol.outputs["Color"], emit.inputs["Color"])
        else:
            emit.inputs["Color"].default_value = (default_scalar, default_scalar, default_scalar, 1.0)

        for link in list(out.inputs["Surface"].links):
            links.remove(link)
        links.new(emit.outputs["Emission"], out.inputs["Surface"])
        return cloned

    # No material tree: check vertex colors for Base Color, else neutral scalar
    if socket_name == "Base Color" and obj.data.color_attributes:
        mat = bpy.data.materials.new(name=f"__EmitVCol_{obj.name}")
        mat.use_nodes = True
        nodes = mat.node_tree.nodes
        links = mat.node_tree.links
        nodes.clear()
        out = nodes.new("ShaderNodeOutputMaterial")
        emit = nodes.new("ShaderNodeEmission")
        vcol = nodes.new("ShaderNodeVertexColor")
        vcol.layer_name = obj.data.color_attributes[0].name
        links.new(vcol.outputs["Color"], emit.inputs["Color"])
        links.new(emit.outputs["Emission"], out.inputs["Surface"])
        return mat

    return _build_flat_emit_material(
        f"__EmitDefault_{socket_name}",
        (default_scalar, default_scalar, default_scalar, 1.0),
    )


def _high_has_channel(
    high_objs: List[Any],
    socket_name: str,
    mats_override: Optional[Dict[str, List[Any]]] = None,
) -> bool:
    for obj in high_objs:
        if socket_name == "Base Color" and obj.data.color_attributes:
            return True
        mats = mats_override.get(obj.name, list(obj.data.materials)) if mats_override is not None else obj.data.materials
        for mat in mats:
            bsdf = _find_principled(mat)
            if bsdf is None:
                continue
            sock = bsdf.inputs.get(socket_name)
            if sock is None:
                continue
            if sock.is_linked:
                return True
            if socket_name in ("Roughness", "Metallic"):
                default_val = float(sock.default_value)
                if socket_name == "Roughness" and abs(default_val - 0.5) > 0.01:
                    return True
                if socket_name == "Metallic" and default_val > 0.01:
                    return True
            if socket_name == "Base Color":
                return True
    return False


def _compute_ray_miss_pct(high_objs: List[Any], low_obj: Any, low_mat: Any, cage_m: float, max_ray_m: float) -> float:
    import bpy
    import numpy as np

    probe_res = 256
    snap = _snapshot_materials(high_objs)
    low_snap = list(low_obj.data.materials)
    try:
        white_mat = _build_flat_emit_material("__BakeProbeWhite", (1.0, 1.0, 1.0, 1.0))
        for obj in high_objs:
            obj.data.materials.clear()
            obj.data.materials.append(white_mat)

        # Temporarily wire emit on low_mat so we can rasterize low UV mask cleanly
        low_emit = _build_flat_emit_material("__BakeLowUVMask", (1.0, 1.0, 1.0, 1.0))
        low_img = _create_target_image("__UVMaskProbe", probe_res, is_data=True)
        _set_active_bake_image(low_emit, low_img)
        low_obj.data.materials.clear()
        low_obj.data.materials.append(low_emit)

        scene = bpy.context.scene
        scene.cycles.samples = 1
        bpy.ops.object.select_all(action="DESELECT")
        low_obj.select_set(True)
        bpy.context.view_layer.objects.active = low_obj
        bpy.ops.object.bake(type="EMIT", use_selected_to_active=False, margin=0, use_clear=True)
        uv_mask = np.array(low_img.pixels[:], dtype=np.float32).reshape(probe_res, probe_res, 4)[:, :, 0] > 0.5

        hit_img = _create_target_image("__HitMaskProbe", probe_res, is_data=True)
        _set_active_bake_image(low_emit, hit_img)
        bpy.ops.object.select_all(action="DESELECT")
        for obj in high_objs:
            obj.select_set(True)
        low_obj.select_set(True)
        bpy.context.view_layer.objects.active = low_obj
        bpy.ops.object.bake(
            type="EMIT",
            use_selected_to_active=True,
            cage_extrusion=cage_m,
            max_ray_distance=max_ray_m,
            margin=0,
            use_clear=True,
        )
        hit_mask = np.array(hit_img.pixels[:], dtype=np.float32).reshape(probe_res, probe_res, 4)[:, :, 0] > 0.5

        uv_texels = int(uv_mask.sum())
        if uv_texels <= 0:
            return 100.0
        hits = int((uv_mask & hit_mask).sum())
        return round(max(0.0, min(100.0, 100.0 * (1.0 - (hits / float(uv_texels))))), 2)
    finally:
        _restore_materials(high_objs, snap)
        low_obj.data.materials.clear()
        for mat in low_snap:
            low_obj.data.materials.append(mat)


def run_bake(config: Dict[str, Any]) -> Dict[str, Any]:
    import bpy

    t0 = time.monotonic()
    high_path = Path(config["high_path"])
    low_path = Path(config["low_path"])
    self_bake = bool(config.get("self_bake") or high_path.resolve() == low_path.resolve())
    staging_dir = Path(config["staging_dir"])
    staging_dir.mkdir(parents=True, exist_ok=True)

    res = int(config["resolution"])
    maps = config["maps"]
    normal_convention = str(config.get("normal_convention", "opengl"))
    bit_depth_normal = int(config.get("bit_depth_normal", 8))
    cage_ratio = float(config.get("cage_extrusion", 0.02))
    max_ray_ratio = float(config.get("max_ray_distance", 0.08))
    ao_samples = int(config.get("ao_samples", 32))
    normal_samples = int(config.get("normal_samples", 4))
    ao_distance_ratio = float(config.get("ao_distance", 0.25))
    curvature_contrast = float(config.get("curvature_contrast", 1.5))
    margin_px = int(config.get("margin_px", 16))

    _emit_progress(
        12,
        "loading_meshes",
        "Importing target mesh into Blender Cycles (self-bake mode)"
        if self_bake
        else "Importing high-poly and low-poly meshes into Blender Cycles",
    )
    bpy.ops.wm.read_factory_settings(use_empty=True)

    low_objs = _import_mesh(low_path)
    _apply_transforms(low_objs)
    low_obj = _join_objects(low_objs, "LowTarget")
    if not low_obj.data.uv_layers:
        raise RuntimeError("LOW_POLY_NO_UV: Target low-poly mesh has no UV0 coordinates.")
    low_obj.data.uv_layers.active_index = 0

    if self_bake:
        high_objs: List[Any] = []
        source_objs = [low_obj]
        source_mats_snap = {low_obj.name: list(low_obj.data.materials)}
        _, _, diag = _world_bbox([low_obj])
    else:
        high_objs = _import_mesh(high_path)
        _apply_transforms(high_objs)
        source_objs = high_objs
        source_mats_snap = _snapshot_materials(high_objs)
        _, _, diag = _world_bbox(high_objs + [low_obj])

    cage_m = max(1e-4, cage_ratio * diag)
    max_ray_m = max(1e-4, max_ray_ratio * diag)
    ao_dist_m = max(1e-4, ao_distance_ratio * diag)

    # Configure Cycles CPU cleanly
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.025
    scene.cycles.adaptive_min_samples = 4
    scene.cycles.max_bounces = 1
    scene.cycles.diffuse_bounces = 0
    scene.cycles.glossy_bounces = 0
    scene.cycles.transmission_bounces = 0
    if hasattr(scene.cycles, "ao_bounces"):
        scene.cycles.ao_bounces = 1
    if hasattr(scene.cycles, "ao_bounces_render"):
        scene.cycles.ao_bounces_render = 1
    world = bpy.data.worlds.new("BakeWorld")
    scene.world = world
    world.light_settings.distance = ao_dist_m

    # Clean bake target material on low-poly
    low_mat = bpy.data.materials.new(name="__LowBakeTargetMat")
    low_mat.use_nodes = True
    low_obj.data.materials.clear()
    low_obj.data.materials.append(low_mat)

    def _select_pair() -> None:
        bpy.ops.object.select_all(action="DESELECT")
        if not self_bake:
            for obj in high_objs:
                obj.select_set(True)
        low_obj.select_set(True)
        bpy.context.view_layer.objects.active = low_obj

    def _bake_call(bake_type: str, **extra: Any) -> None:
        kwargs: Dict[str, Any] = {
            "type": bake_type,
            "use_selected_to_active": not self_bake,
            "margin": margin_px,
            "margin_type": "EXTEND",
            "use_clear": True,
        }
        if not self_bake:
            kwargs["cage_extrusion"] = cage_m
            kwargs["max_ray_distance"] = max_ray_m
        kwargs.update(extra)
        bpy.ops.object.bake(**kwargs)

    outputs: Dict[str, str] = {}

    if self_bake:
        _emit_progress(22, "probing_rays", "Validating UV0 coverage for self-bake")
        ray_miss_pct = 0.0
    else:
        _emit_progress(22, "probing_rays", "Measuring UV ray coverage and cage envelope")
        ray_miss_pct = _compute_ray_miss_pct(high_objs, low_obj, low_mat, cage_m, max_ray_m)

    if maps.get("normal", True):
        _emit_progress(35, "baking_normal", f"Baking {res}px tangent-space normal map ({normal_samples} samples)")
        norm_img = _create_target_image(
            "BakeNormal",
            res,
            is_data=True,
            float_buffer=(bit_depth_normal == 16),
        )
        _set_active_bake_image(low_mat, norm_img)
        scene.cycles.samples = max(1, normal_samples)
        scene.render.bake.normal_space = "TANGENT"
        scene.render.bake.normal_r = "POS_X"
        scene.render.bake.normal_g = "NEG_Y" if normal_convention == "directx" else "POS_Y"
        scene.render.bake.normal_b = "POS_Z"
        _select_pair()
        _bake_call("NORMAL", normal_space="TANGENT")
        normal_out = staging_dir / "normal.png"
        _save_image_file(norm_img, normal_out, is_data=True, bit_depth=bit_depth_normal)
        outputs["normal"] = str(normal_out)

    if maps.get("ao", True):
        _emit_progress(52, "baking_ao", f"Baking {res}px ambient occlusion map ({ao_samples} samples)")
        ao_img = _create_target_image("BakeAO", res, is_data=True)
        _set_active_bake_image(low_mat, ao_img)
        scene.cycles.samples = max(1, ao_samples)
        scene.world.light_settings.distance = ao_dist_m
        _select_pair()
        _bake_call("AO")
        ao_out = staging_dir / "ao.png"
        _save_image_file(ao_img, ao_out, is_data=True, bit_depth=8)
        outputs["ao"] = str(ao_out)

    if maps.get("curvature", True):
        _emit_progress(70, "baking_curvature", f"Baking {res}px geometry curvature map")
        active_snap = {low_obj.name: [low_mat]} if self_bake else _snapshot_materials(high_objs)
        curv_mat = _build_curvature_material(curvature_contrast)
        curv_img = _create_target_image("BakeCurvature", res, is_data=True)
        try:
            for obj in source_objs:
                obj.data.materials.clear()
                obj.data.materials.append(curv_mat)
            if self_bake:
                _set_active_bake_image(curv_mat, curv_img)
            else:
                _set_active_bake_image(low_mat, curv_img)
            scene.cycles.samples = 1
            _select_pair()
            _bake_call("EMIT")
            curv_out = staging_dir / "curvature.png"
            _save_image_file(curv_img, curv_out, is_data=True, bit_depth=8)
            outputs["curvature"] = str(curv_out)
        finally:
            _restore_materials(source_objs, active_snap)

    # Optional Base Color and Roughness / Metallic transfers for ORM
    transfer_channels: List[Tuple[str, str, bool, float]] = []
    if maps.get("base_color", False) and _high_has_channel(source_objs, "Base Color", source_mats_snap):
        transfer_channels.append(("base_color", "Base Color", False, 0.78))
    if maps.get("orm_pack", True):
        if _high_has_channel(source_objs, "Roughness", source_mats_snap):
            transfer_channels.append(("roughness", "Roughness", True, 0.72))
        if _high_has_channel(source_objs, "Metallic", source_mats_snap):
            transfer_channels.append(("metallic", "Metallic", True, 0.0))

    if transfer_channels:
        _emit_progress(82, "baking_pbr_channels", "Transferring source PBR channels")
        for key, sock_name, is_data, default_val in transfer_channels:
            active_snap = {low_obj.name: [low_mat]} if self_bake else _snapshot_materials(high_objs)
            temp_mats: List[Any] = []
            try:
                ch_img = _create_target_image(f"Bake_{key}", res, is_data=is_data)
                for obj in source_objs:
                    orig_mats = list(source_mats_snap.get(obj.name, []))
                    obj.data.materials.clear()
                    if not orig_mats:
                        cloned = _build_channel_emit_override(None, obj, sock_name, default_val)
                        if self_bake:
                            _set_active_bake_image(cloned, ch_img)
                        temp_mats.append(cloned)
                        obj.data.materials.append(cloned)
                    else:
                        for om in orig_mats:
                            cloned = _build_channel_emit_override(om, obj, sock_name, default_val)
                            if self_bake:
                                _set_active_bake_image(cloned, ch_img)
                            temp_mats.append(cloned)
                            obj.data.materials.append(cloned)

                if not self_bake:
                    _set_active_bake_image(low_mat, ch_img)
                scene.cycles.samples = 1
                _select_pair()
                _bake_call("EMIT")
                ch_out = staging_dir / f"{key}.png"
                _save_image_file(ch_img, ch_out, is_data=is_data, bit_depth=8)
                outputs[key] = str(ch_out)
            finally:
                _restore_materials(source_objs, active_snap)

    result = {
        "ok": True,
        "self_bake": self_bake,
        "blender_version": getattr(bpy.app, "version_string", "unknown"),
        "outputs": outputs,
        "ray_miss_pct": ray_miss_pct,
        "world_diagonal_m": round(diag, 4),
        "cage_extrusion_m": round(cage_m, 6),
        "max_ray_distance_m": round(max_ray_m, 6),
        "ao_distance_m": round(ao_dist_m, 6),
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
    }
    manifest_path = staging_dir / "_cycles_manifest.json"
    with manifest_path.open("w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=2)
    _emit_progress(86, "cycles_done", f"Cycles baking finished ({result['elapsed_ms']} ms)")
    return result


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    parser = argparse.ArgumentParser(description="Headless Cycles bake worker")
    parser.add_argument("--config", required=True, help="JSON bake config file path")
    args = parser.parse_args(argv)

    with open(args.config, "r", encoding="utf-8") as fh:
        cfg = json.load(fh)
    result = run_bake(cfg)
    print(f"BAKE_RESULT:{json.dumps(result)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

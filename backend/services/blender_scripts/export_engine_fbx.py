"""Blender FBX export worker for Unreal Engine 5 (LodGroup + UCX_/UBX_/USP_/UCP_) & Unity."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List


_SHAPE_TO_UE5_PREFIX = {
    "convex_hull": "UCX",
    "box": "UBX",
    "sphere": "USP",
    "capsule": "UCP",
}


def _import_glb_meshes(filepath: Path) -> List[Any]:
    import bpy

    before = set(bpy.data.objects.keys())
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    objs = [
        bpy.data.objects[name]
        for name in bpy.data.objects.keys()
        if name not in before and bpy.data.objects[name].type == "MESH"
    ]
    # Preserve world hierarchy transforms directly onto meshes so parent hierarchy re-parenting stays exact
    if objs:
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objs:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return objs


def _join_mesh_objects(objs: List[Any], name: str) -> Any:
    import bpy

    if len(objs) == 1:
        objs[0].name = name
        objs[0].parent = None
        return objs[0]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.parent = None
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


def _clear_empty_parents() -> None:
    import bpy

    for obj in list(bpy.data.objects):
        if obj.type == "EMPTY":
            bpy.data.objects.remove(obj, do_unlink=True)


def export_unreal_5(cfg: Dict[str, Any]) -> Dict[str, Any]:
    import bpy

    bpy.ops.wm.read_factory_settings(use_empty=True)
    asset_name = str(cfg["asset_name"])
    sm_name = f"SM_{asset_name}"

    lod_meshes: List[Any] = []
    for idx, lod_entry in enumerate(cfg["lods"]):
        imported = _import_glb_meshes(Path(lod_entry["path"]))
        if imported:
            joined = _join_mesh_objects(imported, f"{sm_name}_LOD{idx}")
            lod_meshes.append(joined)

    _clear_empty_parents()
    if not lod_meshes:
        raise RuntimeError("No visual mesh geometry loaded for Unreal 5 FBX export")

    lod_group = bpy.data.objects.new(sm_name, None)
    lod_group.empty_display_type = "PLAIN_AXES"
    lod_group["fbx_type"] = "LodGroup"
    bpy.context.collection.objects.link(lod_group)

    for mesh_obj in lod_meshes:
        mesh_obj.parent = lod_group

    # Place UE5 colliders strictly at TOP LEVEL alongside LodGroup (NEVER inside LodGroup!)
    col_names: List[str] = []
    col_glb = cfg.get("collision_glb")
    col_shapes = list(cfg.get("collision_shapes") or [])
    if col_glb and Path(col_glb).is_file():
        col_objs = _import_glb_meshes(Path(col_glb))
        for idx, col_obj in enumerate(col_objs):
            shape_hint = str(col_shapes[idx] if idx < len(col_shapes) else "convex_hull").lower()
            prefix = _SHAPE_TO_UE5_PREFIX.get(shape_hint, "UCX")
            cname = f"{prefix}_{sm_name}_{idx + 1:02d}"
            col_obj.parent = None
            col_obj.name = cname
            col_obj.data.materials.clear()
            col_names.append(cname)

    out_fbx = Path(cfg["out_fbx"])
    out_fbx.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.export_scene.fbx(
        filepath=str(out_fbx),
        use_selection=False,
        axis_forward="-Y",
        axis_up="Z",
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_NONE",
        mesh_smooth_type="FACE",
        use_custom_props=True,
        path_mode="AUTO",
        embed_textures=False,
    )
    return {
        "ok": True,
        "fbx_path": str(out_fbx),
        "lod_count": len(lod_meshes),
        "collider_names": col_names,
    }


def export_unity_fbx(cfg: Dict[str, Any]) -> Dict[str, Any]:
    import bpy

    bpy.ops.wm.read_factory_settings(use_empty=True)
    asset_name = str(cfg["asset_name"])

    lod_meshes: List[Any] = []
    for idx, lod_entry in enumerate(cfg["lods"]):
        imported = _import_glb_meshes(Path(lod_entry["path"]))
        if imported:
            joined = _join_mesh_objects(imported, f"{asset_name}_LOD{idx}")
            lod_meshes.append(joined)

    _clear_empty_parents()
    if not lod_meshes:
        raise RuntimeError("No visual mesh geometry loaded for Unity FBX export")

    root_empty = bpy.data.objects.new(asset_name, None)
    root_empty.empty_display_type = "PLAIN_AXES"
    bpy.context.collection.objects.link(root_empty)
    for mesh_obj in lod_meshes:
        mesh_obj.parent = root_empty

    out_fbx = Path(cfg["out_fbx"])
    out_fbx.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.fbx(
        filepath=str(out_fbx),
        use_selection=False,
        axis_forward="Z",
        axis_up="Y",
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_ALL",
        mesh_smooth_type="FACE",
        path_mode="AUTO",
        embed_textures=False,
    )

    col_fbx_written = None
    col_glb = cfg.get("collision_glb")
    out_col_fbx = cfg.get("out_collision_fbx")
    if col_glb and out_col_fbx and Path(col_glb).is_file():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        col_objs = _import_glb_meshes(Path(col_glb))
        _clear_empty_parents()
        for idx, col_obj in enumerate(col_objs):
            col_obj.parent = None
            col_obj.name = f"{asset_name}_Col_{idx + 1:02d}"
            col_obj.data.materials.clear()
        col_out = Path(out_col_fbx)
        col_out.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.fbx(
            filepath=str(col_out),
            use_selection=False,
            axis_forward="Z",
            axis_up="Y",
            global_scale=1.0,
            apply_unit_scale=True,
            apply_scale_options="FBX_SCALE_ALL",
            mesh_smooth_type="FACE",
            path_mode="AUTO",
            embed_textures=False,
        )
        col_fbx_written = str(col_out)

    return {
        "ok": True,
        "fbx_path": str(out_fbx),
        "collision_fbx_path": col_fbx_written,
        "lod_count": len(lod_meshes),
    }


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    parser = argparse.ArgumentParser(description="Headless engine FBX packager")
    parser.add_argument("--config", required=True)
    args = parser.parse_args(argv)
    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))

    profile = cfg.get("engine_profile")
    if profile == "unreal_5":
        res = export_unreal_5(cfg)
    elif profile == "unity":
        res = export_unity_fbx(cfg)
    else:
        raise ValueError(f"Unsupported FBX engine profile: {profile}")

    print(json.dumps(res), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

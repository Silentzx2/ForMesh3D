# Web Research & Authoritative Technical Contracts\n\n> Implementation status: research and stack decisions in this record informed the shipped `v2.0.1` bake and engine-export implementation. Current source and manifests are authoritative.

**Research Date:** 2026-12-15  
Every technical detail below was verified against official documentation and tested against the live installed runtime (`Blender 4.0.2`, `glTF-Transform 4.5.1`).

---

## 1. High-to-Low Baking in Blender 4.0.2 (`bpy` / Cycles)

Verified directly in `/usr/bin/blender` (`4.0.2`) + official Blender Python API patterns:

1. **Cycles Required:** Eevee does not support texture baking; set `bpy.context.scene.render.engine = 'CYCLES'`, `scene.cycles.device = 'CPU'`, `scene.cycles.samples = <pass_samples>` (e.g. `16`–`64` for AO, `1`–`4` for tangent normals / emit passes for fast CPU turnaround!).
2. **Active Selected `ShaderNodeTexImage` Rule:** Blender's `bpy.ops.object.bake(...)` outputs strictly into the `image` assigned to the currently **selected AND `nodes.active` `ShaderNodeTexImage`** inside the target low-poly material's node tree. Before each bake pass:
   - Assign target image (`colorspace_settings.name = 'Non-Color'` for Normal/AO/Curvature/Roughness/Metallic; `'sRGB'` for Base Color).
   - Set `tex_node.image = target_img`, `tex_node.select = True`, and `mat.node_tree.nodes.active = tex_node`.
3. **Selection Order (`use_selected_to_active=True`):**
   - Deselect all objects.
   - Select **all high-poly source mesh objects** (`obj.select_set(True)`).
   - Select **low-poly target object** and set `bpy.context.view_layer.objects.active = low_obj`.
4. **Bake Settings (`scene.render.bake`):**
   - `use_selected_to_active = True`
   - `cage_extrusion = <meters>` (scaled cleanly by low-poly bounding diagonal unless user overrides)
   - `max_ray_distance = <meters>` (`> 0` avoids shooting rays clear through to the opposite side on thin shells!)
   - `margin = <px>` (`16` default for 2K), `margin_type = 'EXTEND'`
   - Tangent normals: `normal_space = 'TANGENT'`, `normal_r = 'POS_X'`, `normal_g = 'POS_Y'` (OpenGL `+Y`, native glTF) or `'NEG_Y'` (DirectX `-Y`, UE5), `normal_b = 'POS_Z'`.
5. **Map Pass Implementation Details:**
   - **Normal:** `bpy.ops.object.bake('EXEC_DEFAULT', type='NORMAL', save_mode='INTERNAL')` (`samples = 4`).
   - **Ambient Occlusion:** `bpy.ops.object.bake('EXEC_DEFAULT', type='AMBIENT_OCCLUSION', save_mode='INTERNAL')` (`samples = 32` balanced, `16` fast, `64` high; `scene.world.light_settings.distance = ao_distance` if finite).
   - **Curvature:** Construct a temporary shader graph on the high-poly copy connecting `ShaderNodeNewGeometry.outputs['Pointiness']` → `ShaderNodeValToRGB` (ColorRamp centered at `0.5` with configurable contrast window e.g. `[0.5 - span, 0.5 + span]`) → `ShaderNodeEmission` → `MaterialOutput`, and run `bpy.ops.object.bake('EXEC_DEFAULT', type='EMIT', save_mode='INTERNAL')`.
   - **Base Color / Roughness / Metallic Transfer:** Route high-poly `Principled BSDF` socket (or connected image node) through temporary `ShaderNodeEmission` → `MaterialOutput` and bake via `type='EMIT'` to avoid lighting/shadow tinting.
6. **Color Management Caution (Critical!):** Set `scene.view_settings.view_transform = 'Standard'` and `scene.view_settings.look = 'None'` when saving `sRGB` base-color bakes, and save `Non-Color` images directly via `img.filepath_raw = ...; img.file_format = 'PNG'; img.save_render(...)` or `img.save()` so Filmic/AgX tone-mapping never corrupts normal vectors `(128,128,255)` or data maps!

---

## 2. Khronos glTF 2.0: ORM Channel Packing & MikkTSpace Tangents

Per the Khronos glTF 2.0 specification & `glTF-Transform` documentation:

1. **ORM Channel Layout:**
   - **Red (`R`):** Ambient Occlusion (`occlusionTexture`)
   - **Green (`G`):** Roughness (`pbrMetallicRoughness.metallicRoughnessTexture`)
   - **Blue (`B`):** Metallic (`pbrMetallicRoughness.metallicRoughnessTexture`)
   - Both `pbrMetallicRoughness.metallicRoughnessTexture` and `occlusionTexture` reference the **same** packed image (`orm.png`), cutting GPU VRAM and texture sampler usage from 3 maps to 1!
   - Must be treated as **Linear (`Non-Color`)** data, never sRGB.
2. **Tangent-Space Normals & MikkTSpace:**
   - glTF 2.0 requires **OpenGL (`+Y` up)** tangent-space normal maps.
   - `TANGENT` attributes are `VEC4` (`xyz` tangent, `w = ±1` bitangent handedness sign so `B = cross(N, T) * tangent.w`).
   - Blender uses MikkTSpace internally for baking tangent-space normal maps. When exporting low-poly meshes via `@gltf-transform` or Blender `export_scene.gltf(export_tangents=True)`, preserve or explicitly generate MikkTSpace tangents so Three.js / UE5 / Unity / Godot shaders match the bake space seam-free.

---

## 3. Game Engine Import Rules (Official Primary Docs)

### Unreal Engine 5 (FBX Static Mesh Pipeline & Interchange)
- **Coordinate System & Units:** `Z-up`, left-handed, **1 Unreal Unit = 1 cm** (`0.01 m`). In Blender `bpy.ops.export_scene.fbx`: set `axis_forward='-Y'`, `axis_up='Z'`, `apply_unit_scale=True`, `global_scale=1.0`, `apply_scale_options='FBX_SCALE_NONE'`. (Because Blender `1 unit = 1m` with `apply_unit_scale=True` writes FBX unit scale `100` cm automatically for UE5!). Verify scale round-trip on an actual test cube imported/inspected back cleanly.
- **LOD Group Hierarchy:** Create a root `Empty` with custom property `empty["fbx_type"] = "LodGroup"` and parent meshes named `<AssetName>_LOD0`, `<AssetName>_LOD1`, `<AssetName>_LOD2` under it.
- **Collision Naming (Strict!):** Collision hulls **must sit as top-level siblings OUTSIDE the `LodGroup` Empty**, never nested inside `LodGroup`, and follow strict prefixes:
  - Convex hull(s): `UCX_<AssetName>_01`, `UCX_<AssetName>_02`, ... (strictly convex, closed manifold, outward normals)
  - Box primitive: `UBX_<AssetName>_01`
  - Sphere primitive: `USP_<AssetName>_01`
  - Capsule primitive: `UCP_<AssetName>_01`
- **Normal Map / PBR:** Unreal defaults to **DirectX (`-Y`)** normal green channel unless "Flip Green Channel" is checked per texture. Packaging DirectX `-Y` normals (with clear filename `_N_DX.png`) + `ORM` (`_ORM.png`, linear compression `Masks (no sRGB)`) eliminates manual green-channel toggling in UE5!

### Godot 4 (`4.x` 3D Scene / glTF 2.0 Importer)
- **Format & Coordinates:** `.glb` native (`+Y` up, meters, OpenGL `+Y` normal, `ORM` natively read by Godot `StandardMaterial3D` `ORM` / glTF importer).
- **LOD Rule (Verified Caveat!):** Godot 4 **does NOT parse `_LOD0` / `_LOD1` suffixes** on import (`_LOD0` becomes a literal separate visible mesh!). Instead, Godot 4 runs **`meshoptimizer` automatic LOD generation** on the primary mesh at import time. Therefore, the `godot_4` export profile writes the main visual mesh WITHOUT `_LOD0` suffixes (with optional standalone `lods/` folder only if user explicitly requests manual HLOD visibility ranges).
- **Collision Suffixes:** Godot 4 parses case-insensitive node suffixes directly from `.glb`:
  - `-convcolonly`: strips visual mesh of that collider node and creates invisible `StaticBody3D` + `ConvexPolygonShape3D` (for CoACD / Single Hull / Primitive proxies!).
  - `-colonly`: creates invisible `StaticBody3D` + `ConcavePolygonShape3D`.
  - Keep visual mesh clean without `-convcolonly` and append collision hull nodes as children suffixed `-convcolonly`!

### Unity (`glTFast` / FBX Static Pipeline)
- **Coordinates & Units:** `+Y` Up, meters (`1.0`).
  - For **FBX:** `axis_forward='Z'`, `axis_up='Y'`, `apply_unit_scale=True`, `apply_scale_options='FBX_SCALE_ALL'`.
  - For **GLB (`glTFast`):** standard glTF 2.0 `+Y` Up, OpenGL `+Y` normal, Linear `ORM` (`R=AO, G=Roughness, B=Metallic`). Note: standard Unity URP `MaskMap` (used by URP/HDRP shaders on FBX import) expects `R=Metallic, G=AO, A=Smoothness (1.0 - Roughness)`, whereas `glTFast` handles glTF `ORM` conversion automatically during shader import. Support both cleanly: `GLB` (`ORM`, OpenGL `+Y`) as default for `glTFast`, and optional `MaskMap` generation when exporting Unity `FBX`!
- **LOD Hierarchy:** Parent `GameObject` `<Name>` with child meshes named `<Name>_LOD0`, `<Name>_LOD1`, `<Name>_LOD2` (matches Unity FBX LODGroup auto-recognition and custom `glTFast` `IGltfInstantiator` LOD scripts).
- **Collision:** Keep collision hulls cleanly separated in sibling `Colliders/` file (`<Name>_collision.glb` / `_collision.fbx`) rather than rendering unintended meshes inside `LODGroup` when targeting `FBX` (`Unity` does not strip `-convcolonly` automatically like Godot!).

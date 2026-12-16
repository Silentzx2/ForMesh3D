# Game Engine Export Profiles Contract (`engine-export`)\n\n> Implementation status: the engine-export profiles and packaging flow described here are shipped in `v2.0.1`. Current service code and live API schemas are authoritative.

---

## 1. Design Principle & Single Export Ownership

Per `AGENTS.md` Export UX Ownership, mesh/package export has **one** entry point: the Mesh Viewer bottom-dock **Export** button (`ExportModal.tsx`). Engine export lives inside `ExportModal.tsx` alongside existing **Individual Mesh** and **Workspace Archive**, powered by a dedicated backend packager (`backend/services/engine_export_service.py`) so heavy FBX/GLB conversion and texture packing run cleanly server-side.

Zero canonical workspace files (`mesh/`, `lod/`, `collision/`, `bake/`) are mutated during export; all axis, unit scale, pivot snap, collider naming, and texture packing run strictly on ephemeral export copies.

---

## 2. Backend Endpoint Contract

### `GET /api/v1/system/export/profiles` (Metadata Discovery)
Returns exact profile definitions & conventions for UI rendering (single source of truth):
- `generic_gltf`
- `unreal_5`
- `unity`
- `godot_4`

### `POST /api/v1/system/workspaces/{workspace_id}/export-package`
Request payload (strict Pydantic allowlist):
```json
{
  "source_asset_id": "ast_...",
  "engine_profile": "unreal_5",
  "container_format": "auto",
  "include_lods": true,
  "include_collision": true,
  "include_baked_maps": true,
  "pivot_mode": "bottom_center",
  "target_height_m": 1.80,
  "texture_resolution": "2048",
  "pack_orm": true,
  "normal_convention": "auto",
  "asset_name": "Warrior_Hero"
}
```

- **Auth & Ownership:** `verify_api_key`, workspace ID regex + SQLite verification, `source_asset_id` belongs to `workspace_id`, all referenced LOD/Collision/Bake files resolved via `WorkspaceStorageManager.resolve_workspace_path(..., strict=True)`.
- **Container Formats:**
  - `unreal_5` (`auto` → `fbx` zip bundle; optional `glb` Interchange toggle)
  - `unity` (`auto` → `glb` for `glTFast` OR `fbx` zip bundle)
  - `godot_4` (`auto` → `glb` native zip bundle)
  - `generic_gltf` (`auto` → `glb` zip bundle)
- **Response:** Streams sanitized `.zip` archive (bounded uncompressed limit, path-traversal safe archive entries, deterministic filename `<SanitizedName>_<EngineProfile>.zip`, `Content-Disposition: attachment`).

---

## 3. Per-Engine Packaging Matrix & Exact Rules

### A. Unreal Engine 5 (`unreal_5`)
1. **Axes & Scale (`bpy.ops.export_scene.fbx`):**
   - Blender scene internal units (`meters = 1.0`). Transform visual mesh, LODs, and collision hulls identically if `pivot_mode="bottom_center"` / `target_height_m` requested.
   - Export with `axis_forward='-Y'`, `axis_up='Z'`, `global_scale=1.0`, `apply_unit_scale=True`, `apply_scale_options='FBX_SCALE_NONE'`, `mesh_smooth_type='FACE'`.
2. **LOD Hierarchy:**
   - Create root Empty `SM_<AssetName>` with `empty["fbx_type"] = "LodGroup"`.
   - Parent visual mesh(es) under `LodGroup` named `SM_<AssetName>_LOD0`, `SM_<AssetName>_LOD1`, `SM_<AssetName>_LOD2`... (resolved from persisted `lod/` operation for this asset, preferring baked PBR low-poly if `include_baked_maps` matches LOD/retopo).
3. **Collision Placement & Prefixes (Strict UE5 Rule!):**
   - **Never** nest collision meshes inside `LodGroup`. Place at scene top-level alongside `LodGroup`.
   - Map `collision.json` `parts[]` `shape_type`:
     - `convex_hull` → `UCX_SM_<AssetName>_01`, `02`, ...
     - `box` → `UBX_SM_<AssetName>_01` (preserve watertight OBB mesh)
     - `sphere` → `USP_SM_<AssetName>_01`
     - `capsule` → `UCP_SM_<AssetName>_01`
4. **Textures (`Textures/` subfolder):**
   - Flip green channel of normal map (`255 - G`) if source normal is OpenGL `+Y` so UE5 gets native DirectX `-Y` (`T_<Name>_N.png`)!
   - Pack linear `T_<Name>_ORM.png` (`R=AO`, `G=Roughness`, `B=Metallic`) + sRGB `T_<Name>_BC.png`.
   - `path_mode='AUTO'`, `embed_textures=False` (matches Unreal standard content pipeline).

### B. Godot 4 (`godot_4`)
1. **Axes & Scale:** glTF 2.0 native `+Y` Up, meters (`1.0`). Built via `@gltf-transform` 4.5.1 + Node packager.
2. **Visual & LOD Handling:**
   - Do **not** append `_LOD0` suffixes to the main mesh (Godot 4 treats `_LOD0` as a literal mesh name and runs `meshoptimizer` automatically on import).
   - If `include_lods=True` and user retained `LOD1..3`, include them cleanly in an optional `extra_lods/` folder for custom HLOD visibility ranges while leaving main `<Name>.glb` suffix-free!
3. **Collision Nodes Inside `<Name>.glb`:**
   - Keep visual mesh clean under scene root.
   - Append each collision part from persisted `collision.glb` as child node(s) named `<PartName>-convcolonly` (tells Godot 4 importer to build invisible `StaticBody3D` + `ConvexPolygonShape3D` and strip collision render geometry automatically!).
4. **Materials / Normal / ORM:** Native OpenGL `+Y` normal map + `ORM` (`occlusionTexture` + `metallicRoughnessTexture` shared image).

### C. Unity (`unity`)
1. **Axes & Scale:** `+Y` Up, meters (`1.0`). Supports `glb` (`glTFast`, default) or `fbx` (`axis_forward='Z'`, `axis_up='Y'`, `apply_scale_options='FBX_SCALE_ALL'`).
2. **LOD Hierarchy (`<Name>.glb` / `.fbx`):**
   - Parent root node `<Name>` containing `<Name>_LOD0`, `<Name>_LOD1`, `<Name>_LOD2`... (matches Unity FBX `LODGroup` auto-importer and custom `glTFast` `IGltfInstantiator` scripts).
3. **Collision Handling:**
   - Package collision cleanly in sibling `<Name>_Collision.glb` / `<Name>_Collision.fbx` (never auto-merged inside `LODGroup` where Unity would render colliders as visible geometry unless a user script separates them).
4. **Textures:**
   - When `GLB`: standard OpenGL `+Y` normal + glTF `ORM` (supported by `glTFast`).
   - When `FBX`: optional Unity URP/HDRP `MaskMap` (`R=Metallic`, `G=AO`, `B=Detail`, `A=1-Roughness` Smoothness) + OpenGL `+Y` normal!

### D. Generic glTF (`generic_gltf`)
- `+Y` Up, meters, OpenGL `+Y` normal, glTF `ORM`, visual + optional `lods/` + optional `collision/` separate clean `.glb` files + `manifest.json`.

---

## 4. Export Prep Preflight & Verification

1. **Unified Ephemeral Transform (`bottom_center` & `target_height_m`):**
   - Compute world bounding box `[bmin, bmax]` solely from the **visual primary mesh** (`LOD0`).
   - Derive single shared offset `delta = [-0.5*(bmin.x+bmax.x), -bmin.y, -0.5*(bmin.z+bmax.z)]` and single uniform scale `s = target_height_m / (bmax.y - bmin.y)`.
   - Apply the **exact same `(delta, s)`** to visual mesh, every `LOD` level, AND every `collision` hull so colliders never shift relative to visuals!
2. **Round-Trip Bundle Verification:**
   - Before streaming `.zip`, verify every generated `.glb` parses cleanly with `@gltf-transform` and every `.fbx` is non-empty binary FBX (`Kaydara FBX Binary`) with expected mesh/LOD/collider names, plus include concise `IMPORT_NOTES.txt` listing exact import checkboxes per engine!

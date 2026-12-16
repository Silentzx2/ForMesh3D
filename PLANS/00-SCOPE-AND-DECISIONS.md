# Scope and Locked Decisions\n\n> Implementation status: shipped in `v2.0.1` on `dev`. This file preserves the original scope and decisions; current source code and `Docs/` define the live contract.

## 1. Why These Two Capabilities Together

At the time this work was scoped, ForMesh3D produced dense AI meshes (`100k+` tris), quad retopology (`TriFlow`), UVs (`PartUV`), PBR textures, static LODs (`meshoptimizer_lod`), and collision geometry (`coacd_collision`). The implementation recorded here closes the remaining texture-baking and engine-packaging gaps for Unreal Engine 5, Unity, and Godot 4.

1. **Detail Loss Across Retopo/LOD:** Simplifying a `188k`-triangle sculpture down to `5k–15k` faces flattens geometric surface detail unless high-poly normals, occlusion, and edge curvature are baked onto the low-poly mesh's UVs and packed cleanly into game PBR textures (`ORM`).
2. **Engine Import Friction:** Raw `.glb` files require manual per-asset scaling (`m → cm`), coordinate axis fixes (`Y-up → Z-up`), LOD grouping, collider prefix/suffix renaming (`UCX_` vs `-convcolonly`), normal green-channel flipping (OpenGL `+Y` vs DirectX `-Y`), and texture packing inside each engine.

The shipped implementation solves both inside the existing Workspace boundaries.

---

## 2. Module 1 Scope - High-to-Low Texture Baking (`bake`)

### Supported Inputs
- **High-Poly Source:** Any persisted static workspace mesh (base `generate` mesh, `refine`, high-poly upload, or un-decimated sculpt) containing valid triangle/polygon geometry (`>= 4` faces, finite vertices, `<= 200 MiB`).
- **Low-Poly Target:** Any persisted static UV-mapped workspace mesh in the same workspace (typically a retained `retopology`, `uv`, `lod` asset, or uploaded low-poly mesh).
- **Pre-condition:** Low-poly target **must** have at least one valid finite UV map (`UV0` / `TEXCOORD_0`). Meshes without UVs fail preflight loudly with a direct prompt to run **Smart UV** first (no silent blind Smart-Project overwrite during bake unless user explicitly selects Smart UV separately).

### Supported Bake Channels (Real Cycles Passes Only)
| Map Key | Cycles Bake Method | Output Space & Format | Notes |
|---|---|---|---|
| `normal` | `TANGENT` space Normal bake (`use_selected_to_active=True`) | Linear 8/16-bit PNG (`RGB`), `POS_X`, `POS_Y` (OpenGL) default or `NEG_Y` (DirectX) | Matches MikkTSpace tangents generated/verified on low-poly GLB |
| `ao` | `AMBIENT_OCCLUSION` Cycles pass | Linear grayscale/RGB PNG (`L` / `RGB`), configurable samples (`16–128`) | Distance-bounded (`ao_distance`) self + high-poly occlusion |
| `curvature` | Geometry `Pointiness` / edge-cavity shader node routed cleanly into `EMIT` pass | Linear grayscale PNG (`L` / `RGB`), contrast multiplier | Captures bevels & crevices for wear/edge masks; real shader math, no fake sharpening |
| `base_color` | `EMIT`-routed `Principled BSDF` Base Color / image transfer (when high-poly has color/textures) | sRGB PNG (`RGB`) | Disabled or warning-flagged cleanly if high-poly has zero color/material data |
| `roughness_metallic` | `EMIT`-routed `Principled BSDF` Roughness & Metallic sockets (when present on high-poly) | Linear PNG (`L` / packed into `ORM`) | Transfers existing PBR roughness/metallic maps onto low-poly UVs |
| `orm` | Deterministic Python `PIL`/`numpy` channel pack: `R=AO`, `G=Roughness` (`0.5` fallback if missing), `B=Metallic` (`0.0` fallback if missing) | Linear RGB PNG (`orm.png`) | Bound to both `occlusionTexture` & `metallicRoughnessTexture` in `baked.glb` (1 shared texture) |

### Out of Scope for `bake` v1
- Animated/skinned multi-frame animated normal sequence baking.
- UDIM multi-tile baking (single `0..1` UV tile per material in v1).
- Automatic UV unwrapping fallback inside Bake (reuse existing `Smart UV` / `PartUV`).
- Manual 3D cage painting / brush editing (numeric `cage_extrusion` + `max_ray_distance` + auto bbox-scaled defaults handle cage distance).

---

## 3. Module 2 Scope - Game Engine Export Profiles (`engine-export`)

### Supported Target Profiles
| Profile ID | Label | Format(s) | Axis / Units | LOD Packaging | Collision Packaging | PBR / Normal Convention |
|---|---|---|---|---|---|---|
| `generic_gltf` | Generic glTF / WebGL | `.glb` | `+Y` Up / meters (`1.0`) | Included as sibling `.glb` files or single folder | Included as separate `.glb` or named sibling nodes | OpenGL `+Y`, ORM (`R=AO, G=Roughness, B=Metallic`) |
| `unreal_5` | Unreal Engine 5 | `.fbx` (+ textures folder) or `.glb` (Interchange) | `+Z` Up / `-Y` Forward (`axis_forward='-Y', axis_up='Z'`) / UE scale (`cm`) | `Empty` parent with `empty["fbx_type"]="LodGroup"` wrapping `SM_<Name>_LOD0`, `_LOD1`, ... | Sibling closed hulls outside `LodGroup`: `UCX_<Name>_01`, `UBX_`, `USP_`, `UCP_` | DirectX `-Y` normal (`NEG_Y`) by default in FBX pack, `ORM` texture |
| `unity` | Unity (URP / Built-in / `glTFast`) | `.glb` (`glTFast`) or `.fbx` | `+Y` Up / `+Z` Forward (`FBX` Y-up), meters (`1.0`) | Child hierarchy named `<Name>_LOD0`, `<Name>_LOD1`, ... | Separate collision GLB/FBX or `<Name>_Collider_00` helper nodes | OpenGL `+Y` normal; `ORM` (for `glTFast`) or optional Unity `MaskMap` (`R=Metallic, G=AO, A=1-Roughness`) in FBX |
| `godot_4` | Godot 4 | `.glb` (preferred native glTF) | `+Y` Up / meters (`1.0`) | Base high-quality mesh without `_LOD0` suffix (Godot 4 runs `meshoptimizer` automatically; optional separate LOD GLBs if checked) | Appended invisible collision children suffixed `-convcolonly` (convex hulls) / `-colonly` (concave/exact) | OpenGL `+Y` normal, `ORM` packed glTF material |

### Export Prep Transforms (Applied ONLY on Ephemeral Export Copy)
- **Pivot Placement:** `keep` (preserve canonical workspace origin) vs `bottom_center` (shift mesh + LODs + collision hulls identically so bounding-box `min.y = 0`, `center.x = 0`, `center.z = 0`). Zero drift between visual mesh, LODs, and colliders!
- **Real-World Height Scale (`optional target_height_m`):** Uniform scale multiplier to normalize overall height to a user-entered target (e.g. `1.80` m character, `0.90` m chair), scaling visual mesh, LODs, and collision hulls identically.
- **Texture Resolution Cap:** `original` | `2048` | `1024` | `512` power-of-two downscale via LANCZOS / Linear filter on export textures.
- **Channel Packing:** `orm` (standard glTF/UE/Godot) or `unity_maskmap` (when Unity FBX selected) or `keep`.

### Out of Scope for `engine-export` v1
- Third-party binary encoders not installed in `requirements.txt` / Docker (`toktx` / KTX-Software CLI, proprietary USDZ converter, Blender add-ons not bundled with Blender 4.0.2).
- Replacing or adding a second Export modal/button outside the Mesh Viewer bottom-dock Export flow (`AGENTS.md` Export UX Ownership).
- Runtime engine `.uasset` / `.unitypackage` binary serialization (standard DCC interchange `.fbx` / `.glb` + textures + `IMPORT_NOTES.txt` / JSON manifest).

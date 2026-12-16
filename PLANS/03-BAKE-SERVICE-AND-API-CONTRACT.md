# Bake Service, Parameter Schema, API, and Persistence Contract (`bake`)\n\n> Implementation status: the bake service, API, scheduler, and persistence contracts described here are shipped in `v2.0.1`. Consult current routers, schemas, and service code for exact live behavior.

---

## 1. End-to-End Request Flow

```
BakePanel → apiClient (same-origin proxy) → POST /api/v1/bake
  → Auth + Workspace + Pair Ownership Check (high_asset_id & low_asset_id in SQLite)
  → Low-Poly UV0 + Overlap Preflight → SQLite Operation (queued) + Redis JobRequest (mesh_bake)
  → Worker (StaticMeshBakeAdapter → bake_service.py → Headless Blender 4.0.2 Cycles + PIL/gltf-transform ORM)
  → Staging (bake/.staging_<op_id>/): baked.glb + normal.png + ao.png + curvature.png + orm.png + bake.json + qa.json
  → Re-open baked.glb + image QA + SHA-256 source immutability check
  → Atomic publish → bake/vNNN/ + SQLite AssetModel (baked_glb) + OperationModel (COMPLETED / SAVED)
  → BakePanel & Tool Results ("Bake") refresh; non-destructive viewport material preview
```

---

## 2. Backend Model Registry & Parameter Schema

- **`backend/config/models.yaml`:** Register `blender_bake` under feature `mesh_bake`:
  - `adapter`: `adapters.bake.bake_adapter.StaticMeshBakeAdapter`
  - `cpu_only: true`, `vram_requirement: 0`, `weights_required: false`, `max_workers: 1`
- **`backend/config/models/blender_bake.yaml`:** Sole backend parameter contract projected to UI via `GET /api/v1/bake/profiles`:

| Key | Type | Default | Range / Options | Dependency | Notes |
|---|---|---|---|---|---|
| `quality` | enum | `balanced` | `fast`, `balanced`, `high`, `custom` | - | Drives `ao_samples`, `normal_samples`, `margin_px` |
| `resolution` | enum | `2048` | `512`, `1024`, `2048`, `4096` | - | Square power-of-two output size (`px`) |
| `maps` | flags / booleans | `normal=true, ao=true, curvature=true, base_color=false, orm_pack=true` | booleans | `orm_pack` enabled if `ao` or roughness exists | Controls which Cycles passes run (skips disabled passes to save runtime!) |
| `normal_convention` | enum | `opengl` | `opengl`, `directx` | `bake_normal == true` | OpenGL `+Y` (`POS_Y`, glTF/Godot/Unity) vs DirectX `-Y` (`NEG_Y`, UE5) |
| `cage_extrusion` | number | `0.02` | `0.001` .. `0.25` | - | Auto-scaled fraction of source bounding-box diagonal (`ratio`) converted cleanly to world meters in Blender script |
| `max_ray_distance` | number | `0.08` | `0.005` .. `0.5` | - | Bounding-box diagonal fraction capping ray length to stop back-face bleed on thin geometry |
| `ao_samples` | integer | `32` | `8` .. `128` (step `8`) | `bake_ao == true` | Cycles AO ray samples (`Fast: 16`, `Balanced: 32`, `High: 64`) |
| `ao_distance` | number | `0.25` | `0.02` .. `2.0` | `bake_ao == true` | Fraction of bounding diagonal for AO falloff distance |
| `curvature_contrast` | number | `1.5` | `0.5` .. `4.0` | `bake_curvature == true` | Pointiness contrast multiplier (`0.5 ± 0.5/contrast`) |
| `margin_px` | integer | `16` | `2` .. `64` | - | Dilation bleed margin (`EXTEND`) preventing UV mipmap seams |
| `bit_depth_normal` | enum | `8` | `8`, `16` | `bake_normal == true` | 8-bit PNG default vs 16-bit PNG for banding-sensitive hard surfaces |

### Quality Presets (`Fast / Balanced / High`)
| Preset | `ao_samples` | `normal_samples` | `margin_px` (at 2K) | Notes |
|---|---|---|---|---|
| `fast` | `16` | `1` | `8` | Rapid draft preview & silhouette normal check |
| `balanced` | `32` | `4` | `16` | Production default (clean AO + smooth MikkTSpace normals) |
| `high` | `64` | `8` | `24` | Hero prop/character bake (cleanest AO gradients) |

---

## 3. API Surface (`backend/api/routers/mesh_bake.py`)

Follows the exact `mesh_lod.py` / `mesh_collision.py` router conventions:

| Method & Path | Purpose | Key Validations |
|---|---|---|
| `GET /api/v1/bake/profiles` | Returns presets, parameter schema bounds/units, supported formats (`glb`, `gltf`, `obj`, `ply`), & Blender readiness flag (`find_blender_binary() is not None`) | Auth dependency (`verify_api_key`) |
| `GET /api/v1/bake/capability?workspace_id=...&low_asset_id=...&high_asset_id=...` | Inspects low-poly (`UV0` presence, face count, bounds) + optional high-poly pair (face count, textures/colors presence, bbox overlap ratio, recommended `cage_extrusion`) | Same-workspace ownership, static-only check (no skinned/animated mismatch in v1) |
| `POST /api/v1/bake` | Validates pair (`workspace_id`, `high_asset_id`, `low_asset_id`), freezes both SHA-256 digests, dedupes/enqueues SQLite op (`operation_type="bake"`), schedules Redis `mesh_bake` job | Rejects missing UV0 (`LOW_POLY_NO_UV`), zero bbox overlap (`PAIR_BOUNDS_DISJOINT`), invalid params (`422`), `blender_bake` unavailable (`503`) |
| `GET /api/v1/bake/workspace/{workspace_id}/assets/{low_asset_id}` | Returns persisted bake operations (latest first), measured QA, baked map asset/preview URLs, and settings snapshot | Scoped cleanly to `workspace_id` + `low_asset_id` |

---

## 4. Baking Pipeline Execution & QA Gates

Inside `backend/services/bake_service.py`:
1. **Preflight:** Verify both `high_path` & `low_path` resolve canonically under workspace storage, compute SHA-256 for both, confirm `low_path` has valid finite `UV0`, and check world bounding boxes intersect/overlap (`IoU / overlap check`; warn if slightly offset, fail if disjoint!).
2. **Blender Subprocess (`run_blender_script` + `PR_SET_PDEATHSIG` + `1.0s` read-only `sqlite3` cancel check):**
   - Import `high_path` & `low_path` into isolated clean Blender scene (clear default Cube/Light/Camera).
   - Ensure smooth/weighted normals preserved on `low_obj`; compute `TANGENT` space cleanly.
   - Normalize multi-material high-poly vs target low-poly material cleanly; execute enabled Cycles passes (`NORMAL`, `AMBIENT_OCCLUSION`, `EMIT` curvature, optional `EMIT` material transfer) into staging PNGs.
3. **ORM Channel Packing & glTF Assembly:**
   - Using `PIL` / `numpy`: build `orm.png` (`R=AO`, `G=Roughness` or uniform scalar fallback `128`, `B=Metallic` or uniform `0`).
   - Run lightweight Node helper (`bake_gltf_bind.mjs` via `@gltf-transform/* 4.5.1`) to attach baked `normalTexture`, `occlusionTexture` + `metallicRoughnessTexture` (sharing `orm.png`), optional `baseColorTexture`, and generate/verify `TANGENT` attributes → writes `staged/baked.glb`.
4. **Structural & Pixel QA (`qa.json`):**
   - Verify every requested PNG exists, decodes cleanly (`PIL`), has exact dimensions, zero NaN/non-finite data, and measures `ray_miss_pct` (pure background/unchanged normal pixels outside UV islands vs inside UV triangles) & `normal_deviation_ok`.
   - Warn if `ray_miss_pct > 5%` (`"Cage extrusion or max ray distance missed parts of high-poly surface."`); Fail if `0` valid pixels or `baked.glb` fails `@gltf-transform` round-trip validation!
   - Re-verify SHA-256 of both `high_path` and `low_path` is unchanged before publishing!

---

## 5. Workspace Storage Layout (`bake/vNNN/`)

```text
<storage-root>/<workspace_id>/
├── mesh/                   # Immutable high/source mesh
├── lod/                    # Immutable LOD1..LOD3
├── collision/              # Immutable collision/vNNN/
└── bake/
    └── v001/
        ├── baked.glb       # Low-poly mesh + bound normal/ORM/baseColor + tangents (AssetModel: asset_type="baked_glb")
        ├── normal.png      # Individual PNG maps for packagers & UI preview
        ├── ao.png
        ├── curvature.png
        ├── orm.png
        ├── bake_thumb.png  # Preview thumbnail
        ├── bake.json       # Method, high/low source IDs & SHAs, settings, Blender version, map paths
        └── qa.json         # Measured ray_miss_pct, resolution, elapsed_ms, peak_rss_mb, warnings
```

Failed or cancelled bake cleanups remove ONLY `bake/.staging_<op_id>/`, leaving prior `bake/vNNN/` untouched!

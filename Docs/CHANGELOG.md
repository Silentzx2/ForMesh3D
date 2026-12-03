# Changelog

Recent implementation notes for the current branch. This is a concise project log, not a full commit history.

## 2026-12-03

- **Draco viewer preview & canonical export:** added `features/workspace/lib/dracoPreview.ts` (`@gltf-transform/*` + browser `DracoEncoderModule` with `CacheStorage` + L1 LRU, deduplication, and invalidation), wired `MeshViewer` load/fallback, GLB upload background caching, and orientation/deletion invalidation; switched `ExportModal` Single Mesh GLB to fetch canonical backend GLB via `resolveCanonicalSingleGlbExportUrl` and added thumbnail preview, filename renamer, operation-output selector, and unavailable-category archive tooltips (removed duplicate footer Close button).
- **MeshViewer FPS, load & snapshot tuning:** stopped 60fps loops when the viewport is empty (turntable/env auto-rotate) or animation is paused, capped `high` tier pixel ratio at `1.5`, lowered snapshots to `1280×720`, replaced `app/icon.svg` (480 KB embedded PNG → <1 KB vector SVG), and deduplicated `/api/v1/system/models` in `apiClient.ts`.
- **Upload, routing & Tool Results:** stopped `upload_mesh` from writing a duplicate copy into `<workspace_id>/input/`, propagated `workspace_id`/`asset_id` across `/file-upload/list` and `uploadMeshAsset` so switching/uploading meshes updates the workspace URL, and renamed `Outputs` → **Tool Results** (enabled only when operation outputs exist for the active/source mesh, preserving `sourceAssetId` on load).

## 2026-12-02

- **MeshViewer frame pacing:** reuses the existing Three.js demand-render loop and quality tiers, reuses the WebGL capability probe, adapts renderer pixel ratio under sustained slow frames with gradual recovery, and reuses native model bounds for statistics and normalization. The source mesh, generation, workspace persistence, downloads, and exports remain unchanged; no synthetic geometry LODs or dependencies were added.
- **Source-aware Operation Outputs (Phases 1–2):** added the existing Mesh Viewer dock flyout, then extended it with source-scoped Retopology, Rigging, Segment, and Texture accordions; lazy category data and thumbnails; independent loading/empty/error/retry states; lineage-filtered retained outputs; and explicit loading through the existing viewer selection lifecycle. Reuses SQLite workspace/asset/operation records and existing asset routes without a new table, storage root, viewer, or dependency.
- **Workspace asset and export cleanup:** removed obsolete mesh-version selector/history UI while preserving SQLite workspace persistence and backend artifact filenames. Consolidated mesh export into Single Mesh GLB and selected-category Workspace Archive actions; removed duplicate download surfaces and legacy Game-Ready/Source Master/LOD variants while retaining dedicated animation exports and authenticated archive handling.
## 2026-12-01

- **High-quality mesh thumbnails:** shared upload/generation renderer now uses bounds-fitted orthographic framing, 2× supersampling, directional studio lighting and contact shadows; the no-EGL fallback rasterizes shaded mesh faces with a soft silhouette shadow instead of a vertex-only point cloud.


- **Studio UI alignment & interactive viewport polish:** unified `app/globals.css` to pure neutral `0 0% ...` dark tokens (`--surface-0` `5%`, `--surface-1` `9%`, `--surface-2` `13.5%`), `#f9cf00` `--primary` CTAs (`.studio-cta-primary` glow/sheen, `.studio-progress-shimmer`), `#503be3` `--accent` upload/export highlights, and `.studio-top-white-veil` top atmospheric sheen. Fused the `54px` left rail (with upgraded `Studio*` Hugeicons and `-28deg` hover tilt) and `248px` tool panels inside `#left-fused-studio-dock`, slimmed `TopHeader` to `36px` (`md:h-9`), inset the right `Assets`/`Property` sliding pill tabs, removed redundant engine info cards from Retopo/Smart UV, set `MeshViewer` to a neutral `#5c5c5c` → `#000000` radial backdrop with brighter `--surface-2` tool docks, and synced `CameraTriad` live with `MeshViewer`'s camera quaternion (60fps ref slerp + drag-to-orbit).

- **Eliminated `.operations/` staging:** mesh and tool outputs now write directly to workspace subdirs (e.g. `<workspace_id>/mesh/`, `<workspace_id>/texture/pbr/`, `<workspace_id>/rigging/`) via `BaseModel.get_versioned_output_path()`. No `.operations/` directory, no hardcoded per-model filenames, no scheduler publish step. Applies to all adapters: generation, texture painting, retopology, UV, segmentation, rigging, animation, motion.
- **Removed hardcoded artifact filenames in download/API endpoints:** `file_upload.py`, `system.py`, and `multipart_scheduler.py` now use `WorkspaceStorageManager.find_artifact_in_workspace()` to dynamically locate versioned output files (e.g. `<workspace_id>.glb`, `<workspace_id>_v002.glb`) instead of hardcoded `mesh.glb`, `rigged.glb`, or `rigged.fbx`. Job download and artifact selection are extension-agnostic.
- **Workspace archive endpoint (`.tar.gz`):** `GET /api/v1/system/workspaces/{workspace_id}/archive` packages explicitly selected persisted workspace categories, defaults to mesh + texture at the API level, validates the workspace ID, excludes symlinks, and cleans its unique temporary directory after the response.
- **Smart 3-point lighting system:** four lighting presets (studio, warm, cool, neutral) with per-light intensity/color controls, auto-detected quality tier (low/medium/high) for shadow map size/pixel ratio/tone mapping, smooth intensity transitions via state machine interpolation, no gimbal lock (quaternion-only math). The four overlay tone buttons now drive these presets: instant key/fill/rim colour plus interpolated intensity/exposure/tone-mapping.
- **Orientation state machine:** quaternion-based slerp interpolation for mesh orientation (no Euler angles, no gimbal lock), applies around mesh world-center (no sinking/drifting), XYZ gizmo visual feedback highlights active axis, camera preset resets to identity orientation.
- **Eliminated scan/reveal ring animation:** mesh outputs appear instantly on load with no staging animation.
- **Modernized TripoSR download endpoint search:** directory-agnostic + format-agnostic search across all output subdirs, replacing hardcoded paths.
- **Fixed hardcoded output filenames in adapters:** all 17 adapters now use `get_versioned_output_path()` instead of hardcoded `model_prefix_seed.ext` filenames.

## 2026-11-30

- **Workspace output lifecycle:** removed the obsolete mesh Preview/Keep/Discard flow and database cleanup methods. Mesh adapters now write operation outputs inside the workspace and publish them into their final folders; base-mesh regeneration retains immutable `_v002` versions. Orientation uploads no longer stage in `storage/temp`, and workspace texture painting creates a durable operation record.
- **Direct3D-S2 refiner toggle:** `remove_interior` is a manifest-driven advanced toggle, default false. The 512 path skips the refiner's ~8 GiB dense 512³ volume (fits 16 GB GPUs); 1024 keeps the native refiner chain. The vendored 512 stage now honors the flag, and 1024 runs forward the UI's 512 sampler profile so its seed stage is controllable.
- **Model parameters across all panels:** `ModelAdvancedParams` now renders manifest-driven parameters (slider/toggle/pills/select/number from `capabilities.parameter_ui` + `default_parameters`) below existing settings in the advanced flyout of Texture, Rigging, Segmentation, UV, Remesh, and Animation panels. Existing per-panel settings are untouched; new YAML parameters render automatically with no code change.
- **image_to_3d output publish fix:** `image_to_3d` added to `tool_op_map` in `multiprocess_scheduler.py` so generated meshes are published to `workspace/mesh/` instead of being stranded in `.operations/`, fixing 404 on the job download endpoint.
- **Generate panel UX:** removed duplicate loading spinner (card progress is single source of truth), glass-mask styling on Cancel button.
- **Native tooltips replaced:** all HTML `title=` attributes across workspace panels replaced with `SimpleTooltip` (Radix-based) for consistent modern tooltips.
- **Asset panel polish:** asset cards increased in height, top-right zoom/delete buttons grouped into a single non-overlapping hover-activated row, clean dark-surface look.
- **Unified image-to-3D generation** under the image_to_3d feature and generate operation. Raw/textured output is selected through texture_enabled and model capability metadata; model adapters and the separate mesh-painting endpoint remain intact.


## Documentation policy

Keep only recent, meaningful entries here. Detailed architecture decisions belong in Docs/DECISIONS.md; current implementation facts belong in Docs/MEMORY.md.

# Changelog

Recent implementation notes for the dev branch. This is a concise project log, not a full commit history.

## 2026-12-02

- **Environment and hologram controls:** expanded the viewport settings popover with environment presets, strength, rotation, auto-rotate, and active-hologram speed/strength/opacity/color controls, all wired to the live Three.js scene.
- **Disabled live viewport shadows:** removed Three.js shadow maps, shadow-casting/receiving flags, and the ground shadow catcher while retaining studio lighting and server-generated thumbnail shadows.
- **Simplified generation feedback:** removed the interactive particle logo/point-cloud intro from the live viewport; the Generate panel now labels the expected textured or untextured 3D model above its progress bar.
- **Stage 2 preview removal & workspace performance optimization:** removed intermediate mesh previews across backend adapters and queues, then removed the temporary frontend particle intro in the simplified generation feedback update above. Optimized `MeshViewer.tsx` (scratch quaternions, 30Hz `CAMERA_QUATERNION_SYNC`, static matrix freeze, rect cache) and `WorkspaceContext.tsx` (`activeJobPollKey` polling stability, unchanged-state guards) to eliminate frame drops.
- **Hologram shading mode:** added Tripo-style `hologram` shading to `ViewportToolOverlay.tsx` and a shared `THREE.ShaderMaterial` in `MeshViewer.tsx` (double-sided Fresnel rim glow, world-space scanlines, scan sweep, zero idle overhead, clean disposal).
- **Workspace panel UI fixes:** fixed `TopHeader.tsx` pill popover clipping, `RightAssetsPanel.tsx` card framing, `GeneratePanel.tsx` / `TexturePanel.tsx` 4-resolution grid highlight (`512`/`1K`/`2K`/`4K`), and duplicate/overflowing status text in `GeneratePanel.tsx` / `JobProgressStage.tsx`.
- **MeshViewer-matched mesh thumbnails:** updated `backend/core/utils/thumbnail_utils.py` to render meshes over `MeshViewer`'s `#5c5c5c` → `#000000` elliptical radial gradient with a soft contact shadow (removing the flat gray floor slab), preserve scene transforms/materials/vertex colors, and tighten camera angle/zoom (`elevation=16°`, `azimuth=25°`).

## 2026-12-01

- **High-quality mesh thumbnails:** shared upload/generation renderer now uses bounds-fitted orthographic framing, 2× supersampling, directional studio lighting and contact shadows; the no-EGL fallback rasterizes shaded mesh faces with a soft silhouette shadow instead of a vertex-only point cloud.


- **Studio UI alignment & interactive viewport polish:** unified `app/globals.css` to pure neutral `0 0% ...` dark tokens (`--surface-0` `5%`, `--surface-1` `9%`, `--surface-2` `13.5%`), `#f9cf00` `--primary` CTAs (`.studio-cta-primary` glow/sheen, `.studio-progress-shimmer`), `#503be3` `--accent` upload/export highlights, and `.studio-top-white-veil` top atmospheric sheen. Fused the `54px` left rail (with upgraded `Studio*` Hugeicons and `-28deg` hover tilt) and `248px` tool panels inside `#left-fused-studio-dock`, slimmed `TopHeader` to `36px` (`md:h-9`), inset the right `Assets`/`Property` sliding pill tabs, removed redundant engine info cards from Retopo/Smart UV, set `MeshViewer` to a neutral `#5c5c5c` → `#000000` radial backdrop with brighter `--surface-2` tool docks, and synced `CameraTriad` live with `MeshViewer`'s camera quaternion (60fps ref slerp + drag-to-orbit).

- **Eliminated `.operations/` staging:** mesh and tool outputs now write directly to workspace subdirs (e.g. `<workspace_id>/mesh/`, `<workspace_id>/texture/pbr/`, `<workspace_id>/rigging/`) via `BaseModel.get_versioned_output_path()`. No `.operations/` directory, no hardcoded per-model filenames, no scheduler publish step. Applies to all adapters: generation, texture painting, retopology, UV, segmentation, rigging, animation, motion.
- **Removed hardcoded artifact filenames in download/API endpoints:** `file_upload.py`, `system.py`, and `multipart_scheduler.py` now use `WorkspaceStorageManager.find_artifact_in_workspace()` to dynamically locate versioned output files (e.g. `<workspace_id>.glb`, `<workspace_id>_v002.glb`) instead of hardcoded `mesh.glb`, `rigged.glb`, or `rigged.fbx`. Job download and artifact selection are extension-agnostic.
- **Workspace archive/export (`.tar.gz`):** new `GET /api/v1/system/workspaces/{workspace_id}/archive` endpoint builds a tar.gz in a unique temp dir and cleans it up with a `BackgroundTask`, so exporting no longer stops the frontend or backend. Categories are explicit (`include=`), default mesh + texture, and `game_ready`/`master`/`source` are never included; thumbnails are only added when selected. The asset panel now has two stacked sections: **Individual Download** (format selector that converts `glb`/`obj`/`stl`/`ply` on demand from the stored mesh, filename preview, loading guard) and **Archive Workspace** (category checkboxes, selected-count line, `.tar.gz` download). The export dialog's "Complete Asset ZIP" now produces the same workspace archive instead of relying on a ZIP artifact most assets never had.
- **Smart 3-point lighting system:** four lighting presets (studio, warm, cool, neutral) with per-light intensity/color controls, auto-detected quality tier (low/medium/high) for shadow map size/pixel ratio/tone mapping, smooth intensity transitions via state machine interpolation, no gimbal lock (quaternion-only math). The four overlay tone buttons now drive these presets: instant key/fill/rim colour plus interpolated intensity/exposure/tone-mapping.
- **Orientation state machine:** quaternion-based slerp interpolation for mesh orientation (no Euler angles, no gimbal lock), applies around mesh world-center (no sinking/drifting), XYZ gizmo visual feedback highlights active axis, camera preset resets to identity orientation.
- **Eliminated scan/reveal ring animation:** mesh outputs appear instantly on load with no staging animation.
- **Modernized TripoSR download endpoint search:** directory-agnostic + format-agnostic search across all output subdirs, replacing hardcoded paths.
- **Fixed hardcoded output filenames in adapters:** all 17 adapters now use `get_versioned_output_path()` instead of hardcoded `model_prefix_seed.ext` filenames.
- **Asset panel download/archive UI:** upload card layout polished (upload icon moved right beside Browse text), asset cards now show border glow on selection (no separate tick icon), download/archive sections with category selection, preview, and format controls.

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

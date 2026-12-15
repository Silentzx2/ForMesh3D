# Changelog

This log records recent shipped changes. Older implementation detail belongs in Git history.

## 2026-12-15: TaoFlowForge thin native adapter and no-texture request clamp

- Rebuilt `backend/adapters/taoflowforge/taoflowforge_adapter.py` as a thin CUDA-required wrapper over vendored `TaoFlowForgePipeline.iter_run()`, preserving predicted Stage-2 topology, upstream hole-fill/orientation repair, and geometry-only normalized GLB output; it resolves stage checkpoints and optional local DINOv3/RMBG assets without downloading, honors scheduler low-VRAM placement via upstream `offload`, reports stage progress, validates the exported GLB, and removes the deleted `patcher.taoflowforge` dependency and stale env step overrides.
- Added `.last_hidden_state` output compatibility to the standalone DINOv3 shim (`backend/utils/dinov3_vit.py`) so upstream `DinoConditioner` works with transformers 4.44.2; updated `backend/config/models/taoflowforge_image_to_3d.yaml` to upstream revision `2de101ea...` with `parameters: {}`, and enabled `taoflowforge_image_to_3d` in `backend/config/models.yaml` with GLB-only output, `low_vram_supported: true`, and verified capabilities; GPU runtime/weights and upstream topology quality remain unvalidated on this host.
- Fixed `buildGenerationParameters.ts` so models with `supports_texture: false` always send `texture_enabled: false` even when workspace defaults enable texture globally.

## 2026-12-15: Pixal3D native adapter rebuild (`image_to_3d`)

- Rebuilt `backend/adapters/pixal3d/pixal3d_adapter.py` as a thin CUDA-required wrapper around vendored `Pixal3DImageTo3DPipeline.run()` + `o_voxel.postprocess.to_glb()`, preserving camera-aware projection conditioning, native PBR GLB output, and upstream low-VRAM CPU offload; backend selection stays native on `sm >= 80`, and missing checkpoints/CUDA fail explicitly.
- Replaced the Pixal3D parameter schema with upstream `pipeline_type` (`1024_cascade`/`1536_cascade`), `max_num_tokens`, `preprocess_image`, `low_vram`, `fov_degrees`, and per-stage sampler steps/guidance; the adapter applies the official `inference.py` sampler overrides (`guidance_rescale`/`rescale_t`) and reuses the shared texture-size and mesh-validation helpers.
- Updated `backend/config/models.yaml` for native PBR/textured output (`raw_mesh: false`, `texture_generation: true`, `supports_pbr: true`, `native_pbr: true`, 1K/2K/4K texture options, `low_vram_requirement: 10240`, GLB-only output) and fixed `image_to_3d` job inputs so an omitted `low_vram` uses the schema default instead of sending `null`.

## 2026-12-15: TRELLIS.2 native adapter rebuild (`image_to_3d` and `image_mesh_painting`)

- Rebuilt `backend/adapters/trellis2/trellis2_adapter.py` as a thin lifecycle/forwarding wrapper around vendored `Trellis2ImageTo3DPipeline.run()` + `o_voxel.postprocess.to_glb()` (`Trellis2ImageTo3DAdapter`) and `Trellis2TexturingPipeline.run(..., config_file="texturing_pipeline.json")` (`Trellis2ImageMeshPaintingAdapter`), keeping `sm >= 80` backends native and failing explicitly on missing checkpoints or missing CUDA.
- Aligned `backend/config/models.yaml`, `backend/config/models/trellis2_image_to_3d.yaml`, and `backend/config/models/trellis2_image_mesh_painting.yaml` with upstream signatures/capabilities (`raw_mesh: false`, `texture_generation: true`, `supports_pbr: true`), fixed `_schedule_image_mesh_painting` in `backend/api/routers/mesh_generation.py` so model-owned `resolution` schemas are not clobbered by `texture_resolution`, and cleared stale `modelParameters` on model switch in `features/workspace/Panels/TexturePanel.tsx`.

## 2026-12-15: Workspace UI refresh (Tripo-referenced typography, rail icons, panel rhythm)

- Switched the workspace UI face to `Plus Jakarta Sans` (`--font-ui` in `app/layout.tsx`, consumed by `--font-sans`) while keeping `JetBrains Mono` for ids/seeds/badges; the previous Inter stack is gone.
- Replaced the mixed Hugeicons/lucide tool glyphs with one Phosphor family behind the existing `components/icons/hugeicons-components.tsx` facade: filled 20px rail icons (Model cube, Segment shapes, Retopo quad grid, Smart UV unwrap corners, Texture brush, PBR Bake oven, Rig bone, Animate run, LOD stack, Collision bounds, Nodes graph, Assets folder, Logs terminal), `--primary` fill plus soft glow when active, `zinc-400` otherwise.
- Normalized every tool-panel header to one rhythm (`py-3 px-3.5`, hairline, 24px primary-tinted icon chip, 13px semibold title, mono capability badge) and tool bodies to `p-3.5`; Generate/Refine adopted the same bordered header instead of their bespoke light header, and rail rows use `py-3` in a 60px rail.
- Fixed rail child disclosure so a nested tool reached from the palette or a deep link always reveals its own row even after the parent was manually collapsed.
- Removed glassmorphism from the workspace chrome: top header is now solid `surface-3` with a hairline border and inset highlight, HUD pills/tooltips/dropdowns use solid surfaces, `backdrop-blur` is limited to modal/drawer scrims, and the LOD panel now shares the panel (`surface-2`) background instead of the rail surface. Also dropped the dead `GlassCard`/`MetricCard` components plus unused glass/appearance tokens and duplicated `blur-*`/`scrollbar-thin`/`spotlight` CSS (~82 lines removed from `app/globals.css`).
- Added `ActiveMeshBar dropZoneWhenEmpty` so LOD and Collision show the same dashed drag-and-drop / click-to-upload mesh target as Generate instead of a text-only empty state, and deleted the unused root `app/loading.tsx` spinner (panels keep their own skeletons).

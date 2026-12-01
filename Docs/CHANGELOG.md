# Changelog

Recent implementation notes for the dev branch. This is a concise project log, not a full commit history.

## 2026-12-01

- **Eliminated `.operations/` staging:** mesh and tool outputs now write directly to workspace subdirs (e.g. `<workspace_id>/mesh/`, `<workspace_id>/texture/pbr/`, `<workspace_id>/rigging/`) via `BaseModel.get_versioned_output_path()`. No `.operations/` directory, no hardcoded per-model filenames, no scheduler publish step. Applies to all adapters: generation, texture painting, retopology, UV, segmentation, rigging, animation, motion.
- **Removed hardcoded artifact filenames in download/API endpoints:** `file_upload.py`, `system.py`, and `multipart_scheduler.py` now use `WorkspaceStorageManager.find_artifact_in_workspace()` to dynamically locate versioned output files (e.g. `<workspace_id>.glb`, `<workspace_id>_v002.glb`) instead of hardcoded `mesh.glb`, `rigged.glb`, or `rigged.fbx`. Job download and artifact selection are extension-agnostic.

## 2026-11-30

- **Workspace output lifecycle:** removed the obsolete mesh Preview/Keep/Discard flow and database cleanup methods. Mesh adapters now write operation outputs inside the workspace and publish them into their final folders; base-mesh regeneration retains immutable `_v002` versions. Orientation uploads no longer stage in `storage/temp`, and workspace texture painting creates a durable operation record.
- **Direct3D-S2 refiner toggle:** `remove_interior` is a manifest-driven advanced toggle, default false. The 512 path skips the refiner's ~8 GiB dense 512³ volume (fits 16 GB GPUs); 1024 keeps the native refiner chain. The vendored 512 stage now honors the flag, and 1024 runs forward the UI's 512 sampler profile so its seed stage is controllable.
- **Model parameters across all panels:** `ModelAdvancedParams` now renders manifest-driven parameters (slider/toggle/pills/select/number from `capabilities.parameter_ui` + `default_parameters`) below existing settings in the advanced flyout of Texture, Rigging, Segmentation, UV, Remesh, and Animation panels. Existing per-panel settings are untouched; new YAML parameters render automatically with no code change.
- **image_to_3d output publish fix:** `image_to_3d` added to `tool_op_map` in `multiprocess_scheduler.py` so generated meshes are published to `workspace/mesh/` instead of being stranded in `.operations/`, fixing 404 on the job download endpoint.
- **Generate panel UX:** removed duplicate loading spinner (card progress is single source of truth), glass-mask styling on Cancel button.
- **Native tooltips replaced:** all HTML `title=` attributes across workspace panels replaced with `SimpleTooltip` (Radix-based) for consistent modern tooltips.
- **Asset panel polish:** asset cards increased in height, top-right zoom/delete buttons grouped into a single non-overlapping hover-activated row, clean dark-surface look.


## 2026-11-29

- **Direct3D-S2 marked unstable:** the adapter and upstream source are retained, but the model is disabled in models.yaml and excluded from normal model selection until the complete refiner → VAE decode → mesh extraction path is reliable.
- **Scheduler offload behavior:** removed the scheduler's forced CPU-only override for cpu_offload; resource planning remains responsible for selecting a valid placement. Commit: 1edc0bb833c96a536ca3c7dca0cfdd4554902cc1.
- **Model-owned advanced parameters:** the system models endpoint exposes manifest defaults and capabilities; the floating flyout renders model-specific controls from metadata.
- **Workspace flyout positioning:** the advanced flyout accounts for the left workspace panel's open/collapsed width.

## Documentation policy

Keep only recent, meaningful entries here. Detailed architecture decisions belong in Docs/DECISIONS.md; current implementation facts belong in Docs/MEMORY.md.

## 2026-11-30

- Unified image-to-3D generation under the image_to_3d feature and generate operation. Raw/textured output is selected through texture_enabled and model capability metadata; model adapters and the separate mesh-painting endpoint remain intact.

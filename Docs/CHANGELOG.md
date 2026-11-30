# Changelog

Recent implementation notes for the dev branch. This is a concise project log, not a full commit history.

## 2026-11-30

- **Workspace output lifecycle:** removed the obsolete mesh Preview/Keep/Discard flow and database cleanup methods. Mesh adapters now write operation outputs inside the workspace and publish them into their final folders; base-mesh regeneration retains immutable `_v002` versions. Orientation uploads no longer stage in `storage/temp`, and workspace texture painting creates a durable operation record.
- **Direct3D-S2 refiner toggle:** `remove_interior` is a manifest-driven advanced toggle, default false. The 512 path skips the refiner's ~8 GiB dense 512³ volume (fits 16 GB GPUs); 1024 keeps the native refiner chain. The vendored 512 stage now honors the flag, and 1024 runs forward the UI's 512 sampler profile so its seed stage is controllable.

## 2026-11-29

- **Direct3D-S2 marked unstable:** the adapter and upstream source are retained, but the model is disabled in models.yaml and excluded from normal model selection until the complete refiner → VAE decode → mesh extraction path is reliable.
- **Scheduler offload behavior:** removed the scheduler's forced CPU-only override for cpu_offload; resource planning remains responsible for selecting a valid placement. Commit: 1edc0bb833c96a536ca3c7dca0cfdd4554902cc1.
- **Model-owned advanced parameters:** the system models endpoint exposes manifest defaults and capabilities; the floating flyout renders model-specific controls from metadata.
- **Workspace flyout positioning:** the advanced flyout accounts for the left workspace panel's open/collapsed width.

## Documentation policy

Keep only recent, meaningful entries here. Detailed architecture decisions belong in Docs/DECISIONS.md; current implementation facts belong in Docs/MEMORY.md.

## 2026-11-30

- Unified image-to-3D generation under the image_to_3d feature and generate operation. Raw/textured output is selected through texture_enabled and model capability metadata; model adapters and the separate mesh-painting endpoint remain intact.

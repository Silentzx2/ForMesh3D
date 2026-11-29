# Changelog

Recent implementation notes for the dev branch. This is a concise project log, not a full commit history.

## 2026-11-29

- **Direct3D-S2 marked unstable:** the adapter and upstream source are retained, but the model is disabled in models.yaml and excluded from normal model selection until the complete refiner → VAE decode → mesh extraction path is reliable.
- **Scheduler offload behavior:** removed the scheduler's forced CPU-only override for cpu_offload; resource planning remains responsible for selecting a valid placement. Commit: 1edc0bb833c96a536ca3c7dca0cfdd4554902cc1.
- **Model-owned advanced parameters:** the system models endpoint exposes manifest defaults and capabilities; the floating flyout renders model-specific controls from metadata.
- **Workspace flyout positioning:** the advanced flyout accounts for the left workspace panel's open/collapsed width.

## Documentation policy

Keep only recent, meaningful entries here. Detailed architecture decisions belong in Docs/DECISIONS.md; current implementation facts belong in Docs/MEMORY.md.

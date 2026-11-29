# Change Log

**2026-11-29 (Low-first advanced settings)** – Model-specific advanced settings now start on each model's lowest yaml-derived profile; changing to a higher value shows a VRAM/OOM warning. Values reset on model switch and hard refresh. Flyout has proper close/focus/live-region behavior; model params are validated at the API boundary. Submodule clone now shows `--progress`. API docs cover `default_parameters`.

**2026-11-29 (Model-aware advanced parameters)** – Added a reusable floating advanced flyout driven by each model's `default_parameters` and `capabilities` from `/api/v1/system/models`. UI values now survive scheduler strip sets when the key is model-owned; yaml defaults fill gaps and adapter fallbacks remain the last layer. Native range/checkbox controls use design tokens only. FlashVDM and RealESRGAN toggles are applied per request in the Hunyuan3D-2.1 adapter; stale params are cleared on model switch.

**2026-11-29 (Direct3D-S2 integration)** – Added Direct3D-S2 (NeurIPS 2025, MIT) sparse-SDF image-to-3D: vendored upstream source, thin adapter with `sdf_resolution` 512/768/1024 from `models.yaml`, pre-Ampere fail-fast patcher, `udf_ext` CUDA build in install.sh, weights entry in download manager and manager.sh, and full documentation.


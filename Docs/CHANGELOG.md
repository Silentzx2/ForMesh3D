# Change Log

**2026-11-29 (Yaml-driven parameter controls)** – All advanced widgets, ranges, options and low defaults now come from each model's `capabilities.parameter_ui` in `models.yaml`. No hardcoded slider ranges remain; nested sampler profiles render as sliders. All workspace Advanced panels share one right-side flyout.

**2026-11-29 (Low-first advanced settings)** – Model-specific advanced settings now start on each model's lowest yaml-derived profile; changing to a higher value shows a VRAM/OOM warning. Values reset on model switch and hard refresh. Flyout has proper close/focus/live-region behavior; model params are validated at the API boundary. Submodule clone now shows `--progress`. API docs cover `default_parameters`.

**2026-11-29 (Model-aware advanced parameters)** – Added a reusable floating advanced flyout driven by each model's `default_parameters` and `capabilities` from `/api/v1/system/models`. UI values now survive scheduler strip sets when the key is model-owned; yaml defaults fill gaps and adapter fallbacks remain the last layer. Native range/checkbox controls use design tokens only. FlashVDM and RealESRGAN toggles are applied per request in the Hunyuan3D-2.1 adapter; stale params are cleared on model switch.


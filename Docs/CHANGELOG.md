# Change Log

**2026-11-29 (Flyout placement)** – Advanced flyout now opens just right of the left workspace panel using `--workspace-flyout-left`, adapting to collapsed/expanded panels instead of hiding behind the right inspector.

**2026-11-29 (Yaml-driven parameter controls)** – All advanced widgets, ranges, options and low defaults now come from each model's `capabilities.parameter_ui` in `models.yaml`. No hardcoded slider ranges remain; nested sampler profiles render as sliders. All workspace Advanced panels share one right-side flyout.

**2026-11-29 (Low-first advanced settings)** – Model-specific advanced settings now start on each model's lowest yaml-derived profile; changing to a higher value shows a VRAM/OOM warning. Values reset on model switch and hard refresh. Flyout has proper close/focus/live-region behavior; model params are validated at the API boundary. Submodule clone now shows `--progress`. API docs cover `default_parameters`.


# Change Log

**2026-11-29 (Direct3D-S2 refiner toggle)** – `remove_interior` is now a yaml-driven advanced toggle, **off by default**: the 512 path skips the ~8 GiB dense refiner so 16 GB GPUs fit, while 1024 keeps the native refiner chain. The 512 stage in the vendored pipeline now honors the flag instead of hardcoding `True`; 1024 runs also forward the UI's 512 sampler profile so its seed stage is controllable.

**2026-11-29 (Flyout placement)** – Advanced flyout now opens just right of the left workspace panel using `--workspace-flyout-left`, adapting to collapsed/expanded panels instead of hiding behind the right inspector.

**2026-11-29 (Yaml-driven parameter controls)** – All advanced widgets, ranges, options and low defaults now come from each model's `capabilities.parameter_ui` in `models.yaml`. No hardcoded slider ranges remain; nested sampler profiles render as sliders. All workspace Advanced panels share one right-side flyout.


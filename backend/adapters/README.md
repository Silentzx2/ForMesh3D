# Model Adapters Directory

This directory contains thin, worker-scoped runtime adapters bridging ForMesh3D's scheduler to pinned upstream pipelines in `backend/thirdparty/`.

## Binding Rules

- **Keep adapters thin & immutable during schema/UI refactors:** Do not add custom inference pipelines, duplicated model algorithms, or adapter-side parameter schema registries.
- **Direct upstream usage:** Resolve local weights via `backend/core/utils/upstream.py` (`resolve_pretrained`, `use_thirdparty`), apply any worker-scoped compatibility patch from `patcher/<model-name>/` only when required, and invoke the upstream pipeline directly.
- **YAML-to-adapter contract:** Parameter defaults, types, bounds, options, and UI metadata live exclusively in `backend/config/models/<model_id>.yaml`. Use `adapter_path` in the parameter YAML when the adapter expects a nested or differently named key in `inputs`.
- **Unsupported upstream parameters:** If an upstream pipeline supports an argument that the current adapter does not forward, do not expose it as a working UI/YAML control; record it as unsupported/blocked until an explicit adapter-scoped change is approved.

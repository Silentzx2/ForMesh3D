# Model Adapters

Adapters bridge the scheduler to pinned upstream pipelines under `backend/thirdparty/`. They run in model workers and publish outputs through the existing workspace lifecycle.

## Adapter responsibilities

- Resolve model checkpoints through `backend/core/utils/upstream.py`.
- Enter the correct pinned third-party source context.
- Apply a patch from `patcher/<model-name>/` only when that model requires it.
- Call the upstream implementation and normalize its result for the existing output lifecycle.
- Return only artifacts and metadata required by the scheduler.

## Parameter contract

The parameter schema belongs in `backend/config/models/<model_id>.yaml`. The manifest references that file. Do not add another adapter-side or UI-side parameter registry.

Only expose a parameter after verifying that the selected adapter reads and forwards it. Use `adapter_path` when a YAML key needs a different input path. Keep upstream defaults when optional values are omitted.

## Change rules

Keep adapters thin. Do not copy upstream algorithms, add custom inference pipelines, duplicate validation helpers, or refactor sibling adapters as part of a schema/UI task. Add focused adapter tests when forwarding behavior changes.
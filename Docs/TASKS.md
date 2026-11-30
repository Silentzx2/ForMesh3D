# Active Task Tracker

> **Audited:** 2026-11-29  
> This file contains current follow-ups and known limitations only. Completed historical plans and stale line-number audits have been removed.

## Current status

| Area | Status | Notes |
|---|---|---|
| Workspace persistence | Implemented | SQLite owns workspace, asset, job, and operation state. |
| Model manifest and parameter UI | Implemented | Model availability and advanced controls are manifest-driven. |
| Single-worker runtime | Implemented | API process owns scheduler/worker lifecycle. |
| Multi-worker runtime | Implemented | Redis-backed queue coordination and separate scheduler path. |
| Workspace assets and versions | Implemented | Asset identity and operation lineage are persisted. |
| Motion clip service | Implemented | Bounded NPZ parsing and normalized MotionClipV1 API. |
| Direct3D-S2 | Unstable / disabled | Retained in source and registry; not offered in normal model selection. |
| Full GPU inference validation | Environment-dependent | Requires installed checkpoints and supported hardware. |

## Known limitations and follow-ups

1. **Direct3D-S2 reliability:** keep disabled until the complete upstream pipeline—including its refiner, VAE decoding, and final mesh extraction—has been verified end-to-end with valid output geometry. Do not treat partial intermediate output as a completed mesh. The 512 refiner is now default-off (its dense 512³ volume needs ~8 GiB extra); 1024 still needs ≥24 GB VRAM. A manual 512 run with the refiner disabled completed, but recorded GPU/version/parameter/output validation is still required before re-enabling.
2. **GPU validation:** CI uses CPU-friendly contract tests. Record actual GPU model, VRAM, driver/CUDA/PyTorch versions, checkpoint revision, parameters, and output validation when claiming model support.
3. **Motion semantics:** validate coordinate handedness and physical translation units against real output from the supported ARDY checkpoint before documenting stronger guarantees.
4. **Documentation drift:** when an API, route, model enablement, or storage contract changes, update its owning document in the same implementation change.
5. **Model parameter flyout on all workspace panels:** currently only GeneratePanel shows the selected model's parameters in the advanced flyout. Add the same model-parameter section (from models.yaml default_parameters + capabilities.parameter_ui) plus a small usage-steps guide (scale, etc.) below each panel's own settings on Texture, Remesh/Retopology, UV, Segmentation, Rigging, and Animation panels. Each page's existing settings stay untouched; the model-parameter block is an additive section in the same flyout. Do not implement yet — document only.

## Guardrails

- Do not delete disabled adapters or third-party sources merely because they are not selectable.
- Do not remove generation endpoints, scheduler/worker logic, upload routes, workspace operations, or compatibility aliases as documentation cleanup.
- A route without a frontend caller is not automatically dead; check scripts, external-client compatibility, and tests before removing it.
- Keep SQLite as the source of truth for workspace/asset/operation state.
- Keep inference execution and asset persistence as distinct lifecycle stages.
- Use the current CI workflows rather than copied historical test commands.

## Verification commands

Frontend:

~~~bash
bun install --frozen-lockfile
bun run test
bun run lint
bun test
bun run build
~~~

Backend: follow .github/workflows/backend-runtime-ci.yml for the exact compile and test matrix. GPU inference validation is a separate hardware-dependent check.

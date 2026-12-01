# Architecture Decisions

> **Updated:** 2026-11-29  
> Keep current decisions that materially constrain implementation. Superseded implementation history belongs in Git.

## ADR-119 — Workspace export is tar.gz; mesh formats convert on demand (2026-12-01)

**Context:** The old export offered a format list and a ZIP bundle. The backend only served files that already existed, so a non-existent format produced a renamed file or a 404, and the ZIP path depended on a saved artifact that most assets never had.

**Decision:**

1. `GET /workspaces/{workspace_id}/archive` is the only bundle format: `.tar.gz`, built in a unique temp dir and cleaned up by a `BackgroundTask` so the frontend/backend stay up during export.
2. Archive categories are explicit (`include=`) and default to mesh + texture; `game_ready`, `master`, and `source` are never included. Thumbnails are only included when that category is selected.
3. Individual download serves the requested mesh format: `glb`/`obj`/`stl`/`ply` are converted on demand with trimesh when no exact file exists (OBJ/STL/PLY are geometry-only; GLB embeds textures), and `gltf`/`fbx` are served only when already present. Conversion runs in a threadpool, writes to `storage/temp`, is cleaned by a `BackgroundTask`, and never persists a new workspace artifact.

## ADR-118 — Direct3D-S2 temporarily disabled as unstable (2026-11-29)

**Context:** Direct3D-S2 output reliability is not established. Partial/intermediate geometry is not sufficient evidence that the full generation path is healthy; the refiner, VAE decode, and final mesh extraction must all execute successfully.

**Decision:**

1. Retain the adapter, third-party source, patcher, and manifest entry.
2. Set the manifest entry to enabled=false so it is not offered as a normal model choice.
3. Mark the model description/metadata as unstable; do not claim the model is removed or fixed.
4. Re-enable only after end-to-end inference produces valid, non-empty mesh output consistently on supported hardware.

**Update (2026-11-30):** the 512 refiner is now an opt-in manifest toggle (`remove_interior`, default false) so 16 GB GPUs can complete the 512 path; 1024 keeps the native refiner chain. Re-enablement still requires recorded end-to-end validation (GPU/VRAM, driver/CUDA/PyTorch, checkpoint, parameters, output geometry).

## ADR-117 — Model-owned advanced parameters and precedence (2026-11-29)

**Context:** Model controls must not be hardcoded per model in the frontend, and request-supplied model settings must reach the selected adapter.

**Decision:**

1. backend/config/models.yaml owns model defaults, capabilities, and parameter_ui metadata.
2. /api/v1/system/models returns default_parameters and capabilities.
3. ModelAdvancedParams.tsx renders supported controls in the existing floating advanced flyout.
4. Parameter precedence is request/UI value → manifest default → adapter fallback. Scheduler filtering must preserve declared model-owned keys.

## ADR-115 — UniRig alongside SkinTokens (2026-11-28)

**Context:** The rigging workflow supports more than one model and must not replace the existing SkinTokens option.

**Decision:**

1. Keep unirig_auto_rigging registered as a separate enabled model.
2. Keep UniRig compatibility workarounds isolated under patcher/unirig/ and within its worker.
3. Expose model choice and model-specific settings through the existing Rigging panel and manifest-driven availability.

## Decision rules

- Verify current code and tests before extending or superseding an ADR.
- Do not turn an experimental/disabled model into a selectable model without a deliberate enablement change.
- Preserve modern GPU execution paths and isolate model-specific patches.

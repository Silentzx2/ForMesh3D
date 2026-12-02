# Active Architecture Decisions

## ADR-119 — Separate viewport mesh export from workspace archive (2026-12-02)

**Context:** The export modal mixed mesh formats, Game-Ready/Source Master/LOD variants, quick profiles, and an archive checkbox behind one shared action. Other panels also exposed direct mesh or artifact downloads, creating multiple export entry points and inconsistent behavior.

**Decision:**

1. The Mesh Viewer bottom-dock Export button is the only user-facing mesh-export entry point.
2. Its modal presents two independent actions: Single Mesh GLB (the active viewport object) and Workspace Archive (`.tar.gz`) with explicit category selection.
3. Remove Game-Ready, Source Master, LOD-package, export quick-profile, and duplicate mesh/file download UI from other panels and Job Details.
4. Keep dedicated animation clip, animated GLB, and motion-clip download controls in the Animation workflow.
5. Preserve backend job artifact routes and internal production/source selection for pipeline compatibility. They are not additional mesh-export UI.
6. Archive only files already persisted in the supported workspace categories. Do not claim missing assets are generated; add new categories only when the storage layout has a canonical persisted location.
7. The archive route enforces configured bearer API-key authentication and verifies the authoritative SQLite workspace record before reading the corresponding storage directory.

## ADR-120 — Source-scoped operation outputs use existing workspace records (2026-12-02)

**Context:** The viewport needs to show derived operation results for one selected source mesh without mixing workspace assets, creating a second asset registry, or loading mesh binaries before the user asks to view them.

**Decision:**

1. Scope every output query by workspace ID, source asset ID, and one allowlisted category (Retopology, Rigging, Segment, or Texture).
2. Resolve ancestry from the operation input asset and parent-operation links; do not infer lineage from filenames or job IDs.
3. Return only completed, saved operations and retained asset records whose files resolve inside the owning workspace.
4. Fetch category metadata on expansion, lazy-load per-asset thumbnails, and switch the active derived asset only through the existing WorkspaceContext selection lifecycle.
5. Keep the primary/source mesh in Assets and derived operation outputs in Outputs. Do not add a table, storage root, or parallel viewer.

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

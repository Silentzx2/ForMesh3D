# 00 — Scope and locked decisions

## 1. Objective

Provide a reliable, repeatable way to generate a bounded LOD chain from an existing selected mesh in the ForMesh3D Workspace. The result must be persisted as source-linked derived artifacts and be inspectable in the existing 3D viewer.

This is a specialist mesh-processing operation. It does not make the entire game-ready production pipeline complete.

## 2. Supported input scope

Initial supported classes:

- Static props.
- Static environment meshes.
- Static modular pieces only when the selected processor can preserve object/submesh boundaries and transforms.

Input format support is not assumed from the viewport loader list. M0/M1 must establish a format-by-format round-trip matrix for each candidate processor.

Unsupported until separately designed and tested:

- Skinned or deforming characters.
- Skeletons, skin weights, bind poses, morph targets and animation-linked geometry.
- Animated scene nodes or meshes whose transforms/animation must be rewritten.
- Any format or asset structure that cannot round-trip required data.
- Unsupported/non-finite or corrupt geometry that cannot be safely rejected or repaired under an explicit policy.

A skinned mesh must never silently fall through to static-mesh decimation.

## 3. LOD level model

- LOD0 represents the accepted source mesh. It is not a simplified copy and must not overwrite the source.
- LOD1, LOD2 and LOD3 are optional progressively lower-detail derived levels.
- The existing public artifact selectors are `lod0` through `lod3`; do not silently invent LOD4+.
- The UI level count is the total number of levels, including LOD0. Candidate choices are 2, 3 or 4 total levels. M0 must verify the current `lod_count` contract and preserve compatibility.
- A request for two total levels means LOD0 plus LOD1; four means LOD0 through LOD3.
- Do not create empty placeholder files or return a selector as successful when the corresponding artifact does not exist.
- Every requested lower level must have a strictly lower measured triangle count than its predecessor. If a processor cannot achieve that safely, fail the operation instead of fabricating counts or returning a duplicate level.

Reduction targets and quality tolerances are profile-driven. Exact numeric defaults are selected only after representative-fixture benchmarking; this plan does not invent unverified algorithm thresholds.

## 4. Source and artifact invariants

1. The input asset is resolved by its authoritative workspace asset identity, not by an arbitrary client filesystem path.
2. The source file and its canonical asset record remain unchanged.
3. LOD0 points to the source asset or its canonical source artifact. Avoid needless byte-for-byte duplication.
4. Each lower LOD is an operation-owned derived artifact with source and operation lineage.
5. Use existing canonical workspace storage helpers and path layout. Do not introduce a parallel storage root, temporary preview lifecycle, or guessed `master/` / `game_ready/` directories.
6. Validate staged outputs before publication.
7. Publish atomically through the existing persistence contract. A failed/cancelled operation must not expose an incomplete LOD chain as ready.
8. SQLite is authoritative for workspace, asset, job and operation state. Manifests are projections.
9. A generic model URL or source URL must never be promoted to an LOD artifact URL.
10. LOD-operation completion and LOD QA are not equivalent to overall game-ready status.

## 5. UI decisions

- New dedicated LOD panel within the existing Workspace. Reuse the existing specialist-panel layout and route/navigation patterns.
- Main panel: selected source summary, preset, total level count, required-preservation summary, primary Generate action, and operation/result summary.
- Advanced flyout: only settings whose effects are understood, implemented and validated.
- Main panel should fit its available panel area without a vertical scrollbar in the normal desktop layout.
- Avoid visible scrollbars in the flyout when content fits. If a small viewport genuinely requires overflow, use the existing accessible scroll container and never clip or hide required controls.
- Existing components and icon system only. No raw HTML-based custom UI, new design system or parallel dropdown implementation.
- No download button in the LOD panel. Use the existing Mesh Viewer bottom-dock Export flow.
- Hover help must also work on keyboard focus; no action may be available only through hover.

## 6. Explicit non-goals

Do not include:

- Collision generation or physics assets.
- PBR baking, material authoring or texture painting.
- General mesh editing, retopology or UV unwrapping redesign.
- Auto-rigging, skinning, animation, retargeting or character LOD.
- Unity/Unreal package generation or claims of engine-ready compatibility.
- Node Workflow Editor nodes or a new graph/queue system.
- Batch asset processing or asset assembly.
- New workspace, asset library, database, scheduler or persistence framework.
- A broad rewrite of `artifact_utils.py`, the global postprocessing dispatcher or Production Pipeline.
- UI redesign of other existing panels.
- Cleanup of unrelated code, docs, dependencies or workflows.

If the LOD service cannot use a truthful existing operation path, identify the minimal LOD-scoped gap in M0. Do not use this as permission to refactor the global production pipeline. Stop for owner approval if the required change crosses that boundary.

## 7. Dependency policy

Prefer the current installed and declared dependency set. The first candidates to verify are PyMeshLab, Trimesh, the existing glTF Transform/meshoptimizer package declarations and the current fast-simplification use. Their presence does not prove suitability.

No new dependency or version change without owner approval under `AGENTS.md`.

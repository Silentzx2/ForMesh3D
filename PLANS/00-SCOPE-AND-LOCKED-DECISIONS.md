# Scope and locked decisions

## Product outcome

Add a dedicated LOD Generation panel to the existing ForMesh3D Workspace. It operates on the currently selected persisted mesh asset and invokes a backend LOD service. The service produces separate derived LOD artifacts, validates them, and registers them through the existing workspace operation and persistence architecture. It extends the current Workspace; it does not introduce a new application shell or independent asset manager.

## First-release asset scope

Supported initial class:
- Static props.
- Static environment meshes.

The exact supported formats and scene structures must be determined by M0 after checking current loaders, round-trip behavior, and the selected processing implementation.

Explicitly unsupported:
- Skinned/deforming characters.
- Skeletons, skin weights, bind poses, morph targets, and animation-preserving simplification.
- Animated scenes or formats whose animation data cannot be preserved and verified.
- Unsupported multi-file/sidecar structures.
- Collision generation, PBR baking, UV unwrapping, retopology, rigging, and general mesh editing.

Unsupported input must return a clear result before processing. It must never be silently passed to a static decimator.

## LOD semantics

- LOD0 is the accepted source mesh. It is immutable and is not rewritten by this service.
- The user chooses one, two, or three lower-detail levels, corresponding to LOD1 through LOD3.
- M0 must verify the existing lod_count semantics. UI wording must explicitly say that the count excludes LOD0; request mapping must preserve compatibility with existing callers.
- Do not emit empty placeholder levels.
- Each requested lower level must have strictly fewer measured triangles than the previous level.
- Ratios and target budgets are profile-driven. Do not hardcode numerical ratios before inspecting existing configuration and validating representative assets.

## Attribute and scene preservation

Preserve, where supported:
- UV coordinates and texture-coordinate sets.
- Normals and tangents.
- Vertex colors.
- Material assignments and texture references.
- Submesh/object boundaries and material regions.
- Node transforms, pivots, scene hierarchy, and coordinate conventions.
- Required metadata and source lineage.

Preservation is mandatory. Do not expose an off-switch for required UV, material, transform, or attribute preservation. The UI may show a locked-on indicator. Optional algorithm-specific quality controls belong in Advanced only after they are verified.

If a format or geometry cannot preserve a required attribute, reject it or mark it unsupported. Do not silently strip attributes, merge material regions, or flatten scene transforms.

## Panel and flyout decisions

- Add one dedicated LOD Generation panel inside the existing Workspace panel/navigation architecture.
- Main panel: source asset summary, supported preset selector, lower-level count selector, required-preservation indicator, Generate action, and operation/result summary.
- Advanced flyout: detailed per-level reduction and verified algorithm-specific controls.
- Use existing project dropdown/listbox, numeric input, slider, toggle, button, tooltip, flyout/popover, progress, badge, and layout components. Exact component names/imports must be discovered in M0.
- No raw HTML controls, parallel component library, icon system, or style system.
- Use existing theme tokens, spacing, responsive breakpoints, and accessibility conventions.
- Avoid visible scrollbars in the main panel at normal supported viewport sizes. Never clip or hide required controls. On constrained viewports, reuse the existing responsive overlay/flyout behavior.

## Result and export ownership

The panel displays LOD status and metadata. It must not add per-LOD download actions or bypass the existing Mesh Viewer bottom-dock Export entry point. Level inspection must use the existing asset/viewer selection lifecycle if it can represent derived LODs; M0 must verify this. Downloads remain inside the existing export flow.

## Architecture ownership

Reuse the current API/authentication, scheduler/resource planner, canonical Job and Operation lifecycle, SQLite workspace/asset/job/operation records, workspace storage, artifact utilities/selectors, manifest projection, workspace state, asset selection, viewport, and export behavior.

The scheduler owns worker selection, CPU/GPU placement, resource admission, cancellation, and job lifecycle. SQLite is authoritative; filesystem manifests are projections.

## Production Pipeline boundary

The independent LOD operation must be truthful and complete by itself. Do not add it to a broad Production Pipeline orchestrator in this branch. Overall game-ready orchestration is deferred until individual services are implemented and individually verified.

## Acceptance

1. Source remains byte-for-byte or semantically unchanged, verified with an appropriate integrity check.
2. Every requested LOD exists, is non-empty, and has strictly lower measured triangle count than its predecessor.
3. Required attributes, material assignments, texture references, transforms, and supported scene boundaries remain valid.
4. Geometry quality is checked beyond triangle count, including silhouette/deviation or a documented metric/proxy.
5. Every artifact has actual metadata, source lineage, and operation lineage.
6. Persistence survives workspace reload; artifact resolution returns only real validated files.
7. Unsupported formats/classes and failures are explicit. No fake success or ready status.
8. UI uses existing components and works with keyboard, pointer, and constrained viewport layouts.
9. Export remains centralized in the existing Mesh Viewer Export action.
10. Final E2E exercises the real UI, API, worker, persistence, reload, and export path on a running server.

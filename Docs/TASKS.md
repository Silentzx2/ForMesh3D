# ForMesh3D Game Asset Production Roadmap

> Last audited: 2026-12-14
> Target branch: dev
> Audit baseline: ff3694e763dc93af7174ed62fa5fdf83e5936997
> Scope: turn the existing ForMesh3D workspace into a verifiable, engine-oriented game asset production workflow.
> Status: planning and implementation contract. This document change does not claim that the features below are implemented.

## 1. Product goal

ForMesh3D should let a user create or upload a 3D asset, prepare it for a target game engine, inspect the generated outputs, and export a package that can be imported and validated in Unity or Unreal Engine.

The target is not to reproduce the entire 3DGenStudio application. Use its published feature set as a product benchmark, but implement independently using ForMesh3D's existing architecture, upstream model adapters, and installed libraries. Never copy or vendor 3DGenStudio source code.

The work is split into four delivery phases:

1. Core game-ready processing: real LOD generation, collision generation, PBR baking, and backend QA.
2. Production authoring and engine export: practical mesh editing, texture editing, and engine-targeted export.
3. Advanced production workflows: extend the existing node editor, asset assembly, batch processing, and optional VFX capabilities.
4. Production verification: real engine import checks, performance budgets, regression coverage, and documentation.

Phase 1 and Phase 2 are the primary product targets. Phase 3 and Phase 4 remain in this roadmap so their contracts and dependencies are clear. Phase 0 below is a prerequisite: do not expose a feature as ready until its execution and persistence path is truthful.

## 2. Current implementation audit

Audit source: the dev branch at the baseline commit above. Findings below describe checked-in code, not a GPU benchmark or a successful game-engine import.

### 2.1 Existing working product surfaces to reuse

- Image-to-3D generation is routed through the unified generation API and registered model adapters.
- Mesh refinement, semantic segmentation, neural retopology, and UV unwrapping have dedicated API routes and workspace panels.
- Texture generation and image-guided mesh painting have a Texture panel and model capability-driven controls.
- Auto-rigging has UniRig and SkinTokens model routes and a Rigging panel.
- Motion generation, clip libraries, retargeting, preview, and animated GLB export exist in the Animation workflow.
- The browser viewport already uses Three.js. The frontend already has GLB, glTF, OBJ, STL, and PLY client exporters.
- A persistent workspace, SQLite-backed asset and operation records, artifact discovery, and a sequential React Flow node-workflow editor already exist.
- Existing export ownership is intentionally centralized in the Mesh Viewer bottom-dock Export action. Keep it that way. Animation clip and animated GLB downloads remain in the Animation workflow.

Do not rebuild generation, retopology, UV, rigging, animation, workspace persistence, the node editor, or the export entry point. Extend the current modules and contracts.

### 2.2 Present in request/UI contracts, but not proof of implementation

- The generation request already carries generate_lod, lod_preset, lod_count, physics_enabled, physics_config, topology_mode, and enable_postprocess fields.
- The file-download allowlist already recognizes lod0 through lod3, collision, qa_report, physics_json, and PBR map selectors.
- Workspace types can represent LOD URLs, collision, QA reports, PBR maps, and game-ready formats.
- Texture controls expose normal, roughness, metallic, and AO options.
- QualityBadge reads and displays supplied metrics and QA reports. It is a presentation component, not the backend geometry validator.
- These fields, selectors, UI controls, and types must not be treated as proof that the corresponding files are actually generated.

### 2.3 Confirmed blockers in the audited source

1. backend/config/system.yaml has postprocessing.enabled set to false by default. Its comment says default generation returns the raw extracted mesh without automatic postprocessing.
2. backend/core/utils/artifact_utils.py has a run_postprocess_job fallback that copies the incoming result and sets postprocess_status to completed and production_status to ready. It does not perform mesh processing.
3. The scheduler can route a production_mesh job to this fallback. If postprocessing is disabled or bypassed, the scheduler can also default production_status to ready without a completed QA gate.
4. persist_manual_mesh_result in artifact_utils.py currently returns the result without doing additional persistence.
5. backend/pipelines/mesh_guard.py has a 5-million-face safety ceiling. It is a viewport/resource guard, not a multi-level LOD builder. Its Trimesh reconstruction path must not be reused as a material-, UV-, skin-, or animation-preserving game LOD implementation.
6. features/workspace/components/QualityBadge.tsx derives its status from data supplied by the backend or asset record. It does not inspect mesh topology, UVs, materials, skeletons, or collision geometry itself.
7. features/workspace/types.ts can derive a game-ready URL from model_url or a generation job URL when a dedicated artifact URL is absent. A fallback URL must never be interpreted as proof of a completed game-ready build.
8. features/workspace/utils/clientExporters.ts exports GLB, glTF, OBJ, STL, and PLY. It does not currently implement FBX export.
9. Browser Draco preview/compression is explicitly disabled in features/workspace/lib/dracoPreview.ts because main-thread compression can block the UI and the previous encoder path depended on an unpinned CDN script. Do not re-enable that path.

The first implementation milestone must correct these execution, status, and artifact-truth problems before enabling the existing LOD/collision request controls.

## 3. Architecture and non-negotiable contracts

### 3.1 One processing lifecycle

Use the existing API, scheduler, job/operation lifecycle, and workspace storage. Do not create a second queue, second asset database, or parallel persistence system.

Expected flow:

1. Validate the input asset, workspace ownership, operation identity, requested profile, and model/tool readiness.
2. Create the existing durable operation/job record.
3. Run processing in a scheduler-managed worker. The scheduler remains the authority for resource placement and GPU admission.
4. Write every output to an operation-owned staging location under the canonical workspace.
5. Validate files and metadata before publishing them.
6. Atomically publish the artifacts and update the authoritative SQLite records.
7. Update the per-job artifact manifest as a filesystem projection. The manifest must never override SQLite ownership or status.
8. Return artifact URLs only for files that exist, are non-empty, are declared, and are associated with the correct workspace and operation.
9. On error or cancellation, clean only the current operation's staging outputs and retain the source asset.

Use the existing workspace and metadata/jobs manifest conventions. Do not reintroduce temporary preview/discard/keep flows or invent master/ and game_ready/ directories that conflict with the current canonical workspace layout.

### 3.2 Honest state and output contract

Execution status, persistence status, QA status, and production readiness are separate facts.

- queued: operation accepted but not running.
- processing: worker is running.
- completed: processing and required persistence completed.
- failed: processing or required persistence failed.
- cancelled: cancellation was accepted and cleanup completed.
- qa_passed: the required QA profile passed.
- qa_warn: the profile completed with non-blocking warnings.
- qa_failed: one or more blocking checks failed.
- ready: only valid after all required artifacts exist and all blocking QA checks pass.

Do not turn bypassed, skipped, unavailable, or unverified into ready. If optional processing is disabled, report bypassed or not_requested and keep the raw generated mesh clearly identified as raw. Never attach a game_ready URL to a raw mesh merely because a generic model_url exists.

A feature is available only when its implementation, required executable/model, output format, artifact persistence, and readiness checks are available on the current host. A registry entry or installed package alone is not readiness evidence.

### 3.3 Asset classes and engine profiles

Do not enforce one universal polygon or texture budget. Introduce a small, data-driven profile contract based on:

- target engine: Unity, Unreal, or engine-neutral;
- platform tier: mobile, desktop, or high-end;
- asset class: static prop, modular environment, foliage, deforming character, or other explicitly supported class;
- target triangle/vertex budget, material-slot budget, texture resolution, LOD count/ratios, collision policy, and required validation gates.

Defaults should be conservative and editable. A user-specified target must be reported alongside the actual result. Never claim that a requested polygon count was achieved unless the exported mesh is measured after processing.

## 4. Phase 0: unblock the real pipeline

**Priority: P0, required before Phase 1 is exposed as production-ready.**

### 4.1 Replace the postprocess placeholder with a real orchestrator

Primary files to inspect and update:

- backend/core/utils/artifact_utils.py
- backend/core/scheduler/multiprocess_scheduler.py
- backend/config/system.yaml
- backend/api/routers/mesh_generation.py
- features/workspace/utils/buildGenerationParameters.ts
- features/workspace/types.ts
- features/workspace/components/QualityBadge.tsx

Requirements:

- Replace the no-op postprocess fallback with a real, explicit pipeline dispatcher. A missing processor must fail or return unavailable; it must not report completed.
- Keep each processing stage small and independently callable: normalize/load, geometry inspection, requested processing, artifact validation, QA, and publish.
- Preserve the existing scheduler as the owner of worker selection, resource planning, GPU placement, cancellation, and job lifecycle.
- Separate optional stages from required stages. A stage that is not requested must not be represented as completed.
- Reject unsupported combinations before work starts. Example: a requested character LOD operation must not silently fall back to static-mesh decimation.
- Make the postprocessing configuration opt-in/availability semantics explicit. Do not enable a stub globally to make the UI appear active.
- Fix manual mesh operation persistence using the existing operation and workspace persistence contracts. Do not invent a second persistence authority.
- Ensure cancellation, worker failure, disk-full, invalid output, and SQLite write failure leave the source asset intact and do not publish partial artifacts.
- Ensure retries are idempotent with respect to the operation identity and do not overwrite artifacts belonging to another operation.
- Keep progress stage names and returned result fields aligned with the actual work performed.

Acceptance:

- A raw generation job is still usable and explicitly marked raw when postprocessing is not requested.
- A requested but unavailable stage returns a clear unavailable/failed state, not ready.
- A completed processing job has real output files and SQLite asset/operation records.
- A failed or cancelled job has no published partial game-ready artifact.
- Reloading the workspace shows the same persisted result and lineage.
- The API and frontend do not synthesize a game-ready URL from a raw output URL.

## 5. Phase 1: core game-ready processing

**Priority: P1, primary implementation target.**

Implement the following as real backend operations using existing operation/job infrastructure. Keep processing off the browser main thread.

### 5.1 LOD generation

Existing inputs and selectors: generate_lod, lod_preset, lod_count, and lod0 through lod3 artifact selectors. These currently describe a contract, not proof of generated LOD files.

Initial supported scope:

- Start with static props and static environment meshes.
- Generate LOD0 from the accepted source mesh, then a configurable lower-detail chain such as LOD1, LOD2, and LOD3.
- Support a disabled option and a bounded number of levels. Do not emit empty placeholder levels.
- Make reduction ratios or target budgets profile-driven. Enforce strictly decreasing triangle counts where a lower level is requested.
- Record actual triangle count, vertex count, geometric error or a documented proxy, material count, texture references, and source operation lineage for every level.
- Preserve UV coordinates, normals, tangents, vertex colors, material assignments, texture references, submesh boundaries, transforms, and scene hierarchy where supported.
- Verify silhouette and visual degradation on representative assets. Triangle count alone is not sufficient.
- Do not merge separate material regions or object parts unless the profile explicitly allows it.
- Preserve the original source as an immutable input. LOD outputs are derived assets.
- Character/skinned-mesh LOD is a separate capability. Do not run generic static decimation on skinned meshes. Preserve joint indices, weights, skeleton hierarchy, bind poses, morph targets, and animation compatibility or mark character LOD unavailable until verified.
- Avoid claiming LOD support for formats or mesh structures that the chosen processing library cannot round-trip.

Preferred implementation path:

1. Reuse PyMeshLab already declared in backend/requirements.txt for a controlled static-mesh decimation prototype. Verify the pinned runtime's available filters and whether texture/attribute preservation works for the supported input formats.
2. Reuse Trimesh for loading, scene inspection, statistics, and supported format conversion. Do not use the current 5M-face guard as the LOD generator.
3. Compare the current PyMeshLab route against the installed glTF Transform functions/meshoptimizer route for GLB scenes. Use the latter only in a server/worker context that preserves GLB scene, material, texture, and animation data. Do not run heavy simplification/compression on the browser main thread.
4. Select one canonical production path per supported asset class after fixture comparison. Avoid maintaining two competing pipelines for the same input type.
5. If an operation cannot preserve required attributes, fail or mark that format/class unsupported rather than exporting a damaged asset.

Useful existing libraries:

- PyMeshLab: already declared. Candidate for quadric/edge-collapse simplification and attribute-aware mesh processing. Confirm filter names and preservation behavior against the installed version before implementation.
- Trimesh: already declared and used. Use for scene/mesh I/O and statistics, not as proof of preservation for every GLB or skinned-mesh feature.
- fast-simplification: already declared and used by mesh_guard.py. Keep its current density-guard role separate from production LOD generation unless a dedicated preservation test proves it is suitable.
- @gltf-transform/core and @gltf-transform/functions: already declared in the frontend package. Candidate for glTF-specific processing only if it can run in a safe worker/server context with the complete asset structure preserved.
- meshoptimizer: already declared in the frontend package. Candidate for glTF mesh optimization and compression. Compression reduces transfer size; it does not by itself guarantee lower runtime draw cost or better game performance.

Acceptance:

- Every generated level exists, is non-empty, has lower measured complexity than the previous level, and is registered to the source asset and operation.
- Materials and UVs remain valid. No missing textures, lost submeshes, broken transforms, or unexpected material merging.
- The source mesh remains available and unchanged.
- Character LOD is either explicitly verified or clearly unsupported. It must never silently use the static path.
- LOD artifact selectors return the real artifact or a clear not_found/unavailable response.

### 5.2 Collision generation

Existing fields and selectors: physics_enabled, physics_config, collision artifact selector, and frontend generateCollision state. They must be connected to a real generator before they are described as supported.

Initial supported scope:

- Primitive fitting: box, sphere, capsule, and other primitives only where the shape can be measured reliably.
- Convex hull generation for simple static or dynamic objects.
- Convex decomposition for concave objects that need multiple convex pieces.
- Preserve source-to-collider transform and record the collider coordinate frame.
- Store collision output separately from render geometry. Do not replace the visible mesh with its collision proxy.
- Include part count, hull count, vertex/face counts, bounds, volume/error metrics where meaningful, and source asset lineage in physics metadata.
- Allow an explicit static triangle-mesh collision mode only for target profiles and engine/body types that support it. Do not use a dense triangle mesh as the default dynamic rigid-body collider.
- Enforce configurable hull count and complexity caps. Return a warning or fail when a concave shape exceeds limits.
- Inspect disconnected parts and non-manifold input before decomposition. Reject or repair only under a documented, opt-in policy.
- Keep collider names and exported paths stable and deterministic for a given operation configuration.

Preferred implementation path:

1. Reuse the already-declared CoACD Python package for collision-aware approximate convex decomposition. Verify the installed API, output determinism, and behavior on actual sample assets.
2. Reuse Trimesh for primitive bounds, convex hull inspection, mesh statistics, and export where supported.
3. Reuse the declared Manifold3D package only for operations requiring its manifold guarantees. Do not assume that it automatically repairs every arbitrary input mesh.
4. Reuse @dimforge/rapier3d-compat for browser-side collision preview or validation where useful. It is already installed, but current source does not establish a complete server collision-generation pipeline. Do not duplicate collision generation in the browser.
5. Do not add a second physics engine merely to generate collision geometry.

Acceptance:

- Static and dynamic collision modes have explicit supported profiles.
- Convex decomposition creates valid, non-empty hulls whose transforms match the source.
- No collider is silently substituted with the render mesh.
- A generated collider can be reopened, previewed, and exported from the workspace.
- Collision data is linked to the correct asset and operation and is included in the engine export manifest.
- Failure or cancellation never changes the source mesh.

### 5.3 PBR baking and texture validation

Current TexturePanel controls expose PBR-related settings, but each output map must be verified from the actual model/processor result. A UI toggle is not evidence that a map was generated.

Required outputs when supported by the source material and bake configuration:

- Base color/albedo.
- Tangent-space normal map.
- Ambient occlusion.
- Roughness.
- Metallic.
- Optional position/height maps for workflows that explicitly request them.
- An ORM packed texture may be generated as an export optimization only when channel semantics are documented and validated.

Implementation requirements:

- Separate image-guided texture generation from geometric texture baking. They are related operations but not interchangeable.
- Support high-poly to low-poly baking only when both meshes, transforms, UVs, and material assignments are valid.
- Use the selected low-poly UV atlas as the bake target. Validate UV overlap and image padding before baking.
- Record texture dimensions, bit depth, format, color space, channel semantics, and source lineage.
- Use sRGB for color/albedo data and linear interpretation for non-color data such as normal, roughness, metallic, and AO.
- Use appropriate tangent basis and verify exported tangents and normal-map orientation.
- Apply configurable dilation/padding to reduce visible seams at mip levels.
- Do not invent roughness or metallic values from geometry. Use material/model outputs or clearly defined defaults and mark them as defaults.
- Validate that every exported material references an existing texture artifact.
- Keep texture resolution within supported presets and available memory. Fail clearly when a provider cannot produce the requested map or resolution.

Preferred implementation path:

1. Reuse existing texture-generation adapters and TexturePanel settings where their output contract matches the requested map.
2. Reuse the optional Blender executable detected by backend/pipelines/mesh_utils.py for Cycles baking when Blender is installed and the exact bake operation is supported. Reuse the bounded subprocess runner; do not make Blender a mandatory package dependency.
3. Reuse the existing xatlas dependency for UV atlas generation only where current PartUV output or a supported fallback cannot provide the needed atlas. Avoid creating a second UV system by default.
4. Reuse Trimesh and existing image utilities for supported I/O and metadata inspection, not for claiming a full bake pipeline.
5. Do not run heavy bake or image processing in the React/Three.js main thread.

Acceptance:

- Every declared map is a real file with expected dimensions and channels.
- Missing maps are omitted or marked unavailable; no placeholder URL is returned as a generated texture.
- Base color and non-color maps have correct color-space metadata.
- The exported GLB material references valid maps and reloads correctly in the viewport.
- A high-poly to low-poly bake has a repeatable source, target, UV, and transform record.
- Seams, dilation, normal direction, and material assignment are visually inspected on representative models.

### 5.4 Backend game-ready QA

Build a deterministic backend validator. QualityBadge should display its report, not compute the report from missing or guessed fields.

Create a compact set of validators in the existing backend mesh-processing domain. Do not add a generic plugin framework or a second QA framework.

Required checks by asset class:

**All mesh assets**
- File exists, is readable, has a supported format, and contains at least one valid mesh.
- No NaN or infinite vertex coordinates, invalid indices, empty faces, or degenerate triangles beyond the configured tolerance.
- Record vertex, face, triangle, object, submesh, material, and texture counts.
- Record bounds, extents, scale, and coordinate transforms.
- Check duplicate geometry and disconnected components where relevant.
- Check normals and winding where the format and asset class permit a meaningful check.
- Record non-manifold edges, boundary edges, and holes. These are diagnostics, not universal failure conditions.

**UV and material checks**
- Required UV sets exist for textured targets.
- UV coordinates are finite and within the supported tile policy.
- Detect zero-area UV islands and report overlap when the chosen validator can do so reliably.
- Record texture sizes, format, channels, color space, and missing references.
- Check material-slot count and missing/unassigned materials.
- Do not fail valid untextured or vertex-color assets when their target profile allows them.

**Static game assets**
- Compare actual triangle/material/texture budgets with the selected target profile.
- Check scale and pivot/origin policy.
- Check LOD existence, complexity reduction, attribute consistency, and visual-error threshold.
- Check collision output when required by the profile.
- Ensure the game export package references only existing artifacts.

**Characters**
- Verify skeleton presence, bone hierarchy, unique bone names, skin attribute validity, joint index bounds, and normalized/acceptable skin weights.
- Verify animation clips have valid tracks, finite keyframes, valid duration/FPS metadata, and a compatible target skeleton.
- Verify root/bind transforms and root-motion metadata when required.
- Do not apply static-mesh topology gates blindly to a skinned character.
- Do not claim a character is animation-ready merely because an armature exists.

**Engine-specific checks**
- Keep engine-independent structural validation separate from Unity- and Unreal-specific profile rules.
- Add engine profile rules only when there is a reproducible import contract and a testable target version.
- Report unsupported engine features explicitly.

QA result contract:

- Store raw metrics, warnings, failed checks, passed checks, profile ID/version, validator version, and source artifact digest.
- Distinguish pass, warning, fail, and not_assessed. Missing data is not a pass.
- Blocking failures prevent production_status from becoming ready.
- Warnings may permit ready_with_warnings only when the selected profile explicitly allows them.
- Recompute QA when the source mesh, LODs, textures, collision, rig, or export profile changes.
- QA must read the actual persisted outputs, not trust client-supplied metrics.

Acceptance:

- A report can be regenerated from persisted artifacts and gives the same outcome for unchanged inputs and validator version.
- Missing or malformed metrics are not silently converted to zero or passed.
- Raw generation, intermediate processing, and game-ready outputs have distinct statuses.
- QualityBadge accurately displays backend status, counts, and warnings without inventing missing information.
- No artifact gets a ready label or game-ready link before the blocking gates pass.

## 6. Phase 2: production authoring and engine export

**Priority: P2, primary implementation target after Phase 1 foundations.**

### 6.1 Extend the existing viewport for practical mesh editing

Do not build or introduce a separate 3D editor engine. Extend the existing Three.js viewport and current workspace panel architecture.

Initial editing tools:

- Select mesh/object, face, and vertex where supported.
- Transform, rotate, scale, pivot/origin adjustment, isolate, hide, and delete selected elements.
- Split/separate disconnected components and merge compatible objects.
- Recalculate normals and inspect wireframe, material, and UV views.
- Basic sculpt brushes: smooth, flatten, inflate, and grab. Add more brushes only when the initial tools are stable.
- Undo/redo for the active edit session with bounded history and explicit memory limits.
- Show dirty/unsaved state and block export of stale or partially applied edits.

Reuse:

- Three.js BufferGeometry, Raycaster, and existing viewport loaders.
- three-mesh-bvh for accelerated ray queries and brush hit testing on large meshes.
- three-bvh-csg for boolean operations where current geometry constraints are met.
- React Three Fiber and Drei for integration with the current viewport, not as a new application shell.
- Existing workspace state, operation lifecycle, and asset components.

Editing rules:

- Do not mutate the persisted source asset silently.
- Save edited results as derived assets with source/operation lineage through the current persistence path.
- Validate geometry after each committed edit operation.
- Keep heavy geometry work in a worker or backend job where the operation can block the UI or exceed browser memory.
- Cap undo history and release temporary geometry, materials, textures, and GPU buffers when discarded.
- Do not add duplicate asset selectors, export buttons, or mesh-version history UI.

Acceptance:

- A user can edit a supported mesh, preview the result, cancel without changing the source, and save a derived asset.
- Reopening the workspace loads the persisted derived asset and its source lineage.
- Large meshes remain responsive within a documented size limit.
- Unsupported edit operations fail clearly rather than corrupting the mesh.

### 6.2 Texture painting and projection

Extend the existing TexturePanel and current image-guided painting workflow. Do not create a parallel texture pipeline.

Planned scope:

- Direct brush painting on the mesh for supported UV layouts.
- Layer or mask-based editing where it can be persisted without replacing the original texture.
- Projection from a reference image or selected view onto the mesh.
- Seam-aware painting and texture padding.
- Material preview and inspection for base color, normal, roughness, metallic, and AO.
- Undo/redo and save as a derived texture/mesh asset.
- Clear indication of which maps a selected model actually supports.

Reuse existing texture adapters, UV artifacts, texture model settings, Three.js material preview, and backend workspace persistence. Avoid a new texture library unless the existing canvas/Three.js approach is proven insufficient and the owner approves a dependency.

Acceptance:

- Painting updates the visible material and produces persisted texture artifacts.
- UV seams, texture resolution, and map channels are validated.
- Original textures can be recovered through source lineage; save never silently overwrites a different asset.
- Model capability controls reflect actual adapter outputs rather than unconditional UI defaults.

### 6.3 Unity and Unreal export profiles

Create a shared, engine-neutral export package contract, then apply engine-specific validation and packaging rules. Do not claim native engine integration until assets have been imported into the actual target engine.

Package contents may include:

- Render mesh or LOD chain.
- Collision mesh or collider description.
- Material definition and referenced textures.
- Rigged mesh and supported animation clips for characters.
- QA report and profile metadata.
- A manifest listing source asset, operation IDs, formats, units, axis/orientation, material semantics, LOD mapping, collision mapping, and warnings.

Unity profile requirements:

- Define unit scale, up-axis/forward-axis conversion, pivot rules, material texture assignments, and supported shader/map conventions.
- Include LOD levels and transition metadata when generated.
- Include suitable collider assets and distinguish static environment collision from dynamic object collision.
- For characters, validate humanoid/avatar mapping, skeleton hierarchy, skin weights, animation clips, and root-motion behavior where required.
- Confirm the target Unity version and render pipeline before claiming shader compatibility.
- If GLB requires a separate importer in the target Unity project, record that dependency as a user-side import requirement. Do not imply that every Unity installation imports GLB natively.

Unreal profile requirements:

- Prefer a verified FBX path for workflows requiring Unreal's standard static/skeletal mesh import behavior. Keep GLB as an engine-neutral output where appropriate.
- Validate units, axes, pivots, material texture mapping, LOD chain, skeleton hierarchy, skin weights, and animation clips.
- Export collision assets using a documented naming and mapping convention accepted by the chosen importer.
- Distinguish static-mesh collision from skeletal-mesh physics setup. A collision mesh alone is not proof that a complete Physics Asset exists.
- Record the Unreal version and import settings used for acceptance.

Exporter implementation:

- Reuse the existing Three.js GLTFExporter for supported GLB/glTF output.
- Current clientExporters.ts does not implement FBX export. Do not label FBX as available through the current client exporter.
- Use the optional, detected Blender executable for FBX conversion only after verifying geometry, material, rig, and animation round-trip behavior on actual fixtures. If Blender is unavailable, report FBX unavailable.
- Reuse the installed glTF Transform and meshoptimizer stack for glTF optimization/compression only in a safe worker/server context. Browser main-thread compression remains disabled.
- Do not introduce engine-specific external packages or add dependencies without owner approval.

Acceptance:

- Every package includes a manifest and a QA report.
- All referenced files exist and are downloadable from the correct workspace.
- Unity and Unreal each have a versioned manual import smoke-check record.
- The imported asset has correct scale, axes, pivot, materials, LODs, collision behavior, skeleton, and animation for its declared asset class.
- Unsupported formats or engine features are omitted or marked unavailable, never represented by fake URLs.

## 7. Phase 3: advanced workflows

**Priority: P3, after Phase 1 and Phase 2 acceptance.**

### 7.1 Extend the existing node workflow editor

The React Flow DAG editor and scheduler-backed workflow execution already exist. Extend the existing schema, node registry, validation, and execution path. Do not build another graph editor or another workflow persistence model.

Candidate nodes:

- LOD generation.
- Collision generation.
- PBR bake.
- Game-ready QA.
- Unity export.
- Unreal export.
- Asset assembly.

Every node must declare input/output types, parameter schema, required capabilities, resource requirements, failure behavior, and artifact lineage. A downstream node must not execute if its required upstream artifact is missing or failed.

Acceptance:

- A saved workflow can be reopened and rerun using the current workflow versioning and SQLite persistence.
- Node outputs map to real workspace assets.
- Cancellation, retry, and partial failure preserve correct node and operation states.
- UI status agrees with backend run state.

### 7.2 Asset assembly and batch production

Potential later tools:

- Combine modular pieces into an assembly while preserving per-part transforms and material assignments.
- Group related static assets into an export package.
- Run the same profile across multiple assets with bounded concurrency and scheduler resource admission.
- Report success/failure per item. A batch must not hide a failed asset because another asset succeeded.
- Retain individual asset lineage and allow one asset to be retried without rerunning the whole batch.

Do not add a new asset library or project management system. Reuse current workspace assets, search/filter, operations, and workflow nodes.

### 7.3 Procedural VFX

VFX is optional and not a blocker for core game-ready mesh production. Consider it only after mesh, material, collision, and export workflows are stable.

Any VFX implementation must have an explicit target runtime and export format. A viewport-only particle preview is not equivalent to a Unity or Unreal VFX asset. Avoid building a general-purpose simulation engine inside ForMesh3D.

## 8. Phase 4: production verification and release readiness

### 8.1 Representative validation matrix

Use externally supplied or generated sample assets during implementation. Do not add repository test/spec files or test directories; this repository has an owner instruction to keep test files absent and retain static CI checks.

Required manual validation classes:

1. Simple hard-surface prop: clean mesh, multiple materials, UVs, LOD chain, primitive/convex collision, Unity and Unreal import.
2. Organic static prop: concave geometry, texture seams, convex decomposition, LOD visual comparison, material bake.
3. Modular environment piece: pivot/origin, scale, separate submeshes, static collision, repeated placement, export.
4. Foliage or thin-surface asset: open boundaries and two-sided material behavior. Do not fail it for checks that are invalid for this class.
5. Deforming character: skeleton, unique bone names, skin weights, retargeted clips, root motion, character export. Character LOD remains unsupported until this is explicitly checked.
6. High-density source mesh: safe decimation, bounded VRAM/RAM, cancel and retry, no source overwrite.
7. Invalid mesh: empty geometry, NaN/Inf data, invalid indices, bad UVs, missing textures, broken skeleton, or impossible collision request.

### 8.2 Static and runtime verification

- Use the existing frontend CI static type check: bun run tsc --noEmit.
- Use the existing backend runtime CI checks for Python compilation and shell syntax.
- Do not run repeated bun run dev or bun run build as routine verification; the owner has explicitly restricted those checks.
- No new test/spec files or test-only CI jobs.
- Manually exercise the relevant API and UI operation on a host with the required model weights and processing libraries.
- Record GPU model/VRAM, driver, CUDA, PyTorch, model/checkpoint revision, input digest, processing parameters, output files, and QA result for GPU-dependent stages.
- Verify cancellation, retries, concurrent jobs, workspace reload, and permanent deletion boundaries.
- Run actual import smoke checks in the selected Unity and Unreal versions. Record importer/plugin prerequisites and any manual settings.
- Report CPU static validation separately from GPU inference, output-quality validation, and engine import validation.

### 8.3 Performance and resource limits

- Define per-operation timeouts, cancellation, and memory bounds.
- Use bounded concurrency for CPU geometry and GPU bake jobs.
- Avoid loading full high-resolution textures or multiple copies of a large mesh unnecessarily.
- Release GPU tensors, temporary geometry, texture buffers, Blender child processes, and temporary files on success, failure, and cancellation.
- Do not let one oversized request starve all scheduler workers.
- Capture stage timings, source/output sizes, triangle counts, peak VRAM/RAM where available, and failure reason.
- Compression is a transfer-size optimization, not a substitute for triangle/material/draw-call optimization.

### 8.4 Definition of production-ready

A static asset is production-ready only when its selected profile's required mesh, UV/material, LOD, collision, export, and QA checks have passed.

A character is production-ready only when its selected profile's mesh, UV/material, skeleton, skinning, animation, export, and QA checks have passed. LOD and physics requirements are profile-dependent and must not be assumed.

A profile may allow a documented warning. A warning must not be presented as a clean pass. An asset with missing or unverified required artifacts remains not_assessed or failed, never ready.

## 9. Existing dependencies and recommended reuse

Reuse the current installed dependency set before proposing new dependencies. The versions and constraints in package.json, bun.lock, backend/requirements.txt, and the environment are authoritative.

| Existing module or library | Current role/evidence | Planned reuse |
|---|---|---|
| Trimesh | Already used for mesh/scene I/O, stats, and export helpers | Load supported formats, inspect geometry, calculate metadata, and serialize supported outputs |
| fast-simplification | Already used by mesh_guard.py for the 5M face safety guard | Keep as a resource guard; benchmark separately before any production LOD use |
| PyMeshLab | Declared in backend/requirements.txt; production game LOD integration not verified | Prototype static-mesh decimation and texture/attribute preservation |
| CoACD | Declared in backend/requirements.txt; collision output pipeline not verified | Candidate for approximate convex decomposition |
| Manifold3D | Declared in backend/requirements.txt; game-ready repair flow not verified | Use only for supported manifold operations with explicit input checks |
| xatlas | Declared in backend/requirements.txt; PartUV already owns the current UV feature | Use only as a verified fallback or atlas path, not a parallel default UV system |
| Open3D, PyVista, VTK, Warp, SciPy, Rtree | Declared dependencies; exact current game-ready call sites not verified | Reuse only when a concrete operation needs them and the installed version is verified |
| Blender executable | Optional runtime detected by backend/pipelines/mesh_utils.py | Headless conversion and Cycles baking when installed; never make it a silent hard dependency |
| Three.js | Current viewport, geometry, loaders, client GLTF/OBJ/STL/PLY export | Extend existing viewport and supported browser export |
| three-mesh-bvh | Already in package.json | Accelerated picking and mesh editing queries |
| three-bvh-csg | Already in package.json | Boolean operations within verified geometry limits |
| @gltf-transform/core/functions/extensions | Already in package.json; browser Draco route is disabled | GLB inspection/optimization in a worker or server context if full scene preservation is proven |
| meshoptimizer | Already in package.json | glTF geometry optimization and transfer compression, with runtime performance measured separately |
| @dimforge/rapier3d-compat | Already in package.json; not currently proof of a collision-generation pipeline | Optional browser collision preview or sanity checks |
| React Three Fiber and Drei | Current viewport integration | Reuse for the existing editor UI |
| React Flow | Current node workflow editor | Add processing nodes to the existing workflow graph |

### Dependency approval rule

Do not add, remove, upgrade, or install a package or modify package manifests/lockfiles for this roadmap without explaining why current code, platform APIs, and installed packages are insufficient and receiving explicit owner approval. Do not copy 3DGenStudio code or assume its dependencies have compatible licenses.

## 10. Licensing and external implementation constraints

- 3DGenStudio's repository uses the 3D Gen Studio Community License, not a permissive MIT license. Its license restricts redistribution, paid hosting/SaaS, and paid commercial bundles of the software without written consent. Do not copy, vendor, or redistribute its implementation.
- Independently implement product behavior using ForMesh3D's own code and libraries with their applicable licenses.
- Check the license and model terms for every upstream model, checkpoint, processing tool, Blender add-on, and bundled asset before enabling redistribution or commercial use.
- Do not treat permission to commercially use generated outputs as permission to reuse the generating software.
- Keep attribution and third-party license records in Docs/THIRD_PARTY_LICENSES.md when implementation actually adds or changes a dependency or bundled asset.

## 11. Expected ownership and likely files

These are likely implementation locations, not permission to modify every file in one pass. Each phase should change only files required by the accepted task.

**Pipeline and persistence**
- backend/core/utils/artifact_utils.py
- backend/core/scheduler/multiprocess_scheduler.py
- backend/config/system.yaml
- backend/api/routers/mesh_generation.py
- backend/core/scheduler/database_manager.py and database models only if a verified schema gap requires it
- backend/core/utils/file_utils.py and backend/pipelines/mesh_utils.py

**Geometry and materials**
- backend/pipelines/mesh_guard.py, keeping its safety-guard role intact
- existing retopology, UV, refinement, and texture adapters/routes
- backend/config/models.yaml and per-model YAML only when actual supported parameters change

**Workspace UI and export**
- features/workspace/Panels/TexturePanel.tsx
- features/workspace/Panels/RemeshPanel.tsx
- features/workspace/Panels/UVPanel.tsx
- features/workspace/Panels/RiggingPanel.tsx
- features/workspace/Panels/AnimationPanel.tsx
- existing viewport/editor components and stores
- features/workspace/utils/buildGenerationParameters.ts
- features/workspace/utils/clientExporters.ts
- features/workspace/types.ts
- features/workspace/components/QualityBadge.tsx
- features/workspace/Workflows/ and current workflow schema/registry

**Owning documentation after implementation**
- Docs/ARCHITECTURE.md for lifecycle and processing ownership.
- Docs/PRD.md for verified product capability and non-goals.
- Docs/api-documentation.md for route groups and compatibility notes.
- Docs/THIRD_PARTY_LICENSES.md for actual dependency or bundled asset changes.
- README.md only after the capability is shipped and verified.

## 12. Implementation order and release gates

| Order | Work | Exit gate |
|---|---|---|
| P0-A | Fix false-ready status, postprocess stub behavior, manual-result persistence, and artifact truth | Raw, bypassed, failed, completed, and ready states are distinct and reload correctly |
| P1-A | Static LOD generation and LOD artifact persistence | LOD0-LOD3 are real, decreasing, material/UV-valid files with source lineage |
| P1-B | Collision primitive/hull/decomposition generation | Static/dynamic collider profiles produce valid persisted collision artifacts |
| P1-C | PBR bake and texture artifact validation | Real map files, correct material references, colorspace, and bake metadata |
| P1-D | Backend game-ready QA and readiness gate | QA validates real artifacts and controls ready status |
| P2-A | Basic mesh editing and safe derived-asset save | Editing is responsive, cancel-safe, and does not overwrite source |
| P2-B | Texture painting/projection improvements | Edited textures persist and pass UV/material checks |
| P2-C | Unity/Unreal package profiles and import checks | Versioned import records pass for supported asset classes |
| P3-A | Existing node editor extension | New nodes use the current DAG, scheduler, and persistence contracts |
| P3-B | Asset assembly and bounded batch runs | Per-asset status, lineage, cancellation, and retry are correct |
| P3-C | Optional VFX exploration | Separate target runtime and export contract are demonstrated |
| P4 | Full performance, regression, engine, and documentation verification | All declared profiles have evidence and unsupported cases are explicit |

Do not start a later implementation phase by silently expanding an earlier change. Close each phase with a scoped diff, evidence, known limitations, and owner approval for any scope change.

## 13. Explicit non-goals and guardrails

- Do not recreate existing generation, retopology, UV, segmentation, rigging, motion, workspace, or node-editor capabilities.
- Do not replace the scheduler or create a second job queue.
- Do not replace SQLite with filesystem manifests or client state.
- Do not add duplicate mesh export controls or a second export entry point.
- Do not reintroduce the removed mesh-version selector, preview/discard/keep flow, trash/restore system, or unrelated UI architecture.
- Do not treat the 5M face safety cap as game LOD.
- Do not treat a collision download selector as collision generation.
- Do not treat QualityBadge as a QA engine.
- Do not apply watertight/manifold requirements indiscriminately to foliage, thin sheets, or other intentionally open geometry.
- Do not decimate skinned characters with the static mesh pipeline.
- Do not claim Unity/Unreal compatibility without a real import check on a stated engine version.
- Do not add dependencies without approval or copy code from 3DGenStudio.
- Do not add repository test/spec files or test-only CI jobs. Keep the existing static CI checks and use documented manual validation on representative assets.

## 14. Completion report required for each phase

Every implementation phase must report:

1. Exact dev baseline commit and changed-file list.
2. User-visible feature behavior and supported/unsupported asset classes.
3. Existing libraries and modules reused. Any dependency change requires prior owner approval.
4. API, scheduler, persistence, and workspace artifact contract changes.
5. Static checks actually run and their exact outcomes.
6. Manual GPU/model validation evidence, or an explicit statement that it was not run.
7. Unity/Unreal import evidence where that phase claims engine support.
8. Output quality, timing, memory, and known limitations.
9. Ponytail complexity review: unnecessary abstractions, duplicate utilities, dependencies, and UI surfaces removed or avoided.
10. Rollback or disable path for the affected feature without deleting user assets.

A phase is complete only when its exit gate is evidenced. A checkbox, registered model, request field, successful import, placeholder URL, or UI label is not proof of production readiness.

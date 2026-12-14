# Scope and locked decisions

## Product outcome

Add a dedicated Collision Generator to the current Workspace. A user selects a persisted mesh, chooses a method and profile, generates collision geometry, inspects it independently from the visual mesh, regenerates safely and exports using the existing Workspace export flow.

Collision geometry is a simplified physical representation. It is not a visual replacement and not a physics simulation.

## Methods

### Convex Decomposition
Split concave geometry into multiple convex hulls. Initial production backend: CoACD, subject to the M1 compatibility gate.

### Single Convex Hull
Create one convex hull around selected geometry. This is straightforward but fills holes/concavities and can cause loose collision bounds or false-positive contacts. The UI must explain this trade-off.

### Primitive Proxy
Fit a primitive representation. Initial candidates are Box, Sphere and Capsule, but only show a type when its fitting algorithm, transform handling and QA are implemented and verified. A single primitive may be too coarse for highly concave or disconnected geometry; show measured warnings.

## Profiles

For methods with meaningful tunable parameters, offer Fast, Balanced and Precise, with Custom after manual edits. These names do not authorize invented numeric values. Derive parameters using the pinned library API, a representative fixture set and measured quality/runtime. A method with no meaningful quality parameters must not show a cosmetic quality selector; Single Convex Hull may have a fixed deterministic profile.

A preset is the full backend-owned settings object, not a label. The same effective settings must drive UI, validation, execution, metadata and QA.

## Advanced contract

Advanced exposes every meaningful, safe and verified parameter the selected method consumes. Show true defaults, bounds, units, descriptions, dependencies and warnings. No frontend-only default registry, unsupported CLI flags, ignored values or hidden silent overrides. A manual edit marks Custom. Reset restores the whole selected preset atomically.

## Source/artifact rules

- Source is a persisted Workspace mesh asset. Persist an upload using existing flow before submit; never use browser Blob URLs or client absolute paths as canonical identity.
- Pin workspace ID, source asset ID, source operation lineage and source digest at submission.
- Never mutate or overwrite the visual source.
- Store outputs below the existing workspace root in `collision/`, sibling to `mesh/`.
- Prefer one compound GLB with separately named hull/primitive nodes plus `collision.json` and `qa.json`. Per-hull files are optional only when a verified consumer requires them.
- Persist method, preset, effective settings, backend/library version, seed, source digest, output complexity and QA evidence.

## Dynamic Physics is separate

A future Physics panel may expose Static/Dynamic/Kinematic body type, mass/density, friction, restitution, gravity, damping, center of mass, inertia, axis constraints and CCD. None belongs in Collision Generator. Do not add a physics runtime, simulation loop, physics materials or engine-specific dependency.

## Legacy collision cleanup

The current code contains old collision-related generation/postprocess fields such as `generateCollision`, `physics_enabled` and `physics_config`. They do not prove an independent collision service exists.

M0 must trace every writer, reader, API field, config default, saved preference, MCP/client contract and artifact path. Remove only collision-specific obsolete flags/branches after proving they are unused or defining deliberate compatibility. Do not remove the broader postprocess pipeline, LOD, or unrelated generation behavior.

## Out of scope

- Automatic collision generation after image-to-3D.
- Reusing legacy postprocess job as the new feature.
- Physics simulation, rigid-body state/materials/mass/gravity.
- LOD, retopology, remeshing, UV, PBR, rigging, segmentation or animation changes.
- Second scheduler, queue, database, storage manager, asset registry or export surface.
- Unrelated cleanup/refactors.

## Ready-to-use outcome

A user can select a persisted supported asset, use all three methods, use valid profiles and complete Advanced settings, generate real collision geometry, see QA, preview it, regenerate safely, reload the workspace and export through existing UI. See `15-FINAL-REVIEW-AND-READY-TO-USE.md`.

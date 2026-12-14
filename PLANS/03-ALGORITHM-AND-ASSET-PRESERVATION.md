# Algorithm selection and asset preservation

## Candidate evaluation

Use the current installed dependency set and actual call sites. Manifest presence or a generic demo is not proof of a usable production runtime.

### PyMeshLab

Already declared in backend/requirements.txt and the first candidate for a controlled static-mesh prototype. Verify installed version, import/runtime, available filters, exact parameters, UV and wedge texture-coordinate handling, normals/tangents, vertex colors, face/material data, multi-mesh behavior, output-format limitations, texture references, scene boundaries, and CPU/RAM behavior.

A successful OBJ round trip does not prove full GLB scene/material/animation preservation.

### Trimesh

Already present for supported mesh/scene loading, statistics, bounds, validation, and conversion. Use only for demonstrated capabilities. Do not assume all glTF scene nodes, materials, textures, skinning, animation, or extension data survive.

### glTF Transform and meshoptimizer

Packages are declared in the frontend package, but that does not prove they are available or appropriate in backend workers. Evaluate only if they can run in a supported server/worker context already present, preserve the complete GLB scene and required attributes, keep heavy work off the browser main thread, and do not require an unapproved dependency or external CDN.

Compression alone is not LOD generation. A smaller transfer payload does not prove lower runtime geometry cost.

### fast-simplification

Already used by mesh_guard.py as a density/resource guard. That safety role is not automatically the production LOD generator. Keep roles separate unless dedicated preservation and quality comparison proves suitability and owner approves the change.

## Canonical implementation

Choose one canonical path per supported asset class/format after M1 comparison. Avoid two competing production pipelines. Secondary tools may handle inspection or conversion only where responsibilities are clear.

If no currently installed option preserves required data, stop and report the concrete gap. Do not install packages or change manifests without explicit owner approval.

## Geometry requirements

- Source is immutable; only requested lower levels are generated.
- Measure triangle and vertex counts after serialization.
- Enforce strictly decreasing triangle counts.
- Reject empty meshes, invalid indices, NaN/Inf coordinates, degenerate outputs, serialization errors, and no-op levels.
- Preserve coordinate system, scale, pivot, transforms, hierarchy, material boundaries, submesh identity, UV sets, texture correspondence, vertex colors, normals, and tangents where required.
- Do not merge object/material regions unless a future approved profile explicitly allows it.
- Recompute normals/tangents only under a verified documented policy that preserves required shading behavior.
- Protect boundaries and silhouette-critical features according to the selected algorithm's verified capabilities.

## Quality validation

Triangle count alone is insufficient. Validate geometry deviation using the algorithm's actual metric or a documented proxy; compare silhouette from representative views; inspect thin-part collapse, feature loss, UV seam drift, texture stretching, material-boundary damage, normal/tangent validity, transforms, object count, material slots, and texture references.

Do not invent universal thresholds. M0/M1 must identify existing profiles or derive a conservative initial policy from approved fixtures. Store metric name, units, threshold, actual value, and result.

## Reduction profiles

Preset names/options and valid ranges come from the backend-owned profile contract. Do not hardcode dropdown values. Requested percentages are targets, not promises. Show actual measured reduction. A Custom option appears only when backend schema and algorithm support it. If the target cannot be reached without violating quality constraints, report achieved counts and a truthful warning/failure.

## Manual fixture matrix

Use external/sample assets or existing approved fixtures; do not add fixture binaries or repository test/spec files. Cover:
1. Hard-surface prop with multiple materials and UVs.
2. Concave organic static prop with seams.
3. Modular environment piece with objects, transforms, pivots, and submeshes.
4. Thin/open geometry where generic watertightness checks are invalid.
5. Dense source for performance/memory.
6. Corrupt/invalid geometry.
7. Skinned/animated asset that the static path must reject.

Record format, source digest, input counts, profile, output metrics, visual findings, runtime, and measured peak memory.

# Geometry preflight, QA and quality acceptance

## Input preflight

- Resolve the canonical persisted Workspace asset and verify ownership.
- Validate existence, file size, format/signature and supported geometry type.
- Load scene-aware when multi-node or instanced formats are present.
- Apply node transforms deliberately and preserve source component identity.
- Record source asset ID, file ID, operation lineage and SHA-256.
- Reject empty scenes, invalid indices, missing faces, non-finite coordinates and zero-size bounds.
- Triangulate only a working copy. Never mutate the source file.
- Detect disconnected components, open boundaries, non-manifold edges, degenerate/duplicate triangles and extreme bounds.
- First release should accept static geometry only unless the bind-pose/animation snapshot behavior is fully proven.

## Scene/component policy

M0 must establish how the viewer and DB represent mesh nodes/instances. Do not assume one GLB is one geometry.

Default design:
- Process each transformed mesh instance in the correct world space.
- Preserve logical source node/component identity in collision metadata.
- Let CoACD decompose concave connected components.
- Avoid one global hull across unrelated nodes unless the user chose whole-asset hull and is shown its broad-bounds trade-off.
- Keep the source node/hull mapping.

For glTF, use the official coordinate/unit and node-transform contract. For other formats, use explicit metadata or report unknown units; never guess scale.

## Source immutability

- Hash before processing.
- Preprocess only operation-owned copies or staging.
- Hash after generation and QA.
- Fail if the digest changes.
- Keep visual URL and collision artifact identity separate.
- Do not replace source selection with collision preview.

## Per-output structural QA

Check every hull or primitive:
- non-empty vertices/faces and valid face indices;
- finite coordinates;
- no invalid degenerate topology;
- non-zero positive volume for a 3D hull;
- closed/watertight surface where method/output requires it;
- convexity verified by an appropriate method;
- finite bounds within source bounds plus explicit padding;
- correct transform/axis/unit after world-space conversion;
- hull/vertex/face count under measured limits;
- serialized GLB reopens and contains expected nodes/geometries.

If an input class legitimately cannot meet a structural condition, either reject it or define a separate measured acceptance policy. Never silently weaken QA.

## Approximation QA

Use several metrics, not hull count alone:
1. Surface coverage: source samples to union collision surfaces; report max/mean/p95 distance.
2. Over-approximation: source vs collision volume for closed meshes; mark N/A for open surfaces.
3. Bounds/silhouette: AABB/OBB and projected extents.
4. Complexity: hull/primitive count, vertices/faces, total triangles and file size.
5. Topology: hull validity and component coverage; intersections where measurable.
6. Runtime/memory: only direct measurements.
7. Reproducibility: record version, seed and settings. For nondeterministic backends compare metric bands, not byte-identical output geometry.

Derive warning/blocking thresholds from fixture results and expected collision use. Do not copy LOD Hausdorff limits or invent universal limits; collision hulls intentionally over-approximate source geometry.

## QA decision

- Pass: all blocking geometry and configured quality rules pass.
- Warning: structure is valid, but documented non-blocking approximation/complexity condition remains; show it.
- Fail: invalid geometry, missing output, bad transform, source changed, blocking quality/resource/serialization/publish failure.

Only Pass and explicitly accepted Warning can be published. Fail is never Ready and cannot replace a previous good artifact.

## QA report

Record source identity/digest/format/components, method, preset, effective parameters, library version/seed, each part's name/source component/bounds/vertex/face count/volume, aggregate coverage/overfill/complexity/runtime, thresholds, warnings/failures, artifact path and SHA.

## M4 exit

All supported methods produce valid serialized geometry against the fixture matrix. The source digest remains unchanged and invalid/partial output cannot become Ready.

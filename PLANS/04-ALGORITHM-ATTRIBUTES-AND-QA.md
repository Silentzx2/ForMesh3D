# 04 — Algorithm, preservation and geometry QA

## 1. Algorithm selection policy

Do not select a simplification library from package presence or marketing documentation. Verify the repository's exact pinned/installed version, runtime environment, callable filters/APIs, format support and real attribute round-trip behavior.

Candidate evaluation order:

1. **PyMeshLab** — already declared in `backend/requirements.txt`; first static-mesh decimation prototype candidate. Verify its pinned runtime's filters, target controls, texture/attribute behavior and scene limitations.
2. **Trimesh** — already used for loading, scene inspection, statistics and supported conversion. Reuse it where correct, but do not treat it as proof that every GLB scene, material, sidecar, skin or animation feature survives.
3. **glTF Transform** — packages are declared in the frontend package. Candidate only if a safe server/worker execution path exists and a complete GLB scene/material/texture round trip is proven. Do not run heavy geometry processing on the browser main thread.
4. **meshoptimizer** — candidate for supported glTF mesh simplification/optimization only after runtime placement, preservation and quality have been measured. Compression by itself is not a lower-triangle LOD generator.
5. **fast-simplification** — already used by `mesh_guard.py` as a safety/resource guard. Do not promote it to the production LOD path without a separate attribute-preservation benchmark.

After fixture comparison, select one canonical processing path per supported input asset class/format. Do not maintain two competing default pipelines for the same asset class.

No new dependency or version change without owner approval under `AGENTS.md`.

## 2. Representative fixture matrix

Use externally supplied or locally available non-committed fixtures. Do not add repository test/spec files, test directories or test-only CI jobs.

Minimum static fixtures:

| Fixture | Purpose |
|---|---|
| Simple hard-surface prop | Baseline decimation, manifold/simple geometry and monotonic chain |
| Multi-material prop | Preserve material slots and submesh boundaries |
| UV-mapped textured object | Preserve UV channels and texture references |
| Multi-object scene | Preserve transforms, object identity and scene hierarchy |
| Thin/open geometry | Validate intentional open boundaries and thin surfaces |
| High-density static mesh | Memory/time behavior, safe decimation and cancellation |
| Invalid mesh | Reject empty geometry, NaN/Inf, invalid indices or missing required data |

Each fixture must have a recorded source hash and baseline counts before processing. Do not commit user asset data or large model/mesh fixtures unless explicitly approved.

## 3. Required preservation

Preserve the following wherever they exist in the input and are supported by the selected format/processor:

- UV coordinates and all required UV sets.
- Vertex normals and valid normal handling after topology changes.
- Tangents where the target format/material requires them; if tangents must be regenerated, document and validate the regeneration path.
- Vertex colors.
- Material assignments and material-slot identity.
- Texture references and referenced texture files.
- Submesh/material boundaries.
- Object/scene hierarchy and node transforms.
- Coordinate frame, scale, origin/pivot and bounds.
- Per-part identity where existing scene consumers rely on it.

Do not merge separate object parts or material regions unless an explicitly accepted asset profile permits it. The default policy is preserve.

### Characters and skinning

Static LOD must not process:

- Joint indices or skin weights as generic color/UV attributes.
- Skeleton hierarchy or bind poses.
- Morph targets/blend shapes.
- Animation-linked node transforms or mesh bindings.

Character LOD is unsupported until a dedicated skinning-aware algorithm and full animation compatibility fixtures pass. Return a clear unsupported response instead of running static decimation.

## 4. LOD chain quality requirements

For each requested chain:

- LOD0 references the immutable source.
- Each generated level is a valid, non-empty mesh/scene.
- Measured triangle count must be strictly lower than the preceding level.
- Requested levels must be generated in the configured order with deterministic settings.
- Do not fabricate triangle counts, error metrics or success states.
- Do not substitute a previous level when simplification fails.
- Do not silently omit a requested level and mark the operation complete.
- Record the target reduction and actual measured output separately.
- Do not require vertex counts to decrease strictly unless the selected algorithm/profile guarantees that property; record actual vertex counts regardless.

The meaning of a reduction ratio must be explicit: relative to LOD0 or relative to the immediately preceding LOD. Pick one convention for a service version, document it in the API and UI tooltip, and use it consistently for all levels.

## 5. Blocking QA checks

At minimum, validate:

### File and geometry integrity

- Output file exists, is non-empty and can be reopened by the chosen parser.
- All referenced geometry buffers are readable and within file bounds.
- Vertex/index arrays are finite and indices are in range.
- At least one valid non-empty mesh primitive remains.
- Triangle count is measured from the actual output and strictly decreases for each requested lower level.
- Bounds, scale, origin and transforms remain within the documented tolerance.
- Normals/tangents are valid or regenerated through an explicitly verified path.
- No accidental geometry deletion, empty submeshes or unexpected component/material merging.

### Material and scene integrity

- Every referenced material exists.
- Every referenced texture exists and resolves to the correct source/derived asset.
- UV channels required by the material are present and finite.
- Material assignments and submesh boundaries are preserved.
- Scene node hierarchy and transforms remain valid.
- No new unsupported extension or runtime dependency is introduced by the output.

### Source immutability and lineage

- Source hash and source file metadata are unchanged by the LOD operation.
- Every lower level records source asset identity and operation identity.
- Every output has its actual path/size/hash and actual measured geometry metadata.
- LOD0 resolves to the original source; it is not an unrelated placeholder.

## 6. Geometry quality, not only triangle count

A lower triangle count does not prove a useful LOD. Evaluate:

- Silhouette preservation from representative camera distances/angles.
- Shape deviation against the previous/source level using a metric supported by the chosen library (or a documented proxy when a true metric is unavailable).
- Thin features and important boundaries.
- UV distortion/texture seam changes.
- Material region boundaries and shading artifacts.
- Small disconnected parts and detail loss.
- Normal/tangent discontinuities and hard edges.

Record the metric name, units, algorithm and settings. Never label a proxy as a true Hausdorff/geometric error measurement.

Use a consistent representative set of viewpoints and compare outputs. An initial owner-visible review of fixture outputs is required before locking default presets.

## 7. Metadata per level

Persist the values that the processor actually measured:

- LOD index.
- Source asset ID and LOD operation ID.
- Actual artifact ID, relative path and verified download selector.
- Actual file size and SHA-256.
- Actual triangle and vertex counts.
- Material count and texture-reference inventory.
- Geometric error metric or explicitly named proxy, if available.
- Target reduction, actual reduction and ratio convention.
- Processor/library name and exact version.
- Relevant processing settings.
- QA results and warnings.
- Source lineage and creation timestamp through existing record conventions.

If a metric is unavailable, omit it or mark it unavailable with a reason. Never supply a guessed zero.

## 8. Format support matrix

M0/M1 must fill a checked-in plan table with, for each input format:

- Loader and parser used.
- Whether scene hierarchy is retained.
- Whether material and textures are retained.
- Whether multiple UV channels are retained.
- Whether vertex colors/normals/tangents are retained.
- Whether transforms and submesh boundaries are retained.
- Output format and external sidecar behavior.
- Fixture test result and unsupported limitations.

Only formats whose required fields pass the full round-trip are enabled in the UI. A viewport loader accepting a format is not proof that the LOD processor can preserve it.

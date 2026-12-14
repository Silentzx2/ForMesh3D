# LOD service contract

## Responsibility

Accept one persisted static mesh asset and a validated LOD profile, create separate derived LOD artifacts, validate them, and return metadata through the existing workspace operation lifecycle.

The service does not generate the original mesh, perform retopology/UV/texture/PBR/collision/rigging/animation work, mutate the source, own a queue/database/workspace/export system, or mark the whole asset game-ready.

## API and caller contract

M0 must establish whether the existing mesh-processing route and request model can represent this operation. Prefer extending an existing compatible contract. Do not add a second route if an existing route can express the work safely.

The repository already has request concepts named generate_lod, lod_preset, and lod_count, plus artifact selectors lod0 through lod3. These are contract clues, not proof of generation. Trace all callers and current semantics first.

The request identifies the canonical workspace and persisted source asset, requested backend-supported profile, number of lower-detail levels with clear LOD0 semantics, and only advanced parameters supported by the chosen algorithm.

The client must not provide an arbitrary server filesystem path. The backend resolves the source from authoritative workspace/asset records after authentication and ownership checks. The server owns operation identity and canonical Job/Operation association.

Do not invent endpoint paths, request/response fields, status strings, or component APIs before M0. Preserve existing public contracts and add only a minimum verified extension.

## Behavioral responsibilities

Reuse existing functions where possible. These are responsibilities, not mandatory function names:
1. Resolve and validate the authoritative source asset.
2. Inspect format, scene, geometry, attributes, and supported class.
3. Resolve the requested profile and validate parameters against backend limits.
4. Execute the chosen decimation path in the scheduler-managed worker.
5. Validate every level and preservation/quality metrics.
6. Report real stage progress and truthful terminal result.
7. Publish only validated artifacts through existing persistence helpers.

## Preflight rejection

Reject before expensive processing when the asset is not owned/accessible, source record/file is missing or corrupt, format/class is unsupported, asset is animated/skinned, scene contains unsupported constructs, parameters are invalid/non-finite/out of range, active operation conflicts with idempotency rules, or required worker/runtime capability is unavailable.

Backend validation is authoritative. UI validation is convenience only.

## Result contract

For each generated level, persist:
- Canonical artifact identity and resolver-backed reference.
- Level identifier.
- Measured triangle count and vertex count.
- Serialized file size.
- Material and submesh counts.
- Geometry error/deviation metric or a named documented proxy.
- Attribute/scene preservation result.
- QA status, warnings, and failure codes.
- Source asset and originating operation lineage.

LOD0 references the original source; do not duplicate it unnecessarily. Distinguish requested, generated, failed, QA-rejected, unsupported, temporary, and persisted levels.

No fabricated URL, placeholder file, empty success level, or readiness status inferred from a request flag.

## Status and progress

Use existing canonical job/operation states. Execution, validation, and publication are separate facts; map them to existing fields/enums if available. Do not create competing state authorities.

Progress must map to actual work: source inspection, each level generation, validation, publication. If percentage cannot be measured, show an indeterminate state and a real stage label.

The UI may show the canonical scheduler Job ID only. Never display an Operation ID as a Job ID.

## Compatibility

Preserve generation flows that do not request LOD and raw mesh availability when LOD is not requested/unavailable. Do not silently downgrade a requested LOD operation to raw output. Do not make ordinary generation wait for separate LOD work unless M0 proves that is existing API behavior. Artifact selectors must return real files or clear unavailable/not-found results.

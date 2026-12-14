# Operation, artifacts, and persistence

## Ownership

- Existing API owns authentication, workspace authorization, validation, and operation creation.
- Existing scheduler/resource planner owns worker selection, CPU/GPU placement, admission, progress, cancellation, and job lifecycle.
- Existing database records remain authoritative.
- Existing workspace storage and artifact utilities own paths, publication, and resolution.
- Existing artifact manifests are projections. Do not add a parallel queue, database, manifest, storage convention, or export system.

SQLite remains authoritative for workspace, asset, job, and operation state.

## Source identity

Use the canonical persisted source asset. Do not trust browser Blob URLs, temporary viewer URLs, client-generated local IDs, caller-supplied paths, or workspace-level previews.

M0 must trace the active MeshViewer selection path and distinguish Workspace ID, Asset ID, File ID, Job ID, and Operation ID. Preserve canonical identity end-to-end. Derived artifacts retain source and operation lineage.

## Stage and publish lifecycle

1. Validate caller access, workspace, source, format/class, profile, and runtime capability.
2. Create/reuse the durable operation/job record using existing lifecycle rules.
3. Resolve the source through authoritative database/workspace helpers.
4. Create operation-owned staging under the existing canonical workspace convention.
5. Generate each requested LOD into that staging area.
6. Validate file integrity, counts, attributes, geometry quality, metadata, and lineage.
7. Publish only validated artifacts using the existing atomic publication approach.
8. Update authoritative SQLite asset/operation records.
9. Update the existing manifest as a projection.
10. Return only real, non-empty, persisted references.
11. Clean only the current operation's unpublished staging files on failure/cancellation.

Do not invent master/ or game_ready/ directories or revive preview/discard/keep flows. Use the exact current workspace convention verified by M0.

## Metadata

Every generated LOD has a stable artifact identity, level label, source digest, workspace/operation lineage, measured triangle and vertex counts, serialized file size, material/submesh counts, geometry error metric/proxy, preservation result, QA status/warnings/failure codes, and actual format.

LOD0 references the original asset; it is not copied merely to populate a list. Artifact selectors verify existence and correct workspace/source/operation ownership.

## State and failure

Use existing canonical states. Keep execution, validation, and publication separate; map to existing fields/enums rather than introducing conflicting authorities.

A level is not ready if it was not requested, is empty/missing, fails serialization/integrity, loses a required attribute, has equal/higher triangle count than its predecessor, fails blocking QA, or is not persisted with canonical lineage.

A valid LOD operation does not make the whole asset game-ready.

## Idempotency and concurrency

- Use existing operation identity and retry semantics.
- Prevent concurrent requests from publishing conflicting artifacts.
- Retries cannot overwrite another operation's outputs.
- Source changes in the UI cannot retarget an already submitted operation.
- Cancellation racing with completion has one authoritative terminal result.
- Publication must be safe to reconcile/retry after partial failure.
- Scheduler bounds concurrency.

## Reload and export

After completion, reload from authoritative state and confirm artifact identity and lineage are stable. Display metrics from persisted records, not client drafts. Inspect through the existing viewer selection path. Export through the existing Mesh Viewer bottom-dock Export action only.

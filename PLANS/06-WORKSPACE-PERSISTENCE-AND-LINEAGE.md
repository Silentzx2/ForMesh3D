# Workspace persistence, artifacts and lineage

## Storage location

Use the existing configured workspace storage root. Collision data is a sibling of the mesh directory:

~~~text
<storage-root>/<workspace_id>/
├── mesh/
└── collision/
    ├── collision.glb
    ├── collision.json
    └── qa.json
~~~

Do not hardcode a storage root if runtime config/helper provides it.

Prefer one compound GLB with separately named nodes for each hull/primitive. Separate `hull_00.glb` files are allowed only when an existing viewer/export/downstream contract demonstrably requires them; avoid duplicate copies of the same geometry.

## Publish and regenerate safety

Never write into the active artifact while generation runs.

1. Create operation-owned staging under canonical collision root on same filesystem.
2. Write GLB, settings metadata and QA report into staging.
3. Re-open serialized GLB and re-check output.
4. Compute artifact hashes and finish QA.
5. Publish an immutable/versioned operation artifact.
6. Commit SQLite asset/operation reference only after the files are complete.
7. Switch active asset reference only after DB commit.
8. Keep previous valid artifact accessible until the new DB pointer is committed.
9. Cleanup only operation-owned staging on terminal failure/cancel.

If an existing consumer requires a flat `collision/collision.glb`, prove an atomic update path and test mixed-version risk. Prefer authoritative DB path references over a mutable flat path.

Failed/cancelled regeneration must not delete, replace or mark the old good artifact invalid.

## SQLite authority

- SQLite remains authoritative for workspace, asset, job, operation and active result status.
- Reuse workspace asset and operation registration helpers.
- Store source asset ID, operation ID/type, output asset ID, relative path, format, byte size, digest, status and QA summary using existing columns/metadata.
- Store detailed method/settings/parts metrics in collision metadata JSON or an existing structured metadata field.
- Add schema/migration only if M0 proves existing columns insufficient.
- Manifest is a filesystem projection, never the authority.
- Keep Job ID distinct from Operation ID.

## Discovery and deletion

- Workspace reload discovers artifact using DB records, not arbitrary filename scanning.
- Collision result must be scoped to its exact source asset.
- Source switch must not show another asset's collision result.
- Permanent deletion must clean derived collision files/rows using existing deletion semantics; no trash/restore system.
- Cache/query invalidation keys include workspace and source identity.
- Worker restart reconciles orphan staging against canonical SQLite operation status.

## Viewer/export

Return collision URL through existing asset normalization/type path. Keep the visual source URL unchanged. Preview comes from DB-backed artifact URL.

Reuse the existing bottom-dock Export:
1. active viewport Single Mesh GLB;
2. selected-category Workspace Archive (.tar.gz).

Do not add another download button. Add collision to archive categories only if the existing export contract can represent it unambiguously.

## M5 exit

Generate → QA → publish → DB record → reload → viewer lookup works. Failed regeneration preserves the previous valid output. No partial artifact is discoverable as Ready.

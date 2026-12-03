# Active Task Tracker

> **Updated:** 2026-12-03
> **Branch:** `dev`
> **Status:** Draco-preview cache/encoder, Single Mesh GLB canonical download, viewport idle/FPS fixes, and Outputs FSM hardening implemented and unit-tested; live browser + backend runtime verification remains open.

## 1. Goal and non-negotiable ownership

- [ ] Keep one logical asset per uploaded/generated/operation-produced mesh. Draco is a hidden viewer-only representation, never a second asset, database row, Assets Panel item, or Outputs Panel card.
- [ ] The backend workspace asset remains the canonical raw/high-quality mesh. Preserve its workspace ID, asset ID, file ID, path, filename, source metadata, lineage, and original bytes.
- [ ] Draco is derived, lossy, and only for MeshViewer display. Never use it as an input to generation, remesh/retopology, UV, segmentation, texture/PBR, rigging, orientation, export, or archive.
- [ ] Never put a Draco URL/blob into `source.viewUrl`, `source.localUrl`, `fileId`, an operation payload, a canonical download URL, or the active backend asset record.
- [ ] No new labels, badges, buttons, cards, version selectors, preview rows, or compression toggles. Reuse existing loading indicators and current selection interactions.
- [ ] No new database table or duplicate asset record. Keep preview metadata/cache separate from canonical workspace assets.
- [ ] If raw persistence fails, the asset is not operation-ready. If only preview creation/loading fails, the raw asset remains valid and the viewer falls back to the original.
- [ ] Draco reduces transfer/storage size; it does not reduce triangle count or guarantee higher render FPS. Geometry LOD remains a separate feature.

## 2. Representation and cache contract

- Canonical original: existing workspace asset record and backend raw file. All operations and downloads resolve this record by workspace ID plus asset/file ID.
- Viewer preview: optional compressed GLB bytes stored in a separate browser cache entry, keyed by canonical asset identity plus a source revision/content hash. It is not inserted into Assets Panel or Outputs Panel collections.
- Use a dedicated viewer-preview field/state keyed to the selected logical asset. Do not mutate canonical `source.viewUrl` / `source.localUrl` when a preview is created.
- Blob URLs are temporary display handles only. Persist preview bytes in CacheStorage (or the existing cache abstraction) so a page refresh can rehydrate a Blob URL; revoke object URLs when the asset changes or the viewer unmounts.
- Cache entries are device/browser-local, not cross-device backend artifacts. A missing, expired, corrupt, or unsupported entry is a cache miss and must fall back to the original.
- Cache invalidation is required when an asset is replaced in place (notably orientation save), deleted, or its source revision/hash changes. New generated/operation asset IDs naturally create independent keys.
- Never compress an already-compressed preview. Derive every preview from the canonical original or the already-loaded original model object.

## 3. End-to-end state and interaction contract

### Upload (Assets Panel / mesh upload hook)

- [ ] Reuse the existing upload FSM and progress UI: `idle -> verifying -> uploading -> saved`; retain existing `cancelled` and `error` handling. No new compression label or progress control.
- [ ] Upload the selected original File unchanged. Preserve backend `workspace_id`, `asset_id`, and `file_id` in the normalized logical asset.
- [ ] After raw upload is confirmed, preview work may run asynchronously from the original bytes/model. A preview failure does not roll back the saved raw asset or change upload success.
- [ ] Internal preview lifecycle: `absent -> generating -> cached` or `failed`. This state is not a new UI status; the viewer continues to use the existing loading indicator.
- [ ] Cancelled/stale compression must not update a different selected asset. Deduplicate concurrent compression for the same asset revision and release memory/object URLs.
- [ ] If upload fails, preserve current local-preview behavior only for viewing; block backend operations until an authoritative backend asset ID exists. Never submit a local Blob or Draco preview as an operation source.

### Mesh generation (all mesh-producing generation flows)

- [ ] Existing job FSM remains authoritative: `queued -> processing -> result_persisting -> raw_saved/completed`, or existing `failed/cancelled` terminal handling.
- [ ] Wait for the backend's canonical mesh asset/file identity and durable raw file before treating the result as operation-ready.
- [ ] When the result is loaded through the existing MeshViewer selection lifecycle, create/cache its Draco preview from the original representation. Do not create another Assets Panel entry.
- [ ] A preview failure is non-fatal: keep the completed raw generation result and let MeshViewer load its original URL.

### Assets Panel selection

- [ ] Clicking an asset continues through the existing `setCurrentAsset` / viewer selection path and existing loading indicator.
- [ ] Keep `selectedSourceMeshId`, workspace identity, and the asset's canonical file ID aligned. On source change, clear the previous output context exactly as today.
- [ ] Resolve a cached preview only when its owner ID and source revision match the selected asset. Otherwise load the original, then generate the preview in the background.
- [ ] A late cache/compression/load response from the previous selection must not replace the newly selected asset.

### Outputs Panel and output-card selection

- [ ] Keep the existing category accordions (Retopology, Rigging, Segment, Texture and other existing mesh-output categories), lazy category fetching, and their current loading/empty/error/retry states.
- [ ] Metadata fetch must not download the full mesh or create a preview asset. Non-mesh outputs never expose a mesh preview.
- [ ] Each output card remains one logical output. Preserve its backend `asset_id`, `workspace_id`, operation lineage, and canonical download reference; expose the ID as the operation-ready file ID in the normalized viewer asset.
- [ ] Clicking the existing Load in Viewer action uses the existing viewer selection/loading state. MeshViewer uses the matching Draco cache entry when available; otherwise it loads the raw output and derives a preview.
- [ ] Switching source meshes/workspaces closes or resets the existing output context and rejects stale category responses. Preview cache ownership is independent per output asset.

### Operations (all mesh-input operations)

- [ ] Cover Remesh/Retopology, UV Unwrap, Segmentation, Texture/PBR, Rigging, orientation and every other current operation that accepts a mesh input.
- [ ] Build the request from the selected logical asset's backend `workspace_id` plus canonical `mesh_file_id` / `input_asset_id` according to the existing API contract. Never read the viewer preview URL or Blob URL for an operation.
- [ ] Resolve the original through the backend's authoritative workspace asset record. If the file ID is missing/unresolvable, fail clearly; do not silently fall back to a Draco URL, viewer object, or client-supplied local path.
- [ ] Preserve the existing operation/job lifecycle and Job HUD. Operation IDs remain internal identifiers and must not be shown as Job IDs.
- [ ] On completion, wait for the raw output to be persisted and registered before exposing it as a selectable output or allowing it to feed another operation.
- [ ] Generate/cache a preview for each renderable mesh output through the same MeshViewer preview path. Further operations use that output's raw asset ID, never its preview.
- [ ] Preview generation/cache failure must not mark the backend operation failed or hide its raw output.

### MeshViewer load/fallback lifecycle

- [ ] Keep the existing Three.js renderer, GLTFLoader, DRACOLoader, MeshoptDecoder, GLB cache, and selection request lifecycle.
- [ ] Resolve preview by current logical asset ID + source revision; preview URL is viewer-private and cannot leak into workspace context or operation APIs.
- [ ] If preview exists, load it using the existing Draco decoder. If absent, load the original immediately and derive the preview asynchronously.
- [ ] If preview parse/decode fails, evict the bad cache entry and load the canonical original. Avoid an infinite preview/original retry loop.
- [ ] Preserve current model stats, animations, materials, transforms, selection request IDs, loading/error handling, and object disposal. If the preview encoder cannot preserve a required feature, skip preview for that asset and use raw.
- [ ] Use bounded work and memory: no unbounded queue of large meshes, no duplicate encodes for one source revision, no stale-result writes, and deterministic cleanup of worker, buffers, listeners, and Blob URLs.

### Downloads and workspace archive

- [ ] Keep the existing two export actions and single entry point: Single Mesh GLB and Workspace Archive. Do not add another download surface.
- [ ] Single Mesh GLB must fetch/convert from the backend canonical raw asset (using the existing backend asset/job download route with GLB output where supported), never serialize the active Draco-loaded viewer object.
- [ ] Workspace Archive continues to include persisted original workspace artifacts only. Browser preview cache files are never included.
- [ ] If the backend cannot resolve/convert the canonical original, show the existing download error feedback; do not fall back to preview bytes.

## 4. Encoder/dependency decision

- [ ] Existing Three.js GLTFExporter can create a self-contained preview input from supported loaded meshes; existing DRACOLoader only decodes and cannot produce Draco data.
- [ ] Do not add Node-only `draco3dgltf` to browser code. Validate a browser-supported loaders.gl GLTF/Draco writer path against the pinned package versions, Next.js bundling, worker/WASM loading, and the repo's Bun version before selecting it.
- [ ] Keep encoder dependencies minimal and exact-version pinned. Update `package.json` and `bun.lock` together using Bun lockfile generation; never hand-author lock entries or weaken frozen-lockfile CI.
- [ ] Verify the writer's documented constraints (single loaded buffer, triangle primitives, supported extensions/materials). Unsupported assets must fall back to original, not be silently altered.
- [ ] The user explicitly approved a narrow dependency exception for this Draco import/preview feature. This does not repeal the existing no-new-dependencies ban for unrelated viewport performance work.

## 5. Implementation order

- [x] Re-read `AGENTS.md` and `Docs/MISTAKES.md`; establish the exact feature-branch baseline and record the in-scope file list.
- [x] Trace upload, generation-result normalization, output-card normalization, every mesh operation payload, viewer selection, orientation replacement, Single Mesh GLB and Workspace Archive.
- [x] Implement one shared browser preview encoder/cache helper and test it on real GLB fixtures before viewer integration.
- [x] Keep preview ownership separate; wire the existing upload, generation, and output selection paths to the same helper.
- [x] Bind every operation/output to canonical backend file IDs and make missing-original handling fail closed.
- [x] Change Single Mesh GLB to fetch the backend raw asset and use existing server conversion, retaining the current two-action export UI.
- [x] Add focused tests for upload identity, asset/output identity, operation payload source, cache key/invalidation, preview fallback, stale selection, cancellation, and raw download.
- [ ] Update Architecture/API docs only where behavior changes. Keep this tracker active-work-only and under the AGENTS.md line limit.

## 6. Acceptance and final verification checklist

- [ ] Upload GLB, GLTF, OBJ, FBX, PLY and STL; raw backend bytes/filename remain unchanged; one Assets Panel entry only.
- [ ] Load imported and generated meshes; Viewer uses Draco when available and original on cache miss/failure.
- [ ] Verify outputs from Remesh/Retopology, UV, Segmentation, Texture/PBR and Rigging each display a Draco preview when renderable, with one output card only.
- [ ] Run a second operation from each tested output and inspect the request: only its canonical raw backend asset ID/path is submitted.
- [ ] Verify orientation replacement invalidates the old preview; re-selection creates/loads a preview for the new raw revision.
- [ ] Verify non-mesh outputs skip compression and are not made loadable as meshes.
- [ ] Verify preview failures never turn upload/generation/operation persistence into failure.
- [ ] Verify rapid selection changes, duplicate clicks, cancellation, two simultaneous assets, page refresh, cache quota failure, stale responses, and unmount cleanup.
- [ ] Verify Single Mesh GLB is generated/fetched from backend raw bytes; Workspace Archive contains raw persisted artifacts and no browser preview-cache objects.
- [ ] Run focused unit tests, Bun frozen install, TypeScript check, lint, production build, backend targeted tests, and PR CI; report exact commands/results.
- [ ] Complete all 10 mandatory AGENTS.md post-implementation audit checks in order. Do not merge while a check, required test, or CI gate is failing or unverified.

## 7. Remaining known boundaries

- Browser CacheStorage is per browser/device. A preview is regenerated on another device unless a future backend preview-artifact contract is separately approved.
- Draco is a delivery-size optimization, not geometry simplification or guaranteed render-FPS improvement.
- Any unsupported extension, external sidecar, point/line primitive, texture, skeleton, animation, or writer constraint that cannot be preserved safely triggers raw-viewer fallback.

## 8. Code-level source-identity hardening

- [x] Cross-check found that a local-only upload could pass its generated client-side ID as `mesh_file_id`; the old resolver could also auto-upload a Blob during operation submission.
- [x] Centralize canonical mesh-reference resolution. Prefer backend file IDs and server-backed URLs; do not confuse logical asset IDs with file IDs or select `localUrl` ahead of `viewUrl`.
- [x] Fail closed for Blob/data-only assets. Operation submission no longer auto-uploads or mutates the selected asset as a side effect.
- [x] Add focused tests for local-only rejection, canonical file ID resolution, download URL extraction, and server URL precedence.
- [x] Preserve workspace `asset_id` during orientation replacement while refreshing top-level and source `fileId` from the backend response.
- [ ] Verify Remesh, UV, Segmentation, Texture and Rigging submissions end-to-end against the backend with real persisted assets; this remains unverified without an executable repository runner.

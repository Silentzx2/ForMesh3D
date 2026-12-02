# Active Task Tracker

> **Updated:** 2026-12-02
> **Scope:** Outstanding export UX verification and Phase 2 implementation preparation (not yet authorized).

## Export UX verification

- [ ] Run the frontend CI workflow on the final `dev` revision: TypeScript check, ESLint, frontend contract tests, and production build.
- [ ] Verify both export actions in a browser at narrow and desktop viewport sizes, including keyboard focus, download failure feedback, and retry after failure.
- [ ] Verify workspace archive contents against a populated workspace containing each supported category and an empty category selection.

## Phase 2 — Source-aware Operation Outputs

**Status:** Planning and repository audit only. Do not begin implementation, modify application code, or create an implementation commit until the user explicitly authorizes it.

### Product contract

- [ ] Keep the Image-to-3D generated primary/source mesh exclusively in the existing Assets Panel flow. It must never be listed, fetched, or rendered as an output category/card in the Outputs Panel.
- [ ] Scope Outputs Panel data to the active workspace and selected raw source mesh; never mix data between workspaces or source meshes.
- [ ] Show only outputs from these operation categories: Retopology, Rigging, Segment, and Texture.
- [ ] Preserve the hierarchy: Workspace → selected source mesh → its operations → category sections → output cards.
- [ ] Keep categories as independent accordions. Fetch category output metadata only when that category is expanded.
- [ ] Use skeleton loading while requests are pending, explicit empty/error/retry states, and independent category failure handling.
- [ ] Load thumbnails lazily. Fetch/load the actual mesh asset only when the user invokes the existing viewer-loading action.
- [ ] Reuse the existing Mesh Viewer and existing asset-serving/storage mechanisms; do not create a parallel viewer or asset pipeline.
- [ ] On workspace/source change, immediately clear the previous visible context and reject stale responses. Cache only with workspace, source asset, operation, and category identity.
- [ ] Respect operation lifecycle and persistence status; do not present incomplete, failed, missing, or unregistered files as valid outputs.
- [ ] Preserve clear, purpose-based filenames and simple implementation structure; reuse existing models, helpers, components, and API clients wherever suitable.

### Repository and backend preparation

- [ ] Verify source lineage across chained operations. Distinguish the immediate operation input from the root raw source mesh; do not assume `input_asset_id` alone is the root source.
- [ ] Confirm how operation types map to Retopology, Rigging, Segment, and Texture categories using the actual routes/adapters and persisted operation records.
- [ ] Reuse the existing SQLite/SQLAlchemy workspace, asset, and operation records unless the audit proves a minimal schema change is necessary.
- [ ] Verify output registration, persistence status, thumbnail generation, workspace storage paths, and secure asset delivery end to end.
- [ ] Inspect existing workspace/asset/operation APIs and OpenAPI registration before proposing new endpoints. Add only the minimum source-scoped/category-scoped API surface that is genuinely missing.
- [ ] Define response fields and stable IDs from verified repository models; do not invent filenames, paths, or category records.
- [ ] Validate workspace ownership/access and resolve files through backend-controlled storage helpers, never caller-supplied filesystem paths.
- [ ] Make output registration idempotent and handle file-save/database-registration partial failures without duplicate or orphaned visible records.

### Frontend and reliability preparation

- [ ] Reuse the existing Phase 1 Outputs Panel; do not redesign or reimplement its completed behavior.
- [ ] Define typed API contracts and per-category loading, loaded, empty, and error states.
- [ ] Prevent stale-response races during rapid workspace/source switching; cancel requests where supported and validate request context before updating UI.
- [ ] Define cache invalidation/refresh behavior and avoid unnecessary repeat requests.
- [ ] Keep one category's loading/error state independent of other categories.
- [ ] Verify keyboard interaction, accessible labels, loading feedback, and responsive layout.
- [ ] Test source isolation, chained-operation lineage, category mapping, empty categories, failed operations, missing files/thumbnails, duplicate registration, refresh, and viewer loading.
- [ ] Run relevant backend/frontend tests, type checks, lint, and production build after implementation is authorized.

### Explicit non-goals

- Do not fetch or display the Image-to-3D generated primary/source mesh in Outputs Panel; it belongs only in Assets Panel.
- Do not create a global list of outputs across all workspace meshes.
- Do not add a new database table, storage system, temporary asset pipeline, duplicate generation endpoint, or unnecessary dependency without audit evidence and approval.
- Do not add a new Mesh Viewer, parallel mesh loader, or duplicate viewer state.
- Do not reintroduce the removed Preview/Keep/Discard workflow or the removed mesh-version selector.
- Do not add Download, Delete, Rename, or Version History controls in this phase. Any future deletion work requires a separate impact, lineage, database-consistency, and storage-cleanup design.
- Do not change the existing Generate Panel, Assets Panel, generation pipeline, or Phase 1 behavior as a side effect.

## Known archive boundary

- Collision artifacts are not currently represented by a canonical workspace archive directory. Add a collision category only after the storage contract is implemented and persisted.

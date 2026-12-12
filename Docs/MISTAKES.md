# MISTAKES (read before every task, append only)

## What belongs in this log
Record only durable lessons: policy/permission violations, user corrections/bans, repeatable process failures, and general prevention rules. Do not log one-off code defects.

## Entry format
Append at the bottom, one or two lines maximum:
`- [YYYY-MM-DD] [MISTAKE|USER-BAN] <durable rule> -> <prevention / correct action>`

Keep dates for historical entries. Merge duplicates rather than repeating the same lesson. USER-BAN entries are permanent and must not be weakened unless the user explicitly says so.

## Durable lessons

- [2026-12-02] [MISTAKE] Non-idempotent UI actions must not rely only on render-scheduled state to prevent duplicate submissions -> acquire a synchronous action lock and define explicit state transitions.
- [2026-12-02] [MISTAKE] Workspace filesystem access must not rely on caller-supplied paths or IDs alone -> enforce configured authentication and validate the authoritative SQLite workspace record before accessing storage; release DB resources.
- [2026-12-02] [MISTAKE] Task trackers must represent active work, not completed implementation history -> move completed work to the changelog and keep active limitations explicit.
- [2026-12-02] [MISTAKE] Audit findings must be verified against the exact target branch and commit -> never report a code finding based only on default-branch or stale search-index results.
- [2026-12-02] [USER-BAN] Do not reintroduce the removed Mesh Viewer mesh-version selector or its frontend version-history state/UI -> keep the active mesh selection and workspace persistence flow without a version picker.
- [2026-12-02] [MISTAKE] Removing stateful code blocks must preserve surrounding expression delimiters -> inspect enclosing syntax and run the relevant type-check before pushing.
- [2026-12-02] [MISTAKE] Removing shared state or type declarations without a full caller search can break unrelated flows -> search all references across the module and consumers, preserving helpers still used outside the removed feature.
- [2026-12-02] [MISTAKE] Tests must not preserve removed product behavior as an active contract -> remove obsolete behavior-mirroring tests and verify the currently shipped contract instead.
- [2026-12-02] [USER-BAN] Never display workspace Operation IDs as Job IDs in the job HUD or queue -> show only the canonical scheduler Job ID; keep operation IDs internal.
- [2026-12-02] [USER-BAN] Do not introduce parallel or AI-template UI/icon systems for workspace features -> reuse existing project components and icon set; create new components only when existing primitives cannot meet the requirement.
- [2026-12-02] [MISTAKE] A PR diff review does not replace the task lifecycle or 10-check audit -> verify the baseline, all checklist items, and executable checks before marking work complete.
- [2026-12-02] [MISTAKE] Repository changes must target the branch explicitly requested for the task -> verify the selected ref and expected head before every repository write.
- [2026-12-02] [MISTAKE] Wiring a viewer action without tracing the active MeshViewer selection path can update only a parallel store -> verify the actual model URL source and use the canonical WorkspaceContext selection lifecycle.
- [2026-12-02] [MISTAKE] Derived asset thumbnails must not fall back to a workspace-level primary-mesh preview -> resolve previews relative to the asset and use a placeholder when no asset-specific image exists.
- [2026-12-02] [MISTAKE] Viewer eligibility must account for multi-file formats and external sidecar resolution -> normalize glTF to a self-contained GLB before using the single-URL viewer loader.
- [2026-12-02] [USER-BAN] Viewport performance work must reuse the existing Three.js, loader, and cache architecture without adding dependencies or touching unrelated systems -> keep changes confined to the viewer and directly owned tests/docs.
- [2026-12-02] [MISTAKE] Browser preview encoders must be verified against the target bundler, worker/WASM runtime, package versions, and actual asset fixtures before adoption -> reject Node-only encoders and validate browser encode/decode round trips before locking dependencies.
- [2026-12-02] [MISTAKE] A derived viewer preview must never replace canonical asset URLs or operation inputs -> keep preview identity separate and resolve operations/downloads from the backend asset record.
- [2026-12-02] [MISTAKE] A task-scoped dependency approval does not repeal a broader permanent dependency ban -> record the narrow exception and preserve the original USER-BAN for unrelated viewport work.
- [2026-12-02] [MISTAKE] Client-generated local file IDs and Blob URLs must never be treated as persisted mesh references -> resolve operations from backend file identity and fail closed without side-effect uploads.
- [2026-12-02] [MISTAKE] Workspace asset IDs and uploaded file IDs are distinct identities -> keep the stable asset ID for workspace lineage and update fileId only from the backend upload response.
- [2026-12-03] [USER-BAN] Do not repeatedly run `bun run dev` or `bun run build` as routine verification checks -> use `bun run tsc --noEmit` (and `bun test`) unless a production build is explicitly requested.
- [2026-12-03] [MISTAKE] Merging unrelated, frequently-changing state into one React context causes full-tree re-renders on every tick -> split contexts into focused slice hooks and keep telemetry subscribers isolated.
- [2026-12-03] [MISTAKE] Sampling frame time across idle gaps in an on-demand renderer falsely downscales resolution -> gate frame-time adaptation on continuous active frames and coalesce canvas resizes per animation frame.
- [2026-12-03] [MISTAKE] Running heavy geometry encoding on the main thread or loading runtime codecs from public CDNs freezes the UI and fails offline -> keep heavy compression off the UI thread and vendor static decoders locally.
- [2026-12-03] [USER-BAN] Never remove, merge, slow, or retime the 5-second GPU/VRAM/system telemetry polling -> keep both `/api/v1/system/stats` pollers intact while isolating context consumers.
- [2026-12-03] [MISTAKE] Resolving derived operation lineage strictly from exact asset IDs or dropping metadata in history/completion breaks Tool Results discovery -> fall back to workspace active/retained base meshes on the backend and preserve `sourceAssetId`/`operation_type` end-to-end.
- [2026-12-05] [USER-BAN] Do not add or reintroduce wheel_compat.py or hardcoded wheel-filename validation in install.sh -> keep install_local_wheel() free of external wheel-allowlist checks so new wheels work without blocking.
- [2026-12-06] [MISTAKE] Derived artifacts were downloadable while their source state was stale (needsBind) -> gate the export action itself on the stale flag, not only on an advisory warning; keep the fallback unrigged path from silently replacing a rigged download.
- [2026-12-06] [MISTAKE] Bone-name-keyed exports and animation tracks assume unique names -> enforce uniqueness in the rename/creation helper at the source, never only when building the downstream name map.
- [2026-12-06] [MISTAKE] `SkeletonUtils.retargetClip` emits `.bones[Name]` tracks that `GLTFExporter` silently drops -> normalize to `Name.property` before binding/export and assert the exported GLB contains animations.
- [2026-12-06] [USER-BAN] Do not edit `Docs/TASKS.md` when the user is only locking/confirming a plan verbally during discussion -> keep plan notes in session context and modify `Docs/TASKS.md` only when explicitly asked to edit that file.
- [2026-12-06] [USER-BAN] Do not write custom helper/mesh/validation boilerplate in model adapters when upstream `thirdparty` pipelines already provide it -> keep adapters thin (~60-100 lines) by calling `backend/loader.py`, `core/utils/upstream.py`, and upstream pipeline/utility functions directly.
- [2026-12-06] [USER-BAN] Never clean, strip, or delete `Docs/TASKS.md` during active multi-phase work -> only correct inaccurate details, improve the plan, and mark checkbox/status states in `Docs/TASKS.md`.
- [2026-12-07] [MISTAKE] Repository edits must not begin before reading the complete AGENTS.md and Docs/MISTAKES.md, stating the one-line scope, and recording the working-tree baseline -> complete the start gate before any write; if local status is unavailable, record that limitation and establish the exact remote base/head first.
- [2026-12-08] [MISTAKE] Treating missing keys and explicit null identically in schema validators silently turns invalid nulls into defaults -> use a dedicated missing sentinel so omitted keys backfill while explicit null fails validation.
- [2026-12-08] [MISTAKE] Debouncing controlled React inputs without local draft state, blur flush, or entity-switch timer cancellation causes visual snap-back and cross-model state leaks -> keep local draft values while debouncing, flush on blur/unmount, key per entity, and cancel stale timers on model switch.
- [2026-12-08] [USER-BAN] Responsive work must reuse the shipped UI and keep the desktop layout intact  -  do not build a separate mobile UI or remove desktop logic -> add responsive overrides only; verify existing panels, flyouts and dock on phone/tablet plus an unchanged desktop screenshot.
- [2026-12-08] [MISTAKE] Bottom-anchored alerts and full-screen phone overlays can cover the action dock or trap the user with no exit -> place transient alerts clear of docks/flyouts and give every full-screen overlay an explicit close control.

- [2026-12-08] [USER-BAN] Keep personal MCP authentication proportionate; do not add OAuth, users, RBAC, scopes, token dashboards or enterprise security workflows -> use one server-configured Bearer token with only basic transport, host/origin and secret-redaction protections.
- [2026-12-08] [USER-BAN] When the user explicitly instructs work directly on `dev`, do not create or switch to a task branch -> inspect and update `dev` with expected-SHA protection.
- [2026-12-09] [USER-BAN] Do only the requested Task MD scope and directly verified gaps; do not broaden changes, refactor adjacent systems, or touch unrelated files -> every modified file must map to a requested requirement or a proven in-scope defect.
- [2026-12-10] [USER-BAN] Do not modify unrelated MCP tools or working subsystems during an upload-tool task -> restrict edits to the upload tool contract, its direct prompt/catalog consumers, and focused tests/docs.

- [2026-12-10] [MISTAKE] Do not claim a named review agent/tool ran unless its invocation was available and completed -> verify tool availability; label a manual review as manual.
- [2026-12-10] [MISTAKE] Git tree commits must use the current branch HEAD tree, not an older ancestor tree -> verify the commit diff against its parent before moving the branch ref.

- [2026-12-10] [MISTAKE] Do not replace large router sections using the next route decorator as a boundary -> inspect the complete intervening route inventory and compare removed function names before creating the commit.
- [2026-12-10] [MISTAKE] When directly invoking FastAPI route functions in tests, pass explicit values for Query defaults -> direct calls do not receive FastAPI's request-time default resolution.

- [2026-12-11] [USER-BAN] Keep all S1-S4 security work on `security-fix`; do not write to `dev` -> verify the target branch and expected HEAD before every repository write.
- [2026-12-11] [USER-BAN] Do not compress a detailed security roadmap to satisfy an arbitrary Docs/TASKS.md line cap -> remove the obsolete TASKS line limit from AGENTS.md and document the full phase scope, evidence and approval gates in Docs/TASKS.md.
- [2026-12-11] [MISTAKE] Hardening a read path by requiring a new authority (DB record, canonical root) silently broke legacy data that other helpers still explicitly support -> before adding the gate, grep every legacy fallback and keep them working; wire the new regression tests into CI in the same change.

- [2026-12-11] [MISTAKE] Handing a server secret to the browser (public key endpoint or client header code) breaks the trust boundary that the key exists to protect -> inject server-only credentials inside the server-side proxy route; keep client requests key-free.
- [2026-12-11] [MISTAKE] Backend modules imported as `backend.*` pass pytest but crash at runtime (uvicorn cwd=backend uses top-level `core`/`services`/`api`) -> always use top-level imports inside backend code and smoke-test `python -c "import <module>"` from `backend/`.
- [2026-12-11] [USER-BAN] Delete must be permanent and single-step; do not reintroduce a trash/restore/purge system or a "delete permanently" checkbox, and the deleted asset must vanish from the assets panel immediately -> remove rows+files in one backend call, refresh/invalidate panel state on success.
- [2026-12-11] [MISTAKE] Switching a route body to `get_scheduler(request)`/`request` without adding the `request: Request` parameter makes FastAPI raise NameError at request time (500) while everything else looks fine -> after any handler signature refactor, grep `request` usage per route and smoke-call the endpoint.
- [2026-12-11] [MISTAKE] A model parameter schema's `options` list can drift from the adapter/route's advertised formats and reject valid input before inference -> derive/assert format option lists against the model's declared supported outputs and cover the contract with a test.

- [2026-12-11] [MISTAKE] Dismissing a review-flagged privacy issue as "design" left the bridge forwarding a client-local absolute path to non-loopback servers -> gate path-mode uploads on a loopback endpoint and return a clear error instead of leaking paths.

- [2026-12-11] [MISTAKE] MCP server `download_asset` returned internal loopback URL and unvalidated `format` parameter after `e4dc2e9` refactor -> return relative route with validated `?format=`; drop unused `backend_url`; add tests.
- [2026-12-11] [MISTAKE] `triflow_retopology` model enabled in config but weights missing on this host -> disable in `models.yaml` until weights are provisioned; remote GPU machine has them.
- [2026-12-12] [MISTAKE] Adapter weight resolution duplicated the pretrained path instead of using the shared `backend/loader` resolver, so `MODEL_STORAGE_ROOT` weights were missed and TriFlow silently fell back -> resolve all weights via `get_model_weights_dir`/`resolve_pretrained`; never hardcode the pretrained root.
- [2026-12-12] [USER-BAN] When the owner explicitly requires a repository with no test files, remove all test/spec files and test-only CI jobs; preserve non-test static checks -> verify the full repository tree contains no test/spec files or test directories.

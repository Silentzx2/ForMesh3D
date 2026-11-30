# Active Task Tracker

> **Updated:** 2026-11-30  
> **Scope:** Consolidated legacy-architecture, compatibility, dead-code, and migration audit for the current `dev` branch.  
> **Rule:** This is an investigation and migration plan, not authorization to delete code immediately. A legacy-looking name is not proof of dead code.

## 1. Current implementation status

| Area | Current state | Audit interpretation |
|---|---|---|
| Workspace persistence | SQLite owns workspace, asset, job, and operation state | Canonical architecture; preserve |
| Image-to-3D | Frontend sends `POST /api/v1/generate` | Unified request entry point |
| Texture generation | Separate `POST /api/v1/texture` workflow also exists | Verify whether it is an intentional specialist tool or overlapping generation path |
| Model registration | `models.yaml` + `ModelFactory.ADAPTER_REGISTRY` | Manifest/factory alignment must be checked |
| Model parameters | Manifest defaults/capabilities + request overrides | Canonical direction; remove duplicate legacy contracts only after caller migration |
| UV | PartUV adapter and UV workspace panel | Active capability; do not classify as dead |
| Retopology / segmentation / rigging / animation | Dedicated adapters and operation flows | Preserve unless end-to-end reference audit proves otherwise |
| Runtime | Single-worker and Redis multi-worker entrypoints | Separate supported modes, not automatically duplicate/dead |
| Direct3D-S2 | Retained but disabled as unstable | Intentionally retained; not dead-code deletion candidate |
| GPU validation | Hardware/checkpoint dependent | CPU CI is not proof of inference readiness |

## 2. Confirmed legacy or compatibility surfaces

### 2.1 Image-to-3D model IDs and feature naming
- **Files:** `backend/core/scheduler/model_factory.py` (registry and `LEGACY_IMAGE_TO_RAW_ALIASES`, approximately lines 30–205); `features/workspace/utils/buildGenerationParameters.ts` (capability inference and request builder); `backend/api/routers/mesh_generation.py` (request normalization).
- The factory still registers several IDs containing `image_to_raw_mesh` and `image_to_textured_mesh`, alongside newer `image_to_3d` IDs. The legacy alias map converts selected textured IDs to `image_to_3d` IDs.
- `get_model_adapter()` logs legacy resolution and defaults `feature_type` to `image_to_raw_mesh`. `create_model_from_config()` also rewrites selected legacy feature values.
- **Impact:** old identifiers remain visible in registry/config/logging and can continue entering runtime. This is not merely cosmetic if old IDs are still selected by manifests, stored jobs, tests, or external clients.
- **Task:** inventory every model ID in `models.yaml`, frontend defaults, saved settings, tests, scripts, DB/job payloads, adapters, and vendor integration. Define one canonical operation/feature vocabulary for image-to-3D and represent texture as an explicit output/capability option where appropriate. Keep vendor-specific model IDs stable when they identify genuinely different models.
- **Do not:** blindly rename model IDs or collapse raw and textured adapter behavior. Preserve model identity and actual output capabilities.

### 2.2 Legacy texture-resolution request field
- **Files:** `features/workspace/utils/buildGenerationParameters.ts` (request body builder, approximately lines 220–390); `features/workspace/utils/buildTextureGenerationParameters.ts` (request body); `backend/api/routers/mesh_generation.py` (normalization around lines 1000–1035).
- Frontend still sends `texture_resolution_preset`; backend explicitly pops and accepts it as a fallback beside `texture_resolution`.
- **Task:** choose one canonical resolution representation, migrate all frontend builders and stored/request fixtures, then remove the fallback parser and stale comments only after contract tests prove no caller needs it.
- **Risk:** texture resolution can silently fall back or change if numeric and preset values are not normalized consistently.

### 2.3 Deprecated generation request fields
- **File:** `backend/api/routers/mesh_generation.py` (request schema around lines 210–265).
- `mesh_style`, `requested_quality`, `object_type`, and `symmetry` are explicitly marked deprecated and still validated by the request model.
- **Task:** search frontend, API clients, docs, tests, scripts, saved job payloads, and external-client contract. If no supported caller remains, remove fields and validators together; otherwise document a dated compatibility boundary.
- **Risk:** removing schema fields can reject old clients or historical requests.

### 2.4 Nested seed compatibility
- **File:** `backend/api/routers/mesh_generation.py` (parameter normalization around lines 990–1005).
- Backend accepts `model_parameters.seed` when top-level `seed` is absent.
- **Task:** standardize on the top-level request seed, migrate callers/fixtures, then remove nested fallback. Keep model-specific parameters separate from generic request controls.

### 2.5 Legacy texture flags and mixed parameter locations
- **File:** `backend/api/routers/mesh_generation.py` (normalization around lines 1015–1045).
- Backend accepts texture flags from top-level fields and nested aliases including `texture_enabled`, `generate_texture`, `generateTexture`, `auto_paint`, and `texture_settings`.
- **Task:** define one typed request contract; migrate frontend and tests; remove only aliases proven unused. Keep actual texture-generation capability and model-specific texture settings.
- **Risk:** boolean precedence currently determines whether output is textured; a careless cleanup could change default behavior.

### 2.6 Mixed upload storage layouts
- **File:** `backend/api/routers/file_upload.py` (upload helper around lines 745–790).
- Mesh uploads create a per-upload workspace under storage, while non-mesh uploads still use the legacy UUID/sharded `UPLOAD_BASE_DIR/<type>/<prefix>` layout.
- **Task:** inventory every upload type and its consumers (images, masks, motion clips, textures, and other supported files). Decide which must become workspace assets and which are intentionally temporary/input-only. Specify migration, retention, cleanup, and download behavior before changing paths.
- **Risk:** old paths may be referenced by queued jobs, browser state, or external integrations.

### 2.7 Legacy FileStore registration beside SQLite assets
- **File:** `backend/api/routers/file_upload.py` (mesh upload persistence around lines 1330–1370).
- Mesh upload creates SQLite workspace/asset records and a manifest projection, then also registers metadata in the legacy `file_store` when available.
- **Task:** trace all readers of FileStore metadata and all consumers of returned `file_id` values. Decide whether FileStore is still a required compatibility index or can be replaced by DB-backed asset lookup. Remove dual-write only after consumers and migration are covered.
- **Rule:** SQLite remains authoritative; do not let FileStore or `metadata.json` override DB state.

### 2.8 Duplicate system route mounts
- **Files:** `backend/api/main_singleworker.py` and `backend/api/main_multiworker.py` (router registration around lines 315–335).
- Both runtime entrypoints mount `system.router` at `/api/v1/system` and again at `/api/v1` under the `System-Direct` tag.
- **Task:** enumerate actual OpenAPI paths and all frontend, script, health-check, and external callers of the direct aliases. Migrate callers to the canonical `/api/v1/system` namespace, then remove the direct mount only if no supported client depends on it.
- **Risk:** duplicate paths may be relied on by clients even if the frontend does not call them.

## 3. Required repository-wide audit work

1. **Complete reference inventory:** search all tracked source, tests, scripts, workflows, docs, config, and vendor integration for deprecated names, aliases, old endpoint paths, old storage roots, compatibility comments, TODO/FIXME markers, and duplicate implementations. Record exact file and line evidence.
2. **Runtime reachability:** for each candidate, trace import → registration → route → request builder → scheduler/worker → model factory → adapter → persistence → reader. Classify as active, compatibility-only, unreachable, duplicate, intentionally disabled, or unknown.
3. **Endpoint contract audit:** compare both runtime entrypoints, live router registration, generated OpenAPI, frontend API clients, and API documentation. Identify old image-to-raw/image-to-textured routes or names that still execute versus names that appear only in logs/docs.
4. **Model registry audit:** compare every manifest model ID with factory registrations, adapter classes, adapter package exports, UI selection, tests, checkpoints, and third-party source. Flag duplicate IDs that resolve to the same adapter separately from genuinely distinct models.
5. **Storage/persistence audit:** identify all storage roots, legacy upload directories, FileStore readers/writers, manifest projections, DB records, cleanup jobs, and migration paths. SQLite remains the authority.
6. **Dead-code audit:** verify unused exports, functions, classes, imports, files, branches, feature flags, and adapters with repository-wide references and runtime entrypoints. Search results alone are insufficient evidence.
7. **Duplicate-logic audit:** locate repeated validation, parameter normalization, file lookup, endpoint construction, model resolution, and status mapping. Consolidate only when behavior and ownership are equivalent.
8. **Logging audit:** trace the exact log statements producing `image_to_raw_mesh`, `image_to_textured_mesh`, or other retired terminology. Replace misleading labels with canonical operation/model/output fields; do not hide useful model-specific details.
9. **Documentation drift:** align README, Architecture, API docs, PRD, Design, Decisions, Memory, and vendor notes with verified runtime behavior. Keep this tracker limited to active work.
10. **Third-party boundary:** inspect the separate ForMesh3D third-party/vendor repository and pinned revisions. Do not delete or rewrite upstream files as part of application cleanup; preserve licenses and attribution.

## 4. Proposed migration order

- [ ] **P0 — Establish baseline:** record `dev` HEAD, working-tree/branch state, current API route/OpenAPI inventory, frontend callers, backend test baseline, and relevant CI workflows.
- [ ] **P1 — Canonical generation contract:** define operation type, model ID, output mode, texture controls, seed, and parameter ownership. Trace the current image-to-3D logs to their exact emitters.
- [ ] **P2 — Migrate callers:** update frontend builders, API clients, tests, scripts, fixtures, docs, and any persisted payload readers to the canonical contract.
- [ ] **P3 — Remove verified compatibility:** remove legacy aliases, deprecated schema fields, nested parameter fallbacks, duplicate route mounts, and old log labels only after zero-supported-caller evidence.
- [ ] **P4 — Unify upload persistence:** decide per upload type whether it is a durable workspace asset, temporary input, or external reference; migrate readers before changing storage layout or FileStore writes.
- [ ] **P5 — Dead/duplicate code cleanup:** remove only proven unreachable code and orphan files; retain disabled/experimental adapters when intentionally held for future validation.
- [ ] **P6 — Verify:** run focused backend/frontend contract tests, applicable CI commands, OpenAPI comparison, route/caller search, workspace reload tests, and storage/DB consistency checks. Record exact commands and outcomes. GPU inference validation must be reported separately with hardware/checkpoint details.
- [ ] **P7 — Close audit:** update this file with completed items, remaining exceptions, migration notes, and evidence. Do not claim full cleanup until all runtime modes and supported clients are covered.

## 5. Explicit keep / do-not-delete list

- Keep `POST /api/v1/generate` and the working image-to-3D execution path.
- Keep real texture-generation functionality; determine whether `/api/v1/texture` is a distinct specialist operation before considering consolidation.
- Keep model adapters, manifest entries, scheduler/worker execution, resource planning, workspace operations, upload/download routes, and SQLite persistence.
- Keep PartUV / Smart UV, TriFlow retopology, PartField segmentation, SkinTokens/UniRig rigging, and ARDY animation unless a separate evidence-backed removal decision is made.
- Keep Direct3D-S2 source, adapter, patcher, and manifest entry disabled until its full upstream pipeline passes the documented readiness gate.
- Keep single-worker and multi-worker modes unless product scope explicitly drops one and its deployment/caller references are migrated.
- Do not delete user data, database tables, third-party sources, model checkpoints, or historical assets during code cleanup.

## 6. Existing follow-ups retained

- [ ] Keep Direct3D-S2 disabled until refiner, VAE decode, and final mesh extraction produce valid geometry end-to-end; record GPU, VRAM, driver/CUDA/PyTorch, checkpoint, parameters, and output validation before re-enabling.
- [ ] Record full GPU validation for each model claimed as supported; CPU contract tests do not certify GPU inference or output quality.
- [ ] Validate ARDY coordinate handedness and physical translation units against real output from the supported checkpoint.
- [ ] Add manifest-driven model-parameter sections and concise usage guidance to Texture, Retopology, UV, Segmentation, Rigging, and Animation advanced flyouts. Keep each panel's existing settings unchanged; additive UI only.

## 7. Verification commands

Frontend (use the repository's current CI workflow as authority):
```bash
bun install --frozen-lockfile
bun run test
bun run lint
bun test
bun run build
```

Backend: follow `.github/workflows/backend-runtime-ci.yml` for the exact compile and test matrix. Also inspect generated OpenAPI for both runtime modes. GPU inference is a separate hardware-dependent verification and must not be inferred from CI.

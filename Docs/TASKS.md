# Active Task Tracker — Hi3D v1.0 Isolated Refinement Service
> **Status:** PHASE 3 COMPLETE (ready for Phase 4 real GPU validation) | **Target branch:** `feature/hi3d-isolated-service` | **Upstream:** `backend/thirdparty/Hi3Dv1.0` (`sparc3d`)
> **Rules:** Follow `AGENTS.md` (Priority Rules, Lifecycle Gate, 10-check audit, `<=150` lines here). **Do NOT delete `Docs/TASKS.md` after completion** — keep updated with checked boxes.

## Guardrails (Do / Do Not)
- **DO (Direct Upstream + YAML/UI Driven):** Import and run upstream `sparc3d` (`Sparc3DPipeline`) directly inside a thin `BaseModel` adapter; drive parameters (`resolution`, `num_inference_steps`, `remove_background`, `sequential_cpu_offload`, `preserve_transform`, `output_format`, `seed`) from `backend/config/models.yaml` (`parameter_ui` + `default_parameters`) and UI (`ModelAdvancedParams`).
- **DO (Reuse Existing Architecture):** Reuse API -> scheduler/job -> worker -> SQLite/workspace storage (`<workspace_id>/refine/`), `process_file_input`/workspace mesh resolution, `outputs`, `archive`, and `WorkflowEditorPage`.
- **DO NOT:** Never reimplement Sparc3D math/models, add a parallel queue/DB/left-rail tab/export entry point, auto-download checkpoints at runtime (`local_files_only=True`), alter `requirements*.txt` without approval, add CPU inference, or touch `sm >= 80` native `flash_attn` behavior.

---

## Workspace CSS Performance — Manual Verification (PENDING)

- [x] Code pass shipped on `dev`: F1, F2, F3, F5, and F6. F4 canvas alpha and F7 universal radius were intentionally left unchanged.
- [ ] In Chrome DevTools, enable Rendering → Frame Rendering Stats, load a representative mesh, orbit for 10 seconds, and record FPS plus Layer Borders before/after the code pass.
- [ ] Capture 5 seconds in Performance and inspect GPU versus Scripting lanes; confirm hardware acceleration in `chrome://gpu`.
- [ ] Only consider F4 after measured GPU compositing evidence and separate approval. Keep F7 deferred until its visual/cascade impact is reviewed.

## Phase 0 — Full Audit & Plan Sync (DONE)
- [x] **Code & dep audit:** Audited `Hi3Dv1.0/sparc3d/` and ForMesh3D backend/frontend registries + `modern-web-guidance` (`tabs`, `toolbar`).
- [x] **Env & kernel probe:** Probed `3daigc-api` conda env (`Python 3.10.22`, `torch 2.6.0+cpu`, `huggingface_hub 2.6.0`, `accelerate 1.15.0`, `trimesh 4.12.0`, `sqlalchemy 2.0.23`, `pytest 9.0.3`, `sparc3d` top-level import OK; CUDA/GPU/`flash_attn`/`spconv`/`triton`/`transformers`/`pyfqmr`/`rembg` absent in this CPU Studio) + `bun`/`node v22.23.5`.
- [x] **Findings synced:** Updated Phases 1–4 below with exact verified file paths, symbols, and constraints.

### Phase 0 Findings (Verified)
- **Env gap (must test in CUDA container):** `Hi3Dv1.0` measured `PyTorch 2.5.0+cu124`, `spconv-cu120==2.3.6`, `flash-attn==2.7.4.post1`, `transformers==4.46.3`; ForMesh3D CUDA stack uses `PyTorch 2.6.0+cu124`, `spconv-cu124`, `transformers==4.44.2`, `huggingface_hub>=0.25,<0.26`. Run Phases 1–3 + CPU contract tests + `bun` checks now; verify real GPU imports/kernels in-process on the `--cuda` GPU host in Phase 4 before considering isolation or enabling.
- **Upstream pipeline constraints (`sparc3d/`):**
  - `loader.py`: local dir requires all 8 files (`model_index.json`, `scheduler/scheduler_config.json`, `vae/`, `transformer_512/`, `transformer_1024/`) + separate local `dinov2-large` & `clip-vit-large-patch14`; `system.py` `_is_model_weights_available` only scans `cfg.model_path`, so readiness must check DINO/CLIP dirs too.
  - `full_attn.py`: hard-imports `flash_attn` (`flash_attn_varlen_qkvpacked_func`, `flash_attn_varlen_kvpacked_func`) -> gate to `sm >= 80` (optional `patcher/hi3d/` SDPA shim only if `sm < 80` support is requested).
  - `sparc3d_pipeline.py`: `progress_callback` binds in `from_pretrained()` -> swap per-request callback & check cancellation per step; `transformer_1024` lazy-loads alongside `transformer_512` unless `enable_sequential_cpu_offload` is active; `DECODE_FEATURE_CEILING = 12_000_000` raises `RuntimeError` before next pass; `_decode_latents` calls `torch.autocast` without explicit `dtype`.
  - `postprocess.py`: `validate_mesh` requires triangle `[F, 3]` faces -> triangulate quad/scene inputs first; `postprocess_mesh` mean-centers & unit-scales (`preserve_transform` option needed if scale must be kept) and outputs `1M`/`2M` faces (`TARGET_FACE_COUNTS`).
- **DB & cross-layer schema:** `database_models.py` `operation_type` is `String(32/64)` (no SQLite migration needed). `outputs` (`system.py`), `archive` (`system.py`), `ExportModal.tsx`, `ViewportToolOverlay.tsx`, `apiClient.ts`, `workflows.py`, and `workflowCore.ts` all enumerate categories/nodes explicitly and must include `refine` / `mesh_refinement`.

---

## Phase 1 — Backend Deep Wiring & Thin Direct-Upstream Adapter (DONE)
- [x] **Manifest & factory:** Added `mesh_refinement` -> `hi3d_v10_mesh_refinement` (`enabled: false`, `stability: unstable`, `vram_requirement: 24576`, `vram_requirements_per_resolution` 512/1024/1536, `parameter_ui` + `default_parameters` incl. `preserve_transform`) in `backend/config/models.yaml`; registered in `ModelFactory.ADAPTER_REGISTRY` (`model_factory.py`), `manager.sh` (`[20]`), and `backend/scripts/download_models.sh` (`hi3d` + DINOv2/CLIP, `-v`, `all`).
- [x] **Thin adapter (`backend/adapters/hi3d_adapter.py`):** Subclassed `BaseModel`; resolves `backend/thirdparty/Hi3Dv1.0` via `upstream.py` and local weights via `backend/loader.py` (`Hi3D`, `dinov2-large`, `clip-vit-large-patch14` with `local_files_only=True`); directly runs upstream `Sparc3DPipeline`, `validate_mesh`, and `remove_background`; supports `preserve_transform` restore, honors scheduler `gpu_id`, keeps `sm >= 80` native (`patcher/hi3d/pre_ampere_sdpa.py` isolated on `sm < 80`), and writes directly to `<workspace_id>/refine/<workspace_id>.glb` (`_v002`...).
- [x] **Endpoint (`backend/api/routers/mesh_refinement.py`):** Implemented `POST /api/v1/refine` (mesh + image resolution via `process_file_input` & workspace active-mesh fallback, post-merge `model_parameters` 422 validation), `GET /api/v1/refine/available-models`, `GET /api/v1/refine/supported-formats`; mounted in `main_singleworker.py` & `main_multiworker.py` with `verify_api_key`.
- [x] **Scheduler, storage, outputs, readiness & tests:** Added `_FEATURE_TO_OP_TYPE["mesh_refinement"] = "refine"` (`multiprocess_scheduler.py`, persists `add_asset` + `update_workspace_active_mesh`), `_TOOL_FOLDER_MAP["refine"] = "refine"` (`file_utils.py`), `outputs` (`category_types["refine"]`), `archive` (`valid_categories`/`category_dirs["refine"]`), `_is_model_weights_available` DINO/CLIP check + `_model_supports_download` (`system.py`), `mesh_refinement` node (`backend/services/workflows.py`), and `backend/tests/test_mesh_refinement_api.py` (15 backend tests passing).

---

## Phase 2 — UI, `Refine` Pill & Workflow Wiring (DONE)
- [x] **Types, API client & state:** Added `MeshRefinementRequest` (`types/api.ts`), `WorkspaceOutputCategory` `'refine'` + `refineMesh` (`services/apiClient.ts`), `isDerivedWorkspaceAsset` `'refine_'`/`'mesh_refinement_'`/`refine/` guards, `requestedGenerateTab` + `openRefineWithActiveMesh` + synchronous-locked `runMeshRefinement` (`WorkspaceContext.tsx`, `workspaceSlices.ts`).
- [x] **Refine UX (`ActiveMeshBar` + `GeneratePanel`):** Added `Refine` mode (`Image` | `3D Mesh` | `Refine`, `tablist`/`aria-selected` + keyboard arrow nav) in `GeneratePanel.tsx` switching model filter to `mesh_refinement`, preserving `Refine` tab on image drop, reusing `ActiveMeshBar` + `Seed` + `ModelAdvancedParams`; added shared `showRefineAction` `Refine` pill on `ActiveMeshBar` (`RemeshPanel`, `UVPanel`, `SegmentationPanel`, `TexturePanel`) jumping to `Model -> Refine`.
- [x] **Outputs, Archive & Workflows UI:** Added `'refine'` to `OUTPUT_CATEGORIES` (`ViewportToolOverlay.tsx`), `OUTPUT_EXPORT_CATEGORIES` + `ARCHIVE_CATEGORIES` (`ExportModal.tsx`), `STATIC_NODE_CATALOG` (`workflowCore.ts`), and `features/workspace/refineUiWiring.test.ts`.

---

## Phase 3 — Refine Runtime Logic, Edge Cases & Contract Tests (DONE)
- [x] **Input & conditioning guards:** Added quad triangulation guard (`trimesh.geometry.triangulate_quads`) before `validate_mesh` in `hi3d_adapter.py`, opt-in `rembg` (`remove_background`), and post-merge `model_parameters` 422 validation in `mesh_refinement.py`.
- [x] **Progress, cancellation & memory:** Bound `_on_progress` with `cancel_check`/`cancel_event` (`InterruptedError` -> `cancelled: True`) + `finally` cleanup, `enable_sequential_cpu_offload` before `.to()`, and mapped `DECODE_FEATURE_CEILING = 12_000_000` + CUDA OOM (`empty_cache()`) errors cleanly.
- [x] **Transform & viewport safety:** Verified `preserve_transform` inverse center/radius math (`test_mesh_refinement_api.py`) and 80k+ face edge-capping (`meshStats.test.ts`).
- [x] **Contract & UI tests:** Added `test_hi3d_adapter_phase3_guards_progress_cancel_ceiling_and_quads` (`pytest`: 16 passed) and verified `bunx tsc --noEmit` + `bun test` (215 pass).

---

## Phase 4 — Real GPU Validation, Licensing & Readiness Gate
- [ ] **Real GPU & quality proof:** Run on CUDA GPU with real weights (`512`/`1024`/`1536`, cold/warm latency, Triton first-compile, peak VRAM/RAM, `sequential_cpu_offload`, cancel, workspace reload, downstream UV/Retopo/Texture); record hardware/software revisions.
- [ ] **Licensing & docs sync:** Enforce Hi3D Open License v1.0 (`LICENSE`, `NOTICE`, `Powered by Hi3D 1.0`, 200k MAU / $1M clause) + DINOv2/CLIP terms in `Docs/THIRD_PARTY_LICENSES.md`; flip `enabled: true` only after Phase 4 passes; sync `README.md` & `Docs/` (`ARCHITECTURE.md`, `api-documentation.md`, `DESIGN.md`, `PRD.md`, `CHANGELOG.md`), run `AGENTS.md` 10-check audit, and **keep `Docs/TASKS.md` intact**.

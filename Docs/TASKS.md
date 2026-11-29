# ForMesh3D — Task Tracker

> **Branch:** `dev` | **Updated:** 2026-11-29

---

# PART 1 — My Original Plan (before your correction)

> This is the 4-step plan I gave in chat, kept verbatim in intent.

## Current state (the gap)

| Stage | Status |
|---|---|
| `models.yaml` has `default_parameters` + capability ranges | ✓ |
| Scheduler injects them when UI omits a key (`multiprocess_scheduler.py:L1064`) | ✓ |
| API `/system/models` returns `capabilities` but **not** `default_parameters` (`system.py:L395-427`) | ✗ |
| UI type `ModelRuntimeDetails` has no `default_parameters` (`types/api.ts:L216`) | ✗ |
| `buildGenerationParameters` sends only `seed` in `model_parameters` (`:L255`) | ✗ |
| Router passes `model_parameters` into job inputs (`mesh_generation.py:L1280 **params`) | ✓ |
| GeneratePanel renders texture pills from `capabilities.supported_texture_resolutions` | ✓ (keep as-is) |

## My 4 steps

1. **API expose params** — `system.py:L426`: add `"default_parameters": getattr(cfg, "default_parameters", {}) if cfg else {}`. Keep capabilities untouched.
2. **TS type** — `types/api.ts:L239`: add `default_parameters?: Record<string, unknown>;` beside `capabilities`.
3. **Request pass-through** — `buildGenerationParameters.ts:L255`: `const modelParameters: Record<string, unknown> = { ...(settings.modelParameters ?? {}) };` before seed/native target.
4. **UI control in GeneratePanel** — after Texture section (`:L920`): read `selectedModelDetail?.default_parameters`; render "Model Parameters" block; if `params.sdf_resolution` → pills from `capabilities.supported_geometry_resolutions` (512/768/1024); write into `generationSettings.modelParameters.sdf_resolution`. No hardcoded model IDs.

## My verification plan
- `bun run test` (tsc), `python -m compileall`, one small test for `sdf_resolution` pass-through.

## My stated risk
Router strips a fixed key list from `model_parameters` (`mesh_generation.py:L972-1019`) — `sdf_resolution` not in it, so reaches adapter. Sampler-profile dicts also pass through; UI should only render scalar params.

---

# PART 2 — Audit of My Plan Against Your Requirement

## What you actually asked for

> "ui me advance panel khole jo floating wala hota na wo phir waha har model ke hisab se show ho. agar koi model 1024 support deta hai to 512 aur 768 aur 1024 aise option honge. aur kuch model specific functions v honge jaise flashvdm aur realesrgan etc. jo v function hai ye sab rahege."

Translated to requirements:

| # | Requirement | My plan covered it? |
|---|---|---|
| R1 | Use the **existing floating Advanced panel** (`.workspace-advanced-flyout`), not a new inline section in GeneratePanel | ✗ I put it inline after Texture — **wrong location** |
| R2 | Every model shows **its own** parameters in that panel | ✗ I only handled `sdf_resolution` — too narrow |
| R3 | Resolution options are **real choices** from capabilities (512/768/1024 etc.) | ✓ partially — only for Direct3D-S2 |
| R4 | Feature toggles like `enable_flashvdm`, `enable_realesrgan` must appear **per model**, not hardcoded | ✗ I ignored them |
| R5 | Keep existing texture resolution / capability controls untouched | ✓ I said keep as-is |
| R6 | No model-ID hardcoded switches in UI | ✓ I said no hardcoded IDs, but my rule "if params.sdf_resolution exists" only covers one key |

## Root cause of the gap in my plan

I planned a single-purpose widget for one model. Your requirement is a **generic per-model parameter renderer** driven by `default_parameters` + `capabilities` metadata from the API. The API must expose both; the UI must render by **key shape**, not by model name.

## Audit findings

**A1 — Wrong location.** My step 4 put controls inline in GeneratePanel. Correct target: the floating advanced flyout (`.workspace-advanced-flyout`, `app/globals.css:L2470`). TexturePanel already has an inline "Advanced & PBR Settings" accordion (`TexturePanel.tsx:L577-603`); the floating flyout is a separate surface used by workspace overlays. Need to confirm which surface GeneratePanel uses before wiring.

**A2 — Only one param.** My renderer checked one key. Need a key→widget mapping table covering every scalar param across all 17 models (see PART 3).

**A3 — Feature toggles missing.** `enable_flashvdm` / `enable_realesrgan` are booleans in `default_parameters` for Hunyuan3D-2.1 and 2 Mini. They must render as toggles, not be dropped.

**A4 — Nested dict params.** Direct3D-S2's `dense_sampler_params`, `sparse_512_sampler_params`, `sparse_1024_sampler_params`, `resolution_768_sampler_params` are nested dicts. They must **not** be rendered as raw widgets; they are injected by scheduler and overridden only by the resolution choice.

**A5 — Capability ranges exist but unused.** `capabilities.inference_steps` / `guidance_scale` have `{min,max,default,step}` for HY 2.1. These should drive sliders, not hardcoded bounds.

**A6 — Router filter list.** Confirmed `sdf_resolution`, `enable_flashvdm`, `enable_realesrgan`, `num_inference_steps`, `guidance_scale`, `num_chunks`, `octree_resolution` are **not** in the strip list (`mesh_generation.py:L972-1019`). Safe to send via `model_parameters`.

**A7 — One more wiring point missed.** `buildGenerationParameters` returns `modelParameters` into `body.model_parameters`, but `WorkspaceContext` also has a direct `body.model_parameters = customSettings.modelParameters` path (`:L2855, :L2925`) for specialist panels (rigging/segmentation). Generating path uses `buildGenerationParameters` only. Fine.

---

# PART 3 — Final Plan Using the Floating Advanced Panel

## 3.1 Full parameter table (what goes in the advanced panel)

Legend: **Widget** = control type. **Source** = where the value/options come from. **Keep** = existing control stays where it is.

### Image-to-raw-mesh models

| Model | Param | Widget | Options / Range | Source | Notes |
|---|---|---|---|---|---|
| `hunyuan3d_shape_v21_image_to_raw_mesh` | `num_inference_steps` | slider | 20–60, step 5 | `capabilities.inference_steps` | |
| | `guidance_scale` | slider | 3.0–12.0, step 0.5 | `capabilities.guidance_scale` | |
| | `octree_resolution` | pills | 256 / 384 / 512 | `capabilities.octree_resolutions` | |
| | `enable_flashvdm` | toggle | on/off | `default_parameters` | **you asked for this** |
| | `enable_realesrgan` | toggle | on/off | `default_parameters` | **you asked for this** |
| | `num_chunks` | number input | int > 0 | `default_parameters` | advanced |
| `hunyuan3d_dit_v2_mini_turbo_image_to_raw_mesh` | `num_inference_steps` | slider | 20–60, step 5 | `default_parameters` + shared HY range | no cap ranges in yaml |
| | `guidance_scale` | slider | 3.0–12.0, step 0.5 | shared HY range | |
| | `octree_resolution` | pills | 256 / 384 / 512 | shared HY list | |
| | `enable_flashvdm` | toggle | on/off | `default_parameters` | |
| | `enable_realesrgan` | toggle | on/off | `default_parameters` | |
| | `num_chunks` | number input | int | `default_parameters` | |
| `triposr_image_to_raw_mesh` | `mc_resolution` | number input | int (512) | `default_parameters` | |
| | `chunk_size` | number input | int (8192) | `default_parameters` | |
| | `foreground_ratio` | slider | 0–1 | `default_parameters` | |
| `triposg_image_to_raw_mesh` | `num_inference_steps` | slider | 50 default | `default_parameters` | no cap range |
| | `guidance_scale` | slider | 7.0 default | `default_parameters` | |
| | `faces` | number input | -1 = auto | `default_parameters` | |
| `trellis_image_to_3d` | `ss_sampling_steps` | number | 12 | `default_parameters` | |
| | `ss_guidance_strength` | slider | 7.5 | `default_parameters` | |
| | `slat_sampling_steps` | number | 12 | `default_parameters` | |
| | `slat_guidance_strength` | slider | 3.0 | `default_parameters` | |
| | `simplify` | slider | 0–1 | `default_parameters` | |
| `direct3d_s2_image_to_raw_mesh` | `sdf_resolution` | **pills** | **512 / 768 / 1024** | `capabilities.supported_geometry_resolutions` | **your example** |

### Textured / paint models

| Model | Param | Widget | Options / Range | Source | Notes |
|---|---|---|---|---|---|
| `stable_fast_3d_image_to_textured_mesh` | `foreground_ratio` | slider | 0–1 | `default_parameters` | |
| | `estimate_illumination` | toggle | on/off | `default_parameters` | |
| HY 2.1 / 2.0 Paint | material style | pills | realistic/game/stylized/anime | `capabilities.supported_material_styles` | texture settings stay existing |
| TripoSR Paint | `mc_resolution`, `chunk_size`, `foreground_ratio` | same as TripoSR | | | |
| TRELLIS Paint / Text Paint | `ss_*`, `slat_*` | same as TRELLIS | | | |

### Specialist tools (already have their own advanced UI — wire to same flyout where practical)

| Model | Params | Widget |
|---|---|---|
| `partfield_segmentation` | `num_parts`, `method`, `min_face_island_threshold`, `colorize_preview`, `save_individual_parts`, `hierarchical`, `output_format`, `sample_on_faces`, `sample_batch_size` | number / select / toggle |
| `skintokens_auto_rigging` | `top_k`, `top_p`, `temperature`, `repetition_penalty`, `num_beams`, `use_skeleton`, `use_transfer`, `use_postprocess` | number / slider / toggle |
| `unirig_auto_rigging` | `faces_target_count` | number |
| `triflow_retopology` | `quad_ratio`, `qem_threshold`, `preserve_features`, `watertight`, `adaptive`, `num_inference_steps`, `output_format` | slider / toggle / select |
| `partuv_uv_unwrapping` | `distortion_threshold`, `output_format`, `sample_on_faces`, `sample_batch_size` | number / select |
| `ardy_motion_generation` | `duration`, `num_denoising_steps`, `cfg_weight`, `checkpoint` | number / slider / select |

### Params that stay OUT of the generic renderer

| Param | Why |
|---|---|
| `dense_sampler_params`, `sparse_512_sampler_params`, `sparse_1024_sampler_params`, `resolution_768_sampler_params` | nested dicts — internal profiles, injected by scheduler |
| `texture_resolution` / supported texture resolutions | existing Texture Quality pills (keep) |
| `seed` | existing Seed control (keep) |
| `target_polycount`, `poly_type`, `remesh_option` | UI-owned post-processing controls (keep) |

---

## 3.2 Implementation steps (corrected)

**Step 1 — API exposes metadata** (`backend/api/routers/system.py:L426`)
```python
"default_parameters": getattr(cfg, "default_parameters", {}) if cfg else {},
```
Also ensure `capabilities` already there (it is). No other API change.

**Step 2 — Type** (`types/api.ts:L239`)
```ts
default_parameters?: Record<string, unknown>;
```

**Step 3 — Request pass-through** (`buildGenerationParameters.ts:L255`)
```ts
const modelParameters: Record<string, unknown> = { ...(settings.modelParameters ?? {}) };
```
Specialist panels already write `body.model_parameters` directly — no change there.

**Step 4 — Locate the floating advanced flyout**
Inspect `features/workspace/Viewport/ViewportToolOverlay.tsx` + `app/globals.css:L2470-2485` to find which component renders `.workspace-advanced-flyout` and how it opens. Reuse that component; do **not** create a second flyout.

**Step 5 — Generic param renderer (key-shape driven)**
Create one small component (e.g. `features/workspace/components/ModelAdvancedParams.tsx`) that:
- takes `modelId` + `modelDetails[modelId]` + `generationSettings.modelParameters` + `onChange`
- reads `default_parameters` (values) and `capabilities` (ranges/options)
- renders by **key shape**, not model ID:
  - key ends with `_resolution` and a `supported_*_resolutions` cap exists → pills from that list
  - `enable_*` / `use_*` / boolean value → toggle
  - cap has `{min,max,step}` → slider
  - `*_steps` / `num_*` / `chunk_*` → number input
  - `method` / `output_format` / `checkpoint` / `pipeline_type` → select with known options
  - skip nested dict values and skip keys in the do-not-render table
- writes values to `generationSettings.modelParameters[key]`

**Step 6 — Mount renderer in the floating flyout** for Generate + specialist panels. One instance; selected model determines content.

**Step 7 — Verification**
- Add one small test: HY 2.1 → flyout shows flashvdm + realesrgan toggles + octree pills; Direct3D-S2 → shows 512/768/1024; TripoSR → no flashvdm.
- `bun run test`, `python -m compileall`, manual click-through of model switching.

---

## 3.3 Phase gates

| Gate | Check |
|---|---|
| API exposes metadata | `curl /api/v1/system/models | jq '.model_details.direct3d_s2_image_to_raw_mesh.default_parameters'` |
| Request carries params | UI test asserts `body.model_parameters.sdf_resolution` |
| Scheduler keeps UI value | `default_parameters` injection does not overwrite non-None key (`multiprocess_scheduler.py:L1067`) |
| Adapter receives params | Direct3D-S2 adapter reads `inputs["sdf_resolution"]` |
| Flyout reusable | One component, mounted once, no duplicate flyout DOM |

---

## 3.4 Risks

1. **Floating flyout owner unknown** — must confirm in Step 4 before writing UI. If it belongs to `ViewportToolOverlay`, mounting there means it works across all tools (good); if it belongs to a panel, mount there instead.
2. **Nested sampler dicts** — must be skipped or 768 profile breaks; explicit skip list required.
3. **Router strip list** — verified safe today; if someone adds a param name to it later, UI value silently drops. Test guards this.
4. **Capabilities gaps** — HY Mini has no `inference_steps` cap; renderer falls back to `default_parameters` value with a sensible fixed range shared with HY 2.1. Document this as a `shortcut:` if implemented.

---

## References

- Advanced flyout CSS: `app/globals.css:L2470-2485`
- Existing inline advanced accordion: `features/workspace/Panels/TexturePanel.tsx:L577-603`
- API model details: `backend/api/routers/system.py:L395-427`
- Scheduler param injection: `backend/core/scheduler/multiprocess_scheduler.py:L1064-1068`
- Request builder: `features/workspace/utils/buildGenerationParameters.ts:L215-389`
- Router model_parameters filter: `backend/api/routers/mesh_generation.py:L962-1019`

---

# PART 4 — Parameter Precedence Audit (UI vs yaml vs adapter)

## The question

If the user picks a value in the UI, will the adapter use it, or will it use the hardcoded fallback in adapter code / the yaml default? What happens when no model is selected or no UI value is sent?

## The real chain (traced end to end)

```
UI (modelParameters)
  → buildGenerationParameters.ts:255  body.model_parameters
  → mesh_generation.py:963             params = {k:v for k,v in model_parameters if v is not None}
  → mesh_generation.py:972-1019        params.pop(...)  ← strips a fixed blocklist
  → mesh_generation.py:1280            **params  →  job_request.inputs
  → multiprocess_scheduler.py:940      _build_model_inference_inputs(request_inputs, model_id)
  → multiprocess_scheduler.py:150-162  _POSTPROCESS_ONLY_INPUTS removed (all models)
  → multiprocess_scheduler.py:221-225  _ADAPTER_OWNED_INFERENCE_INPUTS removed (only 22 profile models)
  → multiprocess_scheduler.py:1064-68  yaml default_parameters injected ONLY if key missing/None
  → adapter inputs.get(key, HARDCODED_FALLBACK)
```

## The three precedence layers

| Layer | When it wins | Example |
|---|---|---|
| **UI value** | key survives the two strip sets at scheduler | `sdf_resolution` (not in any strip set) ✓ |
| **yaml default** | key missing or `None` after stripping | `enable_flashvdm` stripped for HY models → yaml value wins |
| **adapter hardcoded fallback** | key missing from UI AND yaml | `int(inputs.get("num_inference_steps", 50))` — dead in practice today because yaml has all of them |

## Problem found — silent strip (must fix before UI wiring)

The audit script compared every `default_parameters` key against the two strip sets:

**Keys stripped for ALL models** (`_POSTPROCESS_ONLY_INPUTS`):
- `enable_realesrgan`, `faces`, `simplify`

**Keys stripped for 22 "profile" models** (`_ADAPTER_OWNED_INFERENCE_INPUTS`):
- `enable_flashvdm`, `guidance_scale`, `num_chunks`, `num_inference_steps`, `octree_resolution`, `pipeline_type`, `resolution`, `ss_sampling_steps`, `slat_sampling_steps`

**Concrete failure:** user sets `enable_flashvdm = false` in the new flyout for HY 2.1 → key is stripped → scheduler injects yaml `true` → adapter gets `true`. The UI value is silently lost.

**Concrete failure:** user sets `faces = 50000` for TripoSG → stripped → yaml `-1` injected → adapter uses `-1`. UI value lost.

**Working case:** `sdf_resolution` is in neither strip set → UI value reaches Direct3D-S2 adapter. Correct.

## Root cause

The two strip sets were written when adapters owned all numeric profiles. The comment at `multiprocess_scheduler.py:253-254` even says "only caller-controlled seed reaches adapters" — that assumption is now wrong once we expose model params in the UI. The strip sets must not remove keys that are explicitly declared in the selected model's `default_parameters`.

## Correct state machine (what to implement)

Let `P` = the selected model's `default_parameters` keys (from yaml).

| Situation | Required result |
|---|---|
| UI sends key in `P` | use UI value |
| UI sends no key (or `None`) in `P` | use yaml default value |
| Key not in `P` and not in UI | adapter fallback (legacy safety net) |
| Key in strip set AND in `P` | **UI value must survive** |
| Key in strip set AND not in `P` | strip as today (production budget) |

So the rule is: **strip sets win only for keys that are NOT model-owned parameters.**

## Fix design (smallest correct change)

In `backend/core/scheduler/multiprocess_scheduler.py`:

1. `_build_model_inference_inputs(inputs, model_id=None)` → add `model_default_params: Optional[Dict[str, Any]] = None`.
2. Pass `model_config.get("default_parameters")` from `_process_job_in_worker` (line 940) — `model_config` is already in scope.
3. When building the two filtered dicts, keep any key whose name is in `model_default_params`:
   ```python
   owned = set((model_default_params or {}).keys())
   model_inputs = {k: v for k, v in source.items() if k not in _POSTPROCESS_ONLY_INPUTS or k in owned}
   ...
   model_inputs = {k: v for k, v in model_inputs.items() if k not in _ADAPTER_OWNED_INFERENCE_INPUTS or k in owned}
   ```
4. Keep the yaml injection at line 1064 unchanged — it still fills gaps, but no longer overrides UI values because surviving UI values are non-`None`.

No adapter change needed: adapters already use `inputs.get(key, fallback)` and will now receive the UI value.

## Extra: remove the silent hardcoded fallbacks (optional, later)

Adapters have fallback numbers (`50`, `7.5`, `512`) that mask missing yaml keys. With yaml authoritative they are dead code. Not required for this feature; leave them to avoid a wide diff. A future cleanup can replace `inputs.get(key, fallback)` with `inputs[key]` once a startup test proves every declared key exists in yaml.

## Verification (add with the implementation)

| Test | Expected |
|---|---|
| HY 2.1, UI `enable_flashvdm=false` | adapter receives `false` |
| HY 2.1, no UI value | adapter receives yaml `true` |
| TripoSG, UI `faces=50000` | adapter receives `50000` |
| Direct3D-S2, UI `sdf_resolution=512` | adapter receives `512` |
| Any model, UI `target_polycount` (not in `default_parameters`) | still stripped (production budget) |

One small unit test on `_build_model_inference_inputs` with `model_default_params={"enable_flashvdm": True}` is enough to guard the rule.

## Decision log for this fix

- Do **not** remove the strip sets — they still protect production budgets.
- Do **not** hardcode an allowlist of param names in the scheduler — derive it from yaml per model (no duplication).
- Do **not** change adapters — they already prefer `inputs` over fallback.

## Status

- [x] Step 4 fix — `_build_model_inference_inputs` preserves model-owned keys; passes `model_config.default_parameters`
- [x] Unit test — `backend/tests/test_model_param_precedence.py` (4 tests) + `features/workspace/components/ModelAdvancedParams.test.ts` (4 tests)
- [x] UI flyout — `system.py` exposes `default_parameters`; `types/api.ts` + `GenerationSettings` updated; `buildGenerationParameters` spreads `modelParameters`; `ModelAdvancedParams.tsx` renders native controls in `.workspace-advanced-flyout` mounted from GeneratePanel
- [x] Docs — ARCHITECTURE, DESIGN, PRD, MEMORY, CHANGELOG, DECISIONS (ADR-117), README updated
- [x] Ponytail review fixes — flashvdm/realesrgan now applied in HY21 adapter, model switch clears params, octree pills, string text inputs; 157 bun + 4 pytest pass
- [x] UI/UX review fixes — flyout toggle close + focus return, close button, labelled pill group, stable live-region warning, token-only contrast, value-derived warning, lowest yaml profile default, `--progress` submodule clone
- [x] API docs — `default_parameters` exposure documented
- [x] Final ponytail + UI/UX review fixes — API type validation, real injection test, HY Mini unsupported flags removed, stale comment, mobile close anchor, stable warning fallback, flyout dismiss helper test, `--progress` clone

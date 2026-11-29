# Architecture Decisions — ForMesh 3D

> **Last Updated:** 2026-11-29 | **Retention Policy:** Keep only the last 3 active ADRs.

---

## ADR-117: Model-Owned Advanced Parameters & Precedence (2026-11-29)

**Context:** UI had no way to render per-model params; scheduler strip sets silently deleted UI values for 12 model-owned keys before adapters saw them.

**Decision:**
1. `/api/v1/system/models` now returns each model's `default_parameters` alongside `capabilities`; `ModelRuntimeDetails` carries both.
2. One reusable `ModelAdvancedParams` renderer maps key shape → native control (pills/toggle/slider/select/number). Mounted in the existing `.workspace-advanced-flyout`; no per-model UI switches and no custom colors (CSS tokens only).
3. `_build_model_inference_inputs` preserves UI keys declared in the selected model's `default_parameters`; strip sets still apply to all other keys. Precedence: UI value → yaml default → adapter fallback.

---

## ADR-116: Direct3D-S2 Sparse-SDF Image-to-3D Integration (2026-11-29)

**Context:** Add gigascale sparse-SDF image-to-3D (NeurIPS 2025, MIT) with a single UI/registry parameter (`sdf_resolution`) and no texture output.

**Decision:**
1. Vendor `backend/thirdparty/Direct3D-S2` as plain source (no nested `.git`); use upstream `Direct3DS2Pipeline` directly via `use_thirdparty(..., chdir=True)` in `backend/adapters/direct3d_s2_adapter.py`.
2. Register in `models.yaml` + `ModelFactory.ADAPTER_REGISTRY`; all sampler/guidance profiles live in `default_parameters` (scheduler injects into adapter; no hardcoded values in adapter code). 768 maps to the 1024 pipeline with a lighter sampler profile.
3. Pre-Ampere (`sm < 80`) guard in `patcher/direct3d_s2/` installs an SDPA-backed `flash_attn` shim so the sparse-attention hard-import does not crash; the pipeline routes through sdpa/xformers per `ATTN_BACKEND`/`SPARSE_ATTN_BACKEND`. `sm >= 80` stays 100% native. `udf_ext` CUDA extension built in `install.sh`.

---

## ADR-115: UniRig Auto-Rigging Integration & Pre-Ampere Patcher (2026-11-28)

**Context:** SkinTokens requires >=14GB VRAM and long beam-search decoding on T4 (`sm_75`). Users also need VAST-AI's two-stage UniRig (SIGGRAPH '25) alongside SkinTokens without replacing SkinTokens.

**Decision:**
1. Add `backend/adapters/unirig_adapter.py` (`unirig_auto_rigging`, `enabled: true`) invoking upstream `src.data.extract` -> `run.py` -> `src.inference.merge` with per-request isolated `workdir`/`npz_dir`.
2. Isolate T4 (`sm < 80`) workarounds (`flash_attn` SDPA shim, `AutoModelForCausalLM.from_config` SDPA fallback, `bf16-mixed` -> `16-mixed`, local checkpoint short-circuit) inside `patcher/unirig/__init__.py`; keep `sm >= 80` 100% native.
3. Wire `RiggingPanel.tsx` with `useFeatureAvailability()` model dropdown (`UniRig` & `SkinTokens`) and model-specific settings, plus `download_models.sh` (`-m unirig`) and `manager.sh` (`[18] UniRig`).

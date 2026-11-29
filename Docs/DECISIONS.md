# Architecture Decisions — ForMesh 3D

> **Last Updated:** 2026-11-29 | **Retention Policy:** Keep only the last 3 active ADRs.

---

## ADR-116: Direct3D-S2 Sparse-SDF Image-to-3D Integration (2026-11-29)

**Context:** Add gigascale sparse-SDF image-to-3D (NeurIPS 2025, MIT) with a single UI/registry parameter (`sdf_resolution`) and no texture output.

**Decision:**
1. Vendor `backend/thirdparty/Direct3D-S2` as plain source (no nested `.git`); use upstream `Direct3DS2Pipeline` directly via `use_thirdparty(..., chdir=True)` in `backend/adapters/direct3d_s2_adapter.py`.
2. Register in `models.yaml` + `ModelFactory.ADAPTER_REGISTRY`; all sampler/guidance profiles live in `default_parameters` (scheduler injects into adapter; no hardcoded values in adapter code). 768 maps to the 1024 pipeline with a lighter sampler profile.
3. Pre-Ampere (`sm < 80`) guard in `patcher/direct3d_s2/` fails fast — sparse attention hard-imports flash_attn with no upstream sdpa fallback; `sm >= 80` stays 100% native. `udf_ext` CUDA extension built in `install.sh`.

---

## ADR-115: UniRig Auto-Rigging Integration & Pre-Ampere Patcher (2026-11-28)

**Context:** SkinTokens requires >=14GB VRAM and long beam-search decoding on T4 (`sm_75`). Users also need VAST-AI's two-stage UniRig (SIGGRAPH '25) alongside SkinTokens without replacing SkinTokens.

**Decision:**
1. Add `backend/adapters/unirig_adapter.py` (`unirig_auto_rigging`, `enabled: true`) invoking upstream `src.data.extract` -> `run.py` -> `src.inference.merge` with per-request isolated `workdir`/`npz_dir`.
2. Isolate T4 (`sm < 80`) workarounds (`flash_attn` SDPA shim, `AutoModelForCausalLM.from_config` SDPA fallback, `bf16-mixed` -> `16-mixed`, local checkpoint short-circuit) inside `patcher/unirig/__init__.py`; keep `sm >= 80` 100% native.
3. Wire `RiggingPanel.tsx` with `useFeatureAvailability()` model dropdown (`UniRig` & `SkinTokens`) and model-specific settings, plus `download_models.sh` (`-m unirig`) and `manager.sh` (`[18] UniRig`).

---

## ADR-114: Pluggable `upstream.py` Loader & Thin Adapter Rewrite (2026-11-27)

**Context:** Adapters duplicated `sys.path` wiring, `os.chdir` handling, checkpoint resolution, and HuggingFace `snapshot_download` fallbacks across 15 files.

**Decision:**
1. Centralize upstream repo/weight loading in `backend/core/utils/upstream.py` (`resolve_thirdparty`, `resolve_pretrained`, `use_thirdparty`, `load_thirdparty_script`).
2. Rewrite all 15 adapters (12 enabled + 3 disabled) from 0 as thin wrappers that apply `patcher/<model>` first, run upstream code via `use_thirdparty` / `load_thirdparty_script`, and fail fast when `backend/pretrained/<Model>` is missing.
3. Preserve `sm >= 80` native parity and keep `pixal3d`, `trellis2`, `taoflowforge` disabled (`enabled: false`) in `models.yaml`.

---

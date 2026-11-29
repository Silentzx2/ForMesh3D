# ForMesh3D — Task Tracker

> **Branch:** `dev` | **Updated:** 2026-11-29

---

## 📦 Direct3D-S2 Integration Plan

> **Source:** [DreamTechAI/Direct3D-S2](https://github.com/DreamTechAI/Direct3D-S2) | [Hugging Face](https://huggingface.co/wushuang98/Direct3D-S2) | [NeurIPS 2025](https://arxiv.org/abs/2505.17412) | [Demo](https://huggingface.co/spaces/wushuang98/Direct3D-S2-v1.0-demo)

### Model Overview

| Property | Value |
|----------|-------|
| **Name** | Direct3D-S2 |
| **Version** | v1.1 (latest) |
| **Type** | Image-to-3D (sparse SDF volume) |
| **License** | MIT |
| **Paper** | [arXiv:2505.17412](https://arxiv.org/abs/2505.17412) |
| **Authors** | Shuang Wu, Youtian Lin, Feihu Zhang, et al. (Neural4D / DreamTechAI) |
| **Repo** | `https://github.com/DreamTechAI/Direct3D-S2` |
| **HF Model** | `wushuang98/Direct3D-S2` (subfolder: `direct3d-s2-v-1-1`) |
| **HF Demo** | `wushuang98/Direct3D-S2-v1.0-demo` |

### Key Innovations

1. **Spatial Sparse Attention (SSA)** — 3.9× forward / 9.6× backward speedup on sparse volumes
2. **Unified Sparse VAE** — consistent sparse format across input/latent/output
3. **Gigascale Training** — 1024³ resolution on 8 GPUs (vs 32 GPUs for 256³ baseline)

### Technical Specs

| Spec | Detail |
|------|--------|
| **Resolution** | 512³ (intermediate) / 1024³ (full quality) |
| **VRAM** | ≥10 GB (512³) / ~24 GB (1024³) |
| **Output** | Raw mesh (OBJ/GLB) via marching cubes on SDF |
| **Input** | Single image |
| **Architecture** | Diffusion Transformer (DiT) on sparse volumes |
| **Attention** | Spatial Sparse Attention (SSA) — Triton kernels |
| **Key Files** | `direct3d_s2/pipeline.py` — `Direct3DS2Pipeline` class |

---

## 🔍 Dependency Analysis

| Package | Version | Status in ForMesh3D |
|---------|---------|---------------------|
| `torch` | ≥2.5.1 | ✅ `torch==2.6.0+cu124` |
| `torchvision` | ≥0.20.1 | ✅ compatible |
| `triton` | 3.1.0 | ⚠️ Check compatibility with torch 2.6 |
| `flash-attn` | latest | ⚠️ May need sm>=80; pre-Ampere fallback |
| `diffusers` | latest | ✅ Already in env |
| `transformers` | 4.40.2 | ⚠️ Pin check (ForMesh3D uses newer) |
| `omegaconf` | latest | ✅ `omegaconf>=2.1.1` |
| `trimesh` | latest | ✅ `trimesh==4.12.0` |
| `pymeshlab` / `manifold3d` | — | ✅ Already in ForMesh3D |
| `torchsparse` | from source | ❌ **Missing** — `git+https://github.com/mit-han-lab/torchsparse` |
| `utils3d` | from source | ❌ **Missing** — `git+https://github.com/EasternJournalist/utils3d.git` |
| `scikit-image` | ≥0.22 | ✅ `scikit-image>=0.22` |
| `einops` | latest | ❌ **Missing** |
| `pymeshfix` | latest | ❌ **Missing** |
| `pyvista` | latest | ✅ Already in ForMesh3D |
| `igraph` | latest | ❌ **Missing** |
| `third_party/voxelize/` | local | ⚠️ Part of repo submodule |

**Missing → Add to `backend/requirements.txt`:**
```
einops
pymeshfix
igraph
git+https://github.com/mit-han-lab/torchsparse
git+https://github.com/EasternJournalist/utils3d.git
```

---

## 🚫 Explicitly NOT Needed

| Feature | Reason |
|---------|--------|
| Texture generation | Direct3D-S2 outputs raw SDF mesh only |
| Texture resolution param | No UVs/materials |
| Remesh toggle | Pipeline handles internally (`remesh=False` default) |
| Remove interior toggle | Pipeline default `True` is correct |
| FlashVDM | Not used by this architecture |
| PBR maps | No PBR |
| Multi-image / Text-to-3D | Single image input only |

---

## 📋 5-STEP INTEGRATION PLAN

### STEP 1: Environment & Dependencies
**Goal:** All deps installed, `torchsparse`/`utils3d` build from source

- [ ] Add missing deps to `backend/requirements.txt`:
  ```
  einops
  pymeshfix
  igraph
  git+https://github.com/mit-han-lab/torchsparse
  git+https://github.com/EasternJournalist/utils3d.git
  ```
- [ ] Install in environment: `pip install -r backend/requirements.txt`
- [ ] **Verify:** `python -c "from direct3d_s2.pipeline import Direct3DS2Pipeline; print('import ok')"`

---

### STEP 2: Submodule & Weights
**Goal:** Repo pinned, weights local

- [ ] Add submodule: `git submodule add https://github.com/DreamTechAI/Direct3D-S2 backend/thirdparty/Direct3D-S2`
- [ ] Download weights: `hf_download wushuang98/Direct3D-S2 --local-dir backend/pretrained/Direct3D-S2`
- [ ] Verify 7 checkpoint files present:
  - `config.yaml`
  - `model_dense.ckpt`
  - `model_sparse_512.ckpt`
  - `model_sparse_1024.ckpt`
  - `model_refiner.ckpt`
  - `model_refiner_1024.ckpt`
- [ ] **Verify:** `ls backend/pretrained/Direct3D-S2/`

---

### STEP 3: Thin Adapter
**Goal:** Minimal adapter using upstream pipeline directly

**Create:** `backend/adapters/direct3d_s2_adapter.py`
```python
class Direct3DS2Adapter(BaseModel):
    def _load_model(self):
        with use_thirdparty("Direct3D-S2", chdir=True):
            from direct3d_s2.pipeline import Direct3DS2Pipeline
            self.pipeline = Direct3DS2Pipeline.from_pretrained(
                self.model_path, subfolder="direct3d-s2-v-1-1"
            )
    
    def _process_request(self, inputs):
        image = inputs["image"]
        sdf_res = inputs.get("sdf_resolution", 1024)
        with use_thirdparty("Direct3D-S2", chdir=True):
            mesh = self.pipeline(
                image, 
                sdf_resolution=sdf_res,
                remove_interior=True,
                remesh=False
            )["mesh"]
        # Export to workspace storage
        return export_mesh(mesh)
```

**Verify:** `python -c "from backend.adapters.direct3d_s2_adapter import Direct3DS2Adapter; a=Direct3DS2Adapter(24576); a.load(); print('OK')"`

---

### STEP 4: Pre-Ampere Patcher + Model Registry
**Goal:** sm<80 fallback + UI registration

**Patcher:** `patcher/direct3d_s2/__init__.py`
- Detect `sm < 80` via `torch.cuda.get_device_capability()`
- Triton SSA kernel fallback → dense attention
- `torchsparse` unavailable → force 512³, disable 1024³
- VRAM limits: 512³→10GB, 1024³→24GB

**Model Registry:** Add to `backend/config/models.yaml`
```yaml
direct3d_s2_image_to_raw_mesh:
  name: "Direct3D-S2"
  label: "Sparse SDF"
  description: "Gigascale sparse SDF generation (NeurIPS 2025)"
  enabled: true
  vram_requirement: 24576
  max_workers: 1
  supported_inputs: [image]
  supported_outputs: [obj, glb]
  model_path: backend/pretrained/Direct3D-S2
  capabilities:
    raw_mesh: true
    texture_generation: false
    image_to_3d: true
  default_parameters:
    sdf_resolution: 1024
```

**Verify:**
```bash
python -c "import torch; print('sm:', torch.cuda.get_device_capability())"
curl http://localhost:7842/api/v1/system/models | jq '.[] | select(.id=="direct3d_s2_image_to_raw_mesh")'
```

---

### STEP 5: UI Dynamic Params + E2E Test
**Goal:** Dynamic param rendering + full integration

**UI Verification:**
- Generate panel reads `default_parameters` from `/api/v1/system/models`
- Direct3D-S2: only "Geometry Resolution" dropdown (512/1024)
- Other models show their own params (texture res, octree, steps, etc.)
- No hardcoded params — all from `models.yaml`

**E2E Tests:**
| GPU | Resolution | VRAM | Time | Expected |
|-----|------------|------|------|----------|
| A100/3090/4090 | 1024³ | ~24GB | <5 min | ✅ |
| T4/V100 | 512³ | ~10GB | <3 min | ✅ |

**Checks:**
- Output mesh loads in MeshViewer (OBJ/GLB)
- No texture output (raw mesh only)
- Concurrent jobs, cancellation, error handling work

**Verify:**
```bash
bun run test  # TypeScript compile
python -m compileall -q backend/adapters backend/api backend/core backend/pipelines backend/scripts backend/tests backend/utils backend/loader.py patcher scripts
```

---

## 📋 Model-Specific UI Parameters (from `models.yaml`)

| Model ID | Parameters (keys in `default_parameters`) |
|----------|-------------------------------------------|
| `direct3d_s2_image_to_raw_mesh` | `sdf_resolution` (512/1024) |
| `hunyuan3d_shape_v21_image_to_raw_mesh` | `num_inference_steps`, `guidance_scale`, `octree_resolution`, `enable_flashvdm` |
| `hunyuan3d_dit_v2_mini_turbo_image_to_raw_mesh` | `num_inference_steps`, `guidance_scale`, `octree_resolution`, `enable_flashvdm` |
| `triposr_image_to_raw_mesh` | `mc_resolution`, `chunk_size`, `foreground_ratio` |
| `triposg_image_to_raw_mesh` | `num_inference_steps`, `guidance_scale`, `faces` |
| `trellis_image_to_3d` | `ss_sampling_steps`, `ss_guidance_strength`, `slat_sampling_steps`, `slat_guidance_strength`, `simplify` |
| `stable_fast_3d_image_to_textured_mesh` | `foreground_ratio`, `estimate_illumination`, `remesh_option` |
| `skintokens_auto_rigging` | `top_k`, `top_p`, `temperature`, `num_beams`, `use_skeleton`, `use_transfer` |
| `unirig_auto_rigging` | `faces_target_count` |
| `ardy_motion_generation` | `duration`, `num_denoising_steps`, `cfg_weight`, `checkpoint` |

**UI renders ONLY params present in model's `default_parameters` — no hardcoding.**

---

## ✅ Phase Gates

| Phase | Gate | Command |
|-------|------|---------|
| 1 | Deps + weights ready | `python -c "from direct3d_s2.pipeline import Direct3DS2Pipeline"` |
| 2 | Adapter loads | `python -c "from backend.adapters.direct3d_s2_adapter import Direct3DS2Adapter; a=Direct3DS2Adapter(24576); a.load()"` |
| 3 | Pre-Ampere works | Run on T4 with 512³ |
| 4 | UI dynamic params | Switch models in Generate panel → params update |
| 5 | E2E works | Generate → mesh loads in MeshViewer |

---

## 📌 Key Implementation Rules

1. **No bloated wrapper** — adapter calls `Direct3DS2Pipeline.__call__()` directly
2. **Use `upstream.py`** — `with use_thirdparty("Direct3D-S2", chdir=True):`
3. **Parameters from UI → models.yaml → adapter** — no hardcoding
4. **Fail fast** — missing weights = `FileNotFoundError` immediately
5. **Pre-Ampere isolation** — all sm<80 logic in `patcher/direct3d_s2/`

---

## References

- Project: https://neural4d.com/research/direct3d-s2
- ArXiv: https://arxiv.org/abs/2505.17412
- GitHub: https://github.com/DreamTechAI/Direct3D-S2
- Hugging Face: https://huggingface.co/wushuang98/Direct3D-S2
- Demo: https://huggingface.co/spaces/wushuang98/Direct3D-S2-v1.0-demo
---

# 📊 Subagent Analysis Reports (Direct3D-S2 Repo)

> Added 2026-11-29. These reports are appended from two parallel explore subagents that read the cloned repo at `backend/thirdparty/Direct3D-S2` (commit `a1cf235b2881cff04a91900060a9546b40e7ee5d`). Nothing above was modified.

---

## Report A — Dependency & Setup Audit

**Repo**: `/home/david/Documents/dev/ForMesh3D/backend/thirdparty/Direct3D-S2` — DreamTechAI/Direct3D-S2, commit `a1cf235b2881cff04a91900060a9546b40e7ee5d` (2025-09-26, "Update project title for NeurIPS 2025"), remote `https://github.com/DreamTechAI/Direct3D-S2.git`, clean worktree.
**Duplicate**: byte-identical `requirements.txt` + `setup.py` also at `/home/david/Documents/dev/ForMesh3D/backend/thirdparty/triflow/third_party/Direct3D-S2` — thirdparty sync rule applies to both if any pin changes.

### 1. Dependency declaration files

#### `/…/Direct3D-S2/requirements.txt` (16 lines, no `pyproject.toml`/`setup.cfg` exists)

| Line | Spec | Pin status |
|---|---|---|
| 1 | `scikit-image` | unpinned |
| 2 | `trimesh` | unpinned |
| 3 | `omegaconf` | unpinned |
| 4 | `tqdm` | unpinned |
| 5 | `huggingface_hub` | unpinned |
| 6 | `einops` | unpinned |
| 7 | `numpy` | unpinned |
| 8 | `transformers==4.40.2` | **pinned** |
| 9 | `diffusers` | unpinned |
| 10 | `triton==3.1.0` | **pinned** |
| 11 | `flash-attn` | unpinned |
| 12 | `pymeshfix` | unpinned |
| 13 | `git+https://github.com/EasternJournalist/utils3d.git#egg=utils3d` | **git HEAD, unpinned commit** |
| 14 | `pyvista` | unpinned |
| 15 | `igraph` | unpinned |
| 16 | `third_party/voxelize/` | local CUDA extension install path |

#### `/…/Direct3D-S2/setup.py`
- L5–9: `name=direct3d_s2`, `version=1.0.0`, `python_requires=">=3.10"`.
- L10–17 `install_requires`: `torch`, `numpy`, `cython`, `trimesh`, `diffusers`, `triton` (all unpinned). Note `torch` and `cython` are here but **not** in `requirements.txt`; `transformers/triton` pins live only in `requirements.txt`, so `pip install -e .` alone does NOT honor them.

#### `/…/Direct3D-S2/docker/Dockerfile`
- L2: base `nvidia/cuda:12.1.0-devel-ubuntu22.04`. L68: conda env `python=3.10`. L75–77: conda `Ninja`, `cuda` 12.1.0, `libstdcxx-ng`.
- L11–38 apt deps: `build-essential, git, git-lfs, cmake, pkg-config, libcgal-dev, libsparsehash-dev, libeigen3-dev, python3-dev, python3-setuptools`, Mesa/EGL/GL libs — needed by `pyvista`/`pyrender` offscreen rendering.
- L44, L47–49: `PYOPENGL_PLATFORM=egl`, `CUDA_HOME=/usr/local/cuda`, `LD_LIBRARY_PATH` includes CUDA lib64.
- L50: `TORCH_CUDA_ARCH_LIST="6.0;6.1;7.0;7.5;8.0;8.6;8.9;9.0"`. L53: `MAX_JOBS=2`.
- L80: `pip install torch==2.5.1 torchvision==0.20.1 xformers --index-url .../cu121`.
- L87 `pip install -r requirements.txt`; L90 `pip install timm kornia gradio`.
- L93: `git clone https://github.com/mit-han-lab/torchsparse.git && python -m pip install .` — failure silently tolerated.
- L103–121: `test_installation.sh` and `compile_torchsparse.sh` manual fallbacks.

#### `/…/Direct3D-S2/third_party/voxelize/setup.py` (the `udf_ext` extension)
- Builds CUDA extension **`udf_ext`** from `src/udf_kernel.cu` and `src/udf_cuda.cpp`.
- Imported at `direct3d_s2/utils/mesh.py:3` (`import udf_ext`) — importing `direct3d_s2.pipeline` requires this `.so` to exist.

### 2. Complete dependency inventory

| Package / module | Version constraint / source | Declared in |
|---|---|---|
| `torch` | unpinned; tested 2.5.1+cu121 | setup.py:11; Docker:80; README:48 |
| `torchvision` | tested 0.20.1 | Docker:80; README:48 |
| `torchsparse` | git master (mit-han-lab/torchsparse) | README:54-56; Docker:93; **NOT in requirements.txt** |
| `spconv` (`spconv.pytorch`) | optional alt backend | nowhere |
| `flash-attn` | unpinned | requirements.txt:11 |
| `triton` | **==3.1.0** | requirements.txt:10; setup.py:16 |
| `xformers` | optional attention backend | Docker:80 only |
| `transformers` | **==4.40.2**, needs `trust_remote_code=True` | requirements.txt:8 |
| `diffusers` | unpinned | requirements.txt:9, setup.py:15 |
| `huggingface_hub` | unpinned | requirements.txt:5 |
| `numpy` | unpinned | requirements.txt:7, setup.py:12 |
| `einops` | unpinned | requirements.txt:6 |
| `omegaconf` | unpinned | requirements.txt:3 |
| `scikit-image` | unpinned | requirements.txt:1 |
| `trimesh` | unpinned | requirements.txt:2, setup.py:14 |
| `tqdm` | unpinned | requirements.txt:4 |
| `PIL`/Pillow | unpinned (**not declared**) | — |
| `utils3d` | git master, unpinned commit | requirements.txt:13 |
| `pymeshfix` | unpinned | requirements.txt:12 |
| `igraph` | unpinned | requirements.txt:15 |
| `pyvista` | unpinned | requirements.txt:14 |
| `cython` | unpinned | setup.py:13 |
| `vox2seq` | **undeclared, optional** | — |
| `gradio` | Dockerfile:90 only | — |
| `timm`, `kornia` | Dockerfile:90 only | — |

**Env-var backends**: `ATTN_BACKEND` ∈ {xformers, flash_attn, sdpa, naive} default flash_attn; `SPARSE_BACKEND` ∈ {spconv, torchsparse} default torchsparse; `SPARSE_ATTN_BACKEND` ∈ {xformers, flash_attn} default flash_attn.

### 3. Conflicts with ForMesh3D requirements

| Package | Direct3D-S2 wants | ForMesh3D has | Verdict |
|---|---|---|---|
| **transformers** | `==4.40.2` | `==4.44.2` (requirements-models.txt:23) | **HARD CONFLICT** — never put 4.40.2 in unified file; smoke-test BiRefNet on 4.44.2 |
| **triton** | `==3.1.0` | torch 2.6 bundles 3.2.0 | **CONFLICT** — do NOT add 3.1.0 pin |
| **flash-attn** | unpinned | prebuilt wheel via install.sh:579-581 | **Do NOT add** — would trigger source compile |
| **numpy** | unpinned | `==1.26.4` | Compatible |
| **trimesh** | unpinned | `==4.12.0` | Compatible |
| **scikit-image / omegaconf / pyvista / einops / diffusers / huggingface_hub** | unpinned | Already present | Covered |
| **torch / torchvision** | 2.5.1+cu121 | 2.6.0+cu124 | Version skew risk for `udf_ext`/torchsparse ABI — verify, do not repin |
| **utils3d** | unpinned git | install.sh pins commit `9a4eb15...` | Better; reuse, don't override |
| **torchsparse** | git master | install.sh wheel + pinned commit | Already handled |
| **spconv-cu124** | optional | install.sh wheel | Already handled |
| **gradio** | app.py | deliberately removed | Do NOT add |
| **timm / kornia / pymeshfix / igraph / safetensors** | Docker/Direct3D-S2 | req-models.txt | Already present |

### 4. License & attribution
- `LICENSE.txt:1-3`: **MIT License, Copyright (c) 2025 DreamTechAI**; L12-13 require notice in all copies.
- `README.md:110-112`: broken link `LICENSE` vs actual `LICENSE.txt`.
- `README.md:101-108`: acknowledgements — Trellis, SparseFlex/TripoSF, native-sparse-attention-triton, diffusers.

### 5. Installation order constraints
1. CUDA toolkit + `nvcc`, `CUDA_HOME`, `MAX_JOBS` cap. `udf_ext` compiled via `torch.utils.cpp_extension` → after torch install.
2. torch/torchvision before everything (ABI for flash-attn, torchsparse, spconv, udf_ext, triton).
3. torchsparse after torch.
4. flash-attn needed at import time (`attention/full_attn.py:8-9`).
5. triton must match torch major (do not force 3.1.0).
6. `pip install -r requirements.txt` includes `third_party/voxelize/` last line — run from repo root. ForMesh3D needs a `pip install -e`/`udf_ext` build step.

### 6. Known issues documented
- Windows: README:40 → issues #11/#12; no guaranteed support.
- Tested env: Ubuntu 22.04, CUDA 12.1, torch 2.5.1+cu121.
- VRAM: 512 ≥10 GB, 1024 ≈24 GB (README:73).
- Docker L93 torchsparse failure silently tolerated; L52-53 MAX_JOBS=2.
- README:36 empty Installation heading (incomplete upstream doc).
- No `_is_pre_ampere` handling in this repo — only sdpa/naive attention fallbacks.

### 7. .gitignore auditing
- Direct3D-S2 `.gitignore:1-11`: ignores `*.so`, weights, outputs, build → nothing to clean.
- ForMesh3D ignores `*.so`, build/, ckpt, outputs.

### 8. Exact list — what must be added to ForMesh3D's unified requirements
**`backend/requirements-models.txt`: nothing new for package names** — all present. Concretely:
- Do NOT add: `triton==3.1.0`, `transformers==4.40.2`, unpinned `flash-attn`, `gradio`.
- **Only genuinely missing artifact is a build step**: add step in `backend/scripts/install.sh` (after torch, GPU mode only) to compile local CUDA extension: `pip install --no-build-isolation ./thirdparty/Direct3D-S2/third_party/voxelize/` with `TORCH_CUDA_ARCH_LIST`/`MAX_JOBS`. Without it `direct3d_s2.utils.mesh:3` (`import udf_ext`) fails.
- Optional/YAGNI: `vox2seq`, `spconv` only if configured.
- Doc fix: correct README.md:112 link `LICENSE` → `LICENSE.txt` in both copies.
- **Skipped/risk**: did not execute imports or build `udf_ext` against torch 2.6+cu124 — transformers 4.40.2→4.44.2 and triton 3.1.0→3.2.0 shifts need a real smoke test.

---

## Report B — Code / Pipeline Technical Analysis

Repo root: `/home/david/Documents/dev/ForMesh3D/backend/thirdparty/Direct3D-S2` (git commit `a1cf235...`).

### 1. Pipeline implementation — `direct3d_s2/pipeline.py` (372 lines)

#### `class Direct3DS2Pipeline` (line 21)
- `__init__` (23–52) — 13 stored components + dtype: `dense_vae`, `dense_dit`, `sparse_vae_512`, `sparse_dit_512`, `sparse_vae_1024`, `sparse_dit_1024`, `refiner`, `refiner_1024`, `dense_image_encoder`, `sparse_image_encoder`, `dense_scheduler`, `sparse_scheduler_512`, `sparse_scheduler_1024`; `dtype=torch.float16` (37).
- `to(device)` (54–65) — moves only the 10 `nn.Module`s.
- `from_pretrained(cls, pipeline_path, subfolder="direct3d-s2-v-1-1")` (67–172):
  - Local dir branch (70–76): expects `config.yaml`, `model_dense.ckpt`, `model_sparse_512.ckpt`, `model_sparse_1024.ckpt`, `model_refiner.ckpt`, `model_refiner_1024.ckpt`.
  - HF branch (77–113): `hf_hub_download(repo_id=pipeline_path, subfolder=subfolder, filename=..., repo_type="model")`.
  - `torch.load(path, map_location="cpu", weights_only=True)` for each ckpt; state dict keys: dense → `["vae"]`, `["dit"]`; sparse → `["vae"]`, `["dit"]`; refiner → `["refiner"]`; all `strict=True`.
  - Image encoders + schedulers instantiated from config only (DINOv2 via `torch.hub`, schedulers from diffusers).
- `preprocess(self, image)` (174–183) — RGBA passthrough or BiRefNet background removal → `preprocess_image`.
- `prepare_image(...)` (185–192) → `[B, 4, 518, 518]`.
- `encode_image(...)` (194–217) → `(cond, uncond)`, wraps in `sp.SparseTensor` for sparse mode.
- `inference(...)` (219–312): `num_inference_steps=30, guidance_scale=7.0, generator=None, latent_index=None, mode='dense', remove_interior=False, mc_threshold=0.02`.
  - Latents fp16; scheduler denoise loop; CFG: `noise_pred = uncond + guidance_scale * (cond - uncond)`.
  - Decode: dense `return_index=True`; sparse+remove_interior `return_feat=True`; sparse1024 `voxel_resolution=1024`.
  - Refinement: `refiner.run` for 512, `refiner_1024.run` for 1024.
  - **Edge-case bug**: line 305 deletes `noise_pred_uncond` whenever `remove_interior=True`; with `guidance_scale=0` that variable is never created → `UnboundLocalError`.
- `__call__(...)` (314–371, `@torch.no_grad()`): signature `image=None`, `sdf_resolution=1024`, `dense_sampler_params={'num_inference_steps':50,'guidance_scale':7.0}`, `sparse_512_sampler_params={'num_inference_steps':30,'guidance_scale':7.0}`, `sparse_1024_sampler_params={'num_inference_steps':15,'guidance_scale':7.0}`, `generator=None`, `remesh=False`, `simplify_ratio=0.95`, `mc_threshold=0.2`, `remove_interior=True`. Returns `{"mesh": mesh}`.

### 2. Modules under `direct3d_s2/`
- `utils/`: image.py, sparse.py, mesh.py, util.py, rembg.py, fill_hole.py
- `models/transformers/`: dense_dit.py, sparse_dit.py
- `models/autoencoders/`: dense_vae.py, ss_vae.py, encoder.py, decoder.py, base.py, distributions.py
- `models/refiner/`: unet_refiner.py, unet3d.py
- `models/conditioner.py` (DINOv2)
- `modules/attention/`, `modules/transformer/`, `modules/sparse/` (conv, attention, transformer) incl. `spatial_sparse_attention/` Triton kernels
- Key signatures:
  - `DenseDiT.forward(x, t, cond)` — patchifies, latent_shape `[8,16,16,16]`.
  - `SparseDiT.forward(x: SparseTensor, t, cond)` — SSA params: num_kv_heads=2, compression_block_size=4, selection_block_size=8, topk=8, compression_version='v2', window_size=8, use_shift=True.
  - `SparseSDFVAE.decode_mesh(latents, voxel_resolution=512, mc_threshold=0.2, ...)`.
  - `DenseShapeVAE.decode_mesh(latents, voxel_resolution=64, mc_threshold=0.5, return_index=False)`.
  - `Voxel_RefinerXL.run(...)` / `Voxel_RefinerXL_sign.run(...)`.
  - `DinoEncoder(model="facebookresearch/dinov2", version="dinov2_vitl14_reg", size=518)` — `torch.hub.load`.
  - `instantiate_from_config(config)` — generic `{target: "module.Class", params: {...}}` reflection.

### 3. Gradio demo / inference scripts
Only `app.py` (193 lines). Loads pipeline at import; `image2mesh(image, resolution='1024', simplify=True, simplify_ratio=0.95, output_path='outputs/web')`; exports `<uid>.obj` with `include_normals=True`; UI resolution radio 512/1024, simplify checkbox.

### 4. Exact inference flow: image → mesh
1. `prepare_image` → `preprocess` (RGBA or BiRefNet rmbg) → `preprocess_image` → `[B,4,518,518]`.
2. Dense pass (50 steps, cfg 7.0) → occupied voxel index tensor → `sort_block`.
3. Sparse512 (30 steps, cfg 7.0, remove_interior=True) → refiner.run (mc_threshold=0.4).
4. If 1024: `normalize_mesh` → `mesh2index` (uses `udf_ext.compute_valid_udf` CUDA kernel) → latent index at res 128 → `sort_block`.
5. Sparse1024 (15 steps, cfg 7.0) with `voxel_resolution=1024`; refiner is `Voxel_RefinerXL_sign.run`.
6. Optional remesh via `postprocess_mesh`.
7. Return `{"mesh": mesh}`.

Note: `remove_interior=True` triggers coarse-to-fine refiner, not direct face deletion. Actual hole-filling in `utils/fill_hole.py` not called with default `fill_holes=False`.

### 5. Checkpoints, config.yaml, from_pretrained
- No config.yaml/ckpt in repo — all downloaded from HF `wushuang98/Direct3D-S2` subfolder `direct3d-s2-v-1-1`.
- 5 checkpoint files: model_dense.ckpt, model_sparse_512.ckpt, model_sparse_1024.ckpt, model_refiner.ckpt, model_refiner_1024.ckpt (6 including config.yaml).
- config.yaml top-level keys: 8 model entries + 2 image encoders + 3 schedulers (all `{target, params}`).
- from_pretrained does no `.to(device)` or dtype conversion; caller must call `.to(...)`. Dtype split: pipeline latents fp16, module `use_fp16` config params control weights.

### 6. GPU/VRAM, dtypes, attention backends, Triton, torchsparse
- VRAM: 512 ≥10 GB, 1024 ≈24 GB.
- dtypes: latents fp16; no bf16 enabled in pipeline (bf16 only accepted in Triton asserts).
- Dense attention: default flash_attn; env `ATTN_BACKEND` ∈ {xformers, flash_attn, sdpa, naive} — only backend with non-Flash fallback.
- Sparse attention: default flash_attn; env `SPARSE_ATTN_BACKEND` ∈ {xformers, flash_attn} — **no sdpa/naive fallback**. Hard `import flash_attn` at module load in every sparse attention module.
- SSA kernels: compressed_attention.py (score_kernel Triton JIT, `_get_attention_score` asserts `q.dtype ∈ {bf16,fp16}`), selection_attention.py (large set of forward/backward kernels), window_attention.py (Flash varlen).
- torchsparse: SparseTensor wrapper; conv wrappers.
- Custom CUDA: `udf_ext` built from `third_party/voxelize/src/udf_kernel.cu`; used by `mesh2index`.

### 7. Pre-Ampere (sm<80) incompatibilities / hardcoded sm≥80 assumptions
1. **No capability checks anywhere** — no `_is_pre_ampere`, no sm checks.
2. **FlashAttention mandatory for sparse stages** — every sparse-attention module imports `flash_attn` at module load; FA2 requires Ampere+; dense sdpa/naive fallback does NOT apply to sparse path.
3. `flash_attn_varlen_func(..., return_attn_probs=True)` at spatial_sparse_attention.py:114-124 is FA2 API detail.
4. bf16 `tl.dot` requires sm≥80; Triton accepts bf16 with no guard (fp16 tl.dot is sm≥70).
5. `TORCH_CUDA_ARCH_LIST` includes Pascal/Volta/Turing for udf_ext/torchsparse builds only — does not make flash-attn work.
6. CUDA-only hardcoding: `torch.zeros(..., device="cuda")`, `.cuda()` in mesh.py/fill_hole.py; no CPU path.
7. Runtime downloads: DINOv2 via torch.hub, BiRefNet with trust_remote_code=True require network at first run.

### 8. Mesh export format and postprocessing
- Object type: `trimesh.Trimesh` throughout.
- Generation: `skimage.measure.marching_cubes(method="lewiner")`.
- Export: `<uid>.obj` with `mesh.export(path, include_normals=True)`.
- Postprocessing: `normalize_mesh` (recenter+rescale ±0.95); `postprocess_mesh(...)` optional simplify via pyvista decimate + optional fill_holes (default False); `remove_interior=True` = coarse-to-fine refiner with SDF inpainting — no direct face deletion.

**Skipped**: exact remote config.yaml values and scheduler class names (HF-only); did not execute pipeline on any GPU. **Risk**: mandatory flash_attn imports mean pre-Ampere GPU fails before fallback; pipeline.py:305 UnboundLocalError if guidance_scale=0 with remove_interior=True.

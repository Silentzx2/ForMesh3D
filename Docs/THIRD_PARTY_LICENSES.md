# Third-party licenses & attributions

This document lists the third-party software and assets used by ForMesh3D,
grouped by category. Project source code remains under the project `LICENSE`
(Apache-2.0).

---

## 1. Frontend (npm) dependencies

Installed via `package.json` / `bun.lock`. This table summarizes selected direct frontend dependencies and their declared licenses. It is not an exhaustive inventory of every transitive dependency. Check installed package metadata and upstream license files before redistribution.

| Package | License | Use |
|---|---|---|
| `three` (0.186.1) | MIT | 3D engine, `Bone`/`Skeleton`/`SkinnedMesh`, `SkeletonUtils`, `GLTFExporter`, loaders, controls |
| `react` / `react-dom` (19.3.0) | MIT | UI framework |
| `next` (16.3.8) | MIT | App framework & router |
| `zustand` (5.0.15) | MIT | Rig & animation state stores |
| `@react-three/fiber` (9.8.1) | MIT | React + Three.js renderer |
| `@react-three/drei` (10.7.9) | MIT | Three.js helpers |
| `cmdk` (1.1.1) | MIT | Shared role-picker command dialog (Rig panel) |
| `@radix-ui/*` (popover, dialog, select, etc.) | MIT | UI primitives |
| `sonner` (2.0.8) | MIT | Toast notifications |
| `clsx` (2.1.1), `tailwind-merge` (3.7.0) | MIT | Class composition |
| `tailwindcss` (4.3.3), `autoprefixer`, `postcss` | MIT | Styling |
| `lucide-react` | ISC | Icons |
| `@hugeicons/*` | MIT | Icons |
| `@tanstack/react-query` (5.104.1) | MIT | Server state |
| `motion` (13.4.6) | MIT | Animations |
| `axios` (1.20.0) | MIT | HTTP client |
| `@xyflow/react` (12.12.0) | MIT | Node workflow canvas |
| `@gltf-transform/core/extensions/functions` (4.5.1) | MIT | GLB inspection (dev tooling only) |
| `draco3dgltf` (1.5.9) | **Apache-2.0** (Google) | GLTF Draco decoding |
| `@dimforge/rapier3d-compat` (0.21.0) | **Apache-2.0** | Physics (unrelated to Rig Mode) |
| `meshoptimizer` (1.3.0) | MIT | Mesh optimization |
| `three-bvh-csg` / `three-mesh-bvh` | MIT | Geometry ops |
| `date-fns`-family / `react-day-picker` / `recharts` / `react-hook-form` / `react-markdown` / `remark-gfm` / `rehype-raw` / `input-otp` / `vaul` / `class-variance-authority` | MIT | Supporting UI |

Rig Mode adds no frontend dependency. It reuses the existing Three.js, Zustand, command dialog, Radix UI, and GLTF export/retargeting packages. Package manifests and each upstream license file remain authoritative.

---

## 2. Backend (Python) dependencies

Key runtime dependencies of the FastAPI backend. Licenses are those declared
by the upstream packages; confirm against `backend/` lockfiles for exact pinned
versions.

- `torch`, `torchvision`: BSD-3-Clause
- `transformers`: **Apache-2.0** (Hugging Face)  -  provides the Llama model
  architecture code (`LlamaModel`, `LlamaForCausalLM`, `LlamaConfig`) imported
  by `backend/thirdparty/ardy/ardy/model/llm2vec/models/bidirectional_llama.py`
- `peft`, `accelerate`, `diffusers`, `opencv-python`, `numpy`, `scipy`,
  `trimesh`, `open3d`, `uvicorn`, `fastapi`, `starlette`, `pydantic`,
  `redis`, `sqlalchemy`, `alembic`: mixed MIT / Apache-2.0 / BSD

No Meta Llama **model weights** are bundled or distributed with ForMesh3D. The
project only references the Llama *architecture* through the `transformers`
library (Apache-2.0) inside vendored ARDY code.

---

---

## 3. Assets

### Quaternius Universal Animation Library  -  Standard (CC0)

- File: `public/animations/UAL1_Standard.glb` (43 embedded clips, 65-joint rig).
- Source: https://quaternius.itch.io/universal-animation-library
- License: **CC0 1.0 Universal** (public-domain dedication). Credit not required;
  author is @Quaternius.
- Only the free Standard pack is bundled; the paid Source/Pro packs are not used.
- Notice retained at `public/animations/UAL1_Standard.glb` (the pack's own
  `License.txt` was verified during download).

---

## 4. Meta Llama (Llama model architecture)

`backend/thirdparty/ardy/ardy/model/llm2vec/models/bidirectional_llama.py`
imports the Llama model definition from Hugging Face `transformers`
(`LlamaModel`, `LlamaAttention`, `LlamaMLP`, `LlamaRMSNorm`, `LlamaRotaryEmbedding`…).

- Code license: **MIT + Apache-2.0** (SPDX in file header; McGill NLP + NVIDIA).
- `transformers` library: **Apache-2.0**.
- **No Meta Llama weights are included.** If you run ARDY motion generation,
  any Llama weights are downloaded separately at runtime under Meta's Llama
  Community License  -  you must accept that license yourself before downloading.

---

## 5. Vendored backend third-party code (`backend/thirdparty/`)

Vendored model adapters are read-only third-party code cloned from the
`ForMesh3D-ThirdParty` repository (one git submodule at `backend/thirdparty`).
ForMesh3D does not modify their licenses; each adapter is used as-is and only
its output format is read by Rig Mode (per `AGENTS.md` Section 3.4).

| Vendor | Directory | License | Copyright holder | Notes |
|---|---|---|---|---|
| ARDY (NVIDIA) | `backend/thirdparty/ardy/` | Apache-2.0 | NVIDIA CORPORATION & AFFILIATES (2026) | Motion generation adapter; includes `llm2vec` Llama architecture code (MIT + Apache-2.0, McGill NLP / NVIDIA). See `ardy/LICENSE` and `ardy/ATTRIBUTIONS.MD` |
| Direct3D-S2 | `backend/thirdparty/Direct3D-S2/` | MIT | DreamTechAI (2025) |  -  |
| Hi3Dv1.0 | `backend/thirdparty/Hi3Dv1.0/` | Hi3D Open License Agreement v1.0 | OCEANO HK HOLDING LIMITED / SPARC3D Authors (2026) | Commercial use permitted <200k MAU and <$1M/month revenue; commercial UI/API must display `"Powered by Hi3D 1.0"`. Bundles MIT/Apache-2.0 components (`THIRD_PARTY_LICENSES.md`); `dinov2-large` (Apache-2.0) & `clip-vit-large-patch14` (MIT) separate. |
| Hunyuan3D-2.1 | `backend/thirdparty/Hunyuan3D-2.1/` | Tencent Hunyuan 3D 2.1 Community License Agreement | Tencent | Territory-restricted; not valid in EU/UK/South Korea |
| hunyuan3d-2 | `backend/thirdparty/hunyuan3d-2/` | Tencent Hunyuan 3D 2.0 Community License Agreement | Tencent | Territory-restricted; not valid in EU/UK/South Korea |
| PartField | `backend/thirdparty/PartField/` | NVIDIA License | NVIDIA |  -  |
| PartUV | `backend/thirdparty/PartUV/` | Apache-2.0 |  -  |  -  |
| Pixal3D | `backend/thirdparty/Pixal3D/` | MIT | Tencent (2026) |  -  |
| SkinTokens | `backend/thirdparty/SkinTokens/` | MIT | VAST-AI-Research (2025) | Auto-rig adapter (GPU); read-only |
| StableFast3D | `backend/thirdparty/StableFast3D/` | Stability AI Community License Agreement | Stability AI | Research & limited commercial use; revenue threshold applies |
| TRELLIS | `backend/thirdparty/TRELLIS/` | MIT | Microsoft Corporation |  -  |
| TRELLIS.2 | `backend/thirdparty/TRELLIS.2/` | MIT | Microsoft Corporation |  -  |
| Taobao3D | `backend/thirdparty/Taobao3D/` | Apache-2.0 |  -  |  -  |
| TripoSG | `backend/thirdparty/TripoSG/` | MIT | VAST-AI-Research & contributors (2025) |  -  |
| TripoSR | `backend/thirdparty/TripoSR/` | MIT | Tripo AI & Stability AI (2024) |  -  |
| UniRig | `backend/thirdparty/UniRig/` | MIT | VAST-AI-Research & contributors (2025) | Rigging adapter; read-only |
| triflow | `backend/thirdparty/triflow/` | Automotive Development Public Non-Commercial License v1.0 (MPL-2.0 based) |  -  | Non-commercial |

Each vendored directory's own `LICENSE`, `LICENSE.md`, or `NOTICE` file is authoritative. Rig Mode consumes compatible skeleton output; it does not modify the SkinTokens or ARDY model adapters.

---

## 6. How to use this file

Keep this file in sync when:
- adding/removing an npm dependency → update Section 1,
- adding/removing a Python dependency → update Section 2,
- vendoring new backend code → update Section 5,
- bundling a new asset → update Section 3.

Frontend direct dependency versions are declared in `package.json` and locked in `bun.lock`. Backend dependency ranges and pins are declared in `backend/requirements.txt` and `backend/requirements-models.txt`. Vendored model licenses remain governed by their upstream license files.

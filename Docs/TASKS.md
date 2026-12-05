# Active Task Tracker

> **Scope:** Plan and integrate Hi3D v1.0 as an isolated geometry-refinement service in ForMesh3D, following the existing retopology, UV, and segmentation service boundaries.
> **Status:** PLANNED — research/documentation only; no Hi3D implementation has started.
> **Target branch:** `feature/hi3d-isolated-service`
> **Upstream:** https://github.com/hi3d-official/Hi3Dv1.0
> **Upstream baseline inspected:** `main` at `13657ad09afaa92e350b461a1cd66399e44a59c4` (2026-12-05 inspection).

## 1. Objective and product boundary

- [ ] Add Hi3D as an optional, isolated **mesh refinement** service. It is not a replacement for ForMesh3D's image-to-3D generation pipeline and must not become a mandatory dependency of other models.
- [ ] Input contract: a reference image plus a coarse mesh of the same object; output contract: a refined geometry mesh.
- [ ] Keep the service independently loadable, schedulable, configurable, observable, and disableable, using the repository's existing service patterns for retopology, UV unwrapping, and segmentation.
- [ ] Reuse the current API → scheduler/job → worker/service → workspace asset lifecycle. Do not create a parallel queue, database, workspace store, persistence system, or unrelated UI architecture.
- [ ] Treat this document as an implementation plan, not evidence that the model is integrated, compatible, or production-ready.

## 2. What Hi3D does

Hi3D v1.0 is a high-resolution geometry-refinement model built on the Sparc3D sparse representation/refinement approach. It refines an existing coarse mesh under image conditioning. It does not independently infer a complete object from an image.

**Expected strengths**
- Progressively increases geometric detail using one, two, or three refinement passes.
- Uses image features and coarse-mesh structure together, allowing geometry to be refined toward the supplied reference.
- Sparse voxel/point representations avoid constructing a full dense 3D feature volume at the target grid size.
- Exposes both mesh-based refinement and a lower-level voxel-coordinate refinement entry point.
- Provides deterministic seed control and scheduler-step progress callbacks.

**Explicit limitations**
- Geometry-only output: no UV generation, texture, material, PBR maps, vertex colors, rigging, animation, or VFX.
- Batch size is effectively one in the inspected public pipeline; do not promise batch inference.
- No CPU inference path. CUDA/Triton/FlashAttention operations require a supported NVIDIA GPU.
- It does not repair every semantic error in the coarse mesh. Missing/incorrect source geometry can remain incorrect; hidden surfaces are plausible completions, not guaranteed ground truth.
- Output is recentered and normalized to unit maximum radius. Original world position and absolute scale are not preserved automatically.
- The model is a refinement stage, not a replacement for the existing coarse image-to-3D model.

## 3. End-to-end model pipeline

1. **Inputs and conditioning:** load the reference image and coarse mesh. DINOv2-Large processes a 756×756 image into 2,917 tokens with 1,024 channels. CLIP ViT-L/14 processes a 224×224 image into a pooled 1,024-dimensional embedding, broadcast for conditioning. The normalized features are concatenated into a `[1, 2917, 2048]` conditioning tensor and reused across passes.
2. **Mesh voxelization:** convert coarse-mesh surface occupancy into sparse integer voxel coordinates. Custom Triton CUDA triangle/voxel intersection kernels and adaptive voxelization enforce per-pass voxel budgets; the implementation can retry at a coarser support grid when needed.
3. **Sparse latent initialization:** encode sparse coordinates into the model's sparse representation and initialize a 32-channel latent feature per occupied voxel.
4. **Flow-matching transformer:** iteratively denoise/refine sparse latents conditioned on image tokens. Each transformer has 24 blocks, width 2,112, 22 attention heads, and approximately 1.8B parameters. Blocks combine sparse self-attention, image cross-attention, and MLP processing; rotary positional embeddings, FlashAttention, RMS Q/K normalization, timestep modulation, and inter-resolution skip connections are used.
5. **Sampling:** default `FlowMatchHeunScheduler` uses a second-order Heun update (Euler predictor followed by averaged flow); an Euler scheduler is also available. Default is 25 inference steps per pass. Classifier-free zero conditioning is applied only when sigma is at least 0.7. The final latent is mapped with per-channel mean/std statistics into the VAE latent space.
6. **Sparse VAE decode:** `SparconvVAE` / `PTv3MeshDecoder` decode sparse latents through sparse residual/attention blocks, occupancy prediction, three 2× upsampling stages, SDF prediction, and vertex deformation. A residual-computation safeguard skips residual work above 12 million points and warns; this is not a guarantee of full-quality decoding at that scale.
7. **Mesh extraction:** sparse cubes and FlexiCubes extract an isosurface from SDF/deformed vertices. Boundary detection and ear-clipping hole filling address open boundaries.
8. **Post-processing:** remove small disconnected components below 0.5% while retaining the largest component; simplify with PyFQMR toward 1M faces for 512/1024 outputs or 2M faces for 1536; recenter and normalize to unit maximum radius.
9. **Progressive refinement:** re-voxelize the extracted mesh as support for the next pass. Passes progressively increase structural and extraction resolution.

### Resolution / pass schedule

| Requested resolution | Passes | Structural grid | Voxel budget | Extraction grid | Transformer |
|---|---:|---:|---:|---:|---|
| 512 | 1 | 64³ | 80,000 | 512³ | transformer_512 |
| 1024 | 2 | 64³ → 128³ | 80,000 → 90,000 | 512³ → 1024³ | 512 → 1024 |
| 1536 | 3 | 64³ → 128³ → 192³ | 80,000 → 90,000 → 110,000 | 512³ → 1024³ → 1536³ | 512 → 1024 → 1024 |

- Resolution labels describe sparse structural/extraction grids, not a dense voxel tensor or a fixed triangle count.
- Adaptive voxelization may use a coarser support grid; if the requested target cannot be reached, the upstream pipeline raises rather than silently claiming a lower achieved resolution.
- The 1536 path was validated upstream on a 96GB NVIDIA H20. Feasibility and peak VRAM on smaller cards are not established.

## 4. Upstream public API and model assets

- `Sparc3DPipeline.from_pretrained(...)`: load pipeline/model artifacts and optional progress callback.
- `pipeline(image, coarse_mesh, resolution=1024, num_inference_steps=25, seed=0)`: main mesh-refinement entry point.
- `pipeline.refine_voxels(image, voxel_coords, structure_resolution=64, resolution=1536, seed=0)`: lower-level path for unique integer voxel coordinates shaped `[N, 3]`.
- Return type: `Sparc3DPipelineOutput`, containing a geometry-only `trimesh.Trimesh` and achieved resolution.
- Seed may be an integer or a local CPU `torch.Generator`; do not supply both.
- `progress_callback` receives `Sparc3DProgressEvent` after scheduler updates (pass index/count and step/count). Decode, extraction, and post-processing do not currently emit progress events; represent those phases honestly rather than inventing percentages.
- `enable_sequential_cpu_offload("cuda")` must be enabled while the pipeline is still on CPU and used instead of `.to("cuda")`. It uses Accelerate hooks to offload components sequentially; it is not a CPU inference mode and does not eliminate decoded-feature memory.
- High-resolution transformer loading is deferred by the upstream loader. A local model directory requires all eight model files: model index, scheduler config, VAE config/weights, and config/weights for both transformer_512 and transformer_1024. DINOv2 and CLIP weights are separate assets.
- Upstream demos: `demo/refine_mesh.py` performs refinement without Hunyuan; `demo/image_to_mesh.py` is an optional coarse-generation + refinement demo. `demo/coarse_stage.py` adapts Hunyuan3D-2 mini and is not a required part of Hi3D refinement.

## 5. Runtime and hardware constraints

- Upstream documented target: Linux, Python 3.10, NVIDIA GPU compute capability SM80 or newer, CUDA toolkit 12.0–12.5 compatible with installed PyTorch.
- Upstream measured environment: Python 3.10.12, PyTorch 2.5.0+cu124, CUDA toolkit 12.4.131, NVIDIA H20 96GB.
- Required/high-impact components include `flash-attn==2.7.4.post1` (no fallback attention path), `spconv-cu120==2.3.6`, Triton kernels, sparse convolution dependencies, FlexiCubes, and PyFQMR.
- Triton mesh kernels compile on first use; account for cold-start latency and worker cache behavior.
- Hi3D's measured PyTorch 2.5.0+cu124 stack differs from ForMesh3D's documented PyTorch 2.6.0+cu124 stack. Compatibility is **unverified**. Do not alter the shared environment or downgrade/upgrade project PyTorch to accommodate Hi3D without explicit dependency approval and an isolated compatibility test.
- Sequential CPU offload is a memory-management option, not a promise that a given GPU can run the model. Establish per-resolution VRAM and peak host RAM empirically before enabling any hardware tier.
- No CPU-only fallback or silent lower-resolution fallback is permitted.

## 6. ForMesh3D isolated-service integration plan

- [ ] **Inspect existing service patterns first:** trace retopology, UV, and segmentation from router → request/schema → operation/job → scheduler/resource plan → service/worker → artifact persistence → status/result retrieval. Reuse the closest existing pattern and its established error/response conventions.
- [ ] **Service boundary:** create a Hi3D-owned service/adapter boundary. Keep upstream imports, model loading, image conditioning, voxelization, sampling, VAE decode, extraction, and post-processing inside the isolated Hi3D execution environment; do not leak Hi3D dependencies into API startup or unrelated workers.
- [ ] **Registration:** add a distinct service/model identity using the existing model manifest, factory, scheduler, and worker registration conventions. Default it to disabled/unstable until installation, compatibility, inference, and output quality are validated.
- [ ] **Request contract:** accept a verified workspace source mesh/asset and reference image (or verified image asset), requested resolution (512/1024/1536), inference steps, and seed. Validate workspace ownership, asset lineage, file type, size, image decoding, mesh readability, and allowed parameter ranges server-side.
- [ ] **Execution:** schedule using declared GPU/resource requirements. The adapter must respect scheduler placement and must not force its own device. Load image encoders and model artifacts once per worker where safe; handle lazy high-resolution transformer loading and release resources through the existing worker lifecycle.
- [ ] **Progress and cancellation:** map upstream scheduler callbacks into the existing operation/job progress contract. Keep phase boundaries explicit; cancellation, worker interruption, and failures must use the existing operation lifecycle and cleanup behavior.
- [ ] **Output persistence:** save the refined geometry directly through the canonical workspace asset/operation persistence flow. Preserve source asset ID, parent operation, settings snapshot, achieved resolution, and output lineage. Do not add a temporary-save/keep/discard system or a parallel metadata database.
- [ ] **Geometry identity:** record that Hi3D normalizes geometry. Preserve/restore the source transform and scale only through an explicit, tested transform policy; never silently imply original world coordinates are retained.
- [ ] **Textures and downstream tools:** treat Hi3D output as geometry-only. Preserve or regenerate UVs, textures, materials, and other sidecars only through existing dedicated services and explicit lineage; do not claim Hi3D itself retains them.
- [ ] **API/UI:** expose the operation through the existing workspace tool/service interaction pattern. Reuse current panels, asset selection, job HUD, and result discovery. Do not add a parallel UI, queue, export entry point, or duplicate asset controls.
- [ ] **Configuration:** keep checkpoint locations, cache paths, precision, resolution limits, and resource estimates in existing configuration/manifest mechanisms. No hardcoded user paths or credentials.
- [ ] **Isolation:** worker process must isolate Hi3D's Python/CUDA dependency set from incompatible model stacks if required. Decide process/container/environment boundary only after dependency and scheduler inspection; do not prematurely add Docker services or duplicate workers.
- [ ] **Failure handling:** distinguish invalid input, missing checkpoints, unsupported GPU, dependency/import failure, CUDA OOM, voxelization target failure, inference failure, extraction failure, cancellation, and persistence failure. Return actionable public errors and keep internal traces in logs.
- [ ] **Security:** resolve inputs through authenticated workspace/asset records and backend-owned paths; never accept arbitrary filesystem paths from clients. Bound upload sizes, parameter ranges, runtime, and resource consumption.

## 7. Licensing and distribution gates

- [ ] Review and comply with the upstream Hi3D Open License Agreement v1.0 and its NOTICE/acceptable-use requirements before distributing code, weights, or a product integration.
- [ ] Commercial integrations must satisfy the agreement's `Powered by Hi3D 1.0` attribution requirement and website-link requirement where supported.
- [ ] The agreement includes a scale threshold: above 200,000 monthly active users or USD 1,000,000 monthly revenue, notify the licensor and apply for a separate written license within 60 days, subject to the agreement.
- [ ] Apply separate terms to third-party components and assets, including Hunyuan3D, DINOv2, and CLIP. Do not assume Hi3D's license grants rights to those components.
- [ ] Confirm which code/checkpoints are Hi3D Materials and how model derivatives are treated before packaging or redistribution. This task tracker is not legal advice.

## 8. Validation and acceptance criteria

- [ ] **Dependency proof:** clean isolated environment install/import; record Python, PyTorch, CUDA, driver, GPU SM, FlashAttention, spconv, and Triton versions. Verify no shared ForMesh3D dependency changes were made without approval.
- [ ] **Loader proof:** local/offline checkpoint loading, separate DINO/CLIP loading, lazy transformer loading, cache behavior, and worker restart behavior.
- [ ] **Functional proof:** known coarse-mesh + reference-image fixtures at 512, 1024, and 1536 where hardware permits; verify achieved resolution, non-empty geometry, finite vertices/faces, bounds, connected components, and deterministic seed behavior.
- [ ] **Quality proof:** compare input/output against reference using visual review and objective geometry checks; inspect topology, holes, component filtering, surface artifacts, detail retention, and whether source shape is materially distorted.
- [ ] **Resource proof:** measure peak VRAM and host RAM, cold/warm latency, first Triton compile cost, each pass's memory, cleanup after success/failure/cancel, and concurrent-job behavior. Do not extrapolate H20 results to consumer GPUs.
- [ ] **Integration proof:** authenticated API request, scheduler placement, progress, cancellation, error reporting, SQLite operation/asset lineage, direct workspace file persistence, reload, result discovery, and downstream UV/texture/retopology compatibility.
- [ ] **Regression proof:** existing image-to-3D, retopology, UV, segmentation, scheduler, and workspace flows remain unchanged.
- [ ] **Readiness gate:** keep disabled/unstable until all required tests pass on the declared hardware tier and output quality is accepted. Document tested GPU/VRAM and exact software/checkpoint revisions.

## 9. Risks and explicit non-goals

- **Highest risk — environment compatibility:** upstream's measured PyTorch 2.5.0 differs from the project's PyTorch 2.6.0; custom CUDA extensions may be ABI/version-sensitive.
- **Hardware risk:** 1536 is only validated upstream on 96GB H20; offload does not establish a lower minimum VRAM.
- **Quality risk:** refinement cannot guarantee correction of semantic/topological errors in the coarse input; normalization can break downstream scale assumptions if not handled.
- **Operational risk:** large checkpoints, separate image encoders, first-run Triton compilation, and multiple transformer variants increase storage, cold start, and worker memory pressure.
- **Licensing risk:** Hi3D, DINOv2, CLIP, and optional Hunyuan components have distinct license/attribution obligations.
- **Non-goals:** replace the existing coarse image-to-3D model; generate textures/UVs/materials; add VFX, rigging, or animation; add CPU inference; redesign the scheduler; introduce a second persistence/queue system; or modify unrelated model services.

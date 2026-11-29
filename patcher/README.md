# ForMesh3D Patcher & GPU Doctor Infrastructure

## 1. Overview & Purpose

The `patcher/` package directory provides two critical capabilities for the ForMesh3D generative runtime:

1. **GPU Doctor (`patcher/doctor.py`)**: A centralized, lightweight, hardware-aware execution planner, precision router, query-chunked attention optimizer, and bounded recovery coordinator.
2. **Model-Specific Runtime Patchers (`patcher/<model-name>/`)**: Isolated, process-scoped compatibility patches that execute strictly inside an individual model's worker process when external pipeline adjustments or initialization hooks are necessary.

Strictly governs and enforces **Priority Rules 1, 2, and 3** from `AGENTS.md`:
- **Rule 1 (Zero Modern GPU Regression)**: Under no circumstances should logic, attention kernels, precision (native BFloat16), or upstream flows for modern large GPUs (`sm >= 80`, e.g. A100, RTX 3090, RTX 4090, H100) be altered, degraded, or modified.
- **Rule 2 (No Global Monkeypatching)**: Patching must never alter global framework primitives (such as modifying `torchvision_fix.py` or `tl.store` globally).
- **Rule 3 (Strict Worker Isolation)**: Model-specific patches live in dedicated subdirectories (`patcher/<model-name>/`) and execute strictly within that model's dedicated worker process.

---

## 2. Architecture & Lifecycle Flow

```mermaid
flowchart TD
    %% Styling Definitions
    classDef worker fill:#181c24,stroke:#64748b,stroke-width:2px,color:#f1f5f9;
    classDef doctor fill:#0d242a,stroke:#06b6d4,stroke-width:2px,color:#a5f3fc;
    classDef model fill:#211833,stroke:#a855f7,stroke-width:2px,color:#e9d5ff;
    classDef modern fill:#0d271c,stroke:#10b981,stroke-width:2px,color:#a7f3d0;
    classDef preAmpere fill:#2d1b0d,stroke:#f59e0b,stroke-width:2px,color:#fde68a;

    subgraph Worker ["Isolated Model Worker Process (multiprocess_scheduler)"]
        direction TB

        ADAPTER["Model Adapter (_load_model / _process_request)"]:::worker

        subgraph DoctorSubsystem ["GPU Doctor Subsystem (patcher/doctor.py)"]
            INSPECT["Hardware Inspection (inspect_gpu)<br/>VRAM & Compute Capability (sm)"]:::doctor
            PLAN["Memory Execution Planner (build_memory_plan)<br/>resident / cpu_offload / accelerate_dispatch"]:::doctor
            ROUTER{"Compute Capability<br/>sm >= 80 ?"}:::doctor

            MODERN["Modern GPUs (sm >= 80)<br/>• Native BFloat16<br/>• Official FlashAttention 2/3<br/>• Zero Fallback Overhead"]:::modern
            PRE_AMPERE["Pre-Ampere GPUs (sm < 80)<br/>• Fallback Precision (FP16/BF16 DiT)<br/>• Query-Chunked SDPA (diff = 0.0)<br/>• Accelerate CPU Offloading"]:::preAmpere
        end

        subgraph ModelPatchers ["Model-Specific Patchers (patcher/<model-name>/)"]
            TAO_PATCH["patcher/taoflowforge/<br/>Attention Patcher & SDPA Kernel Routing"]:::model
            TRIPO_PATCH["patcher/triposg/<br/>Output-to-Storage Patcher"]:::model
        end

        THIRD_PARTY["Upstream ThirdParty Pipeline<br/>(backend/thirdparty/<Model>/)"]:::worker
        OUTPUT["Immutable Raw Mesh Checkpoint<br/>mesh/mesh.glb (SHA-256 Verified)"]:::modern
    end

    ADAPTER --> INSPECT
    INSPECT --> PLAN
    PLAN --> ROUTER
    ROUTER -->|sm >= 80| MODERN
    ROUTER -->|sm < 80| PRE_AMPERE

    MODERN --> THIRD_PARTY
    PRE_AMPERE --> THIRD_PARTY
    ADAPTER --> TAO_PATCH
    ADAPTER --> TRIPO_PATCH
    TAO_PATCH --> THIRD_PARTY
    TRIPO_PATCH --> THIRD_PARTY

    THIRD_PARTY --> OUTPUT
```

---

## 3. Directory Layout & Module Index

```text
patcher/
├── __init__.py           # Re-exports GPUDoctor, GPUInfo, DoctorConfig, ModelProfile, DoctorReport, StageRecord
├── README.md             # This architecture documentation
├── doctor.py             # Central GPU Doctor engine (hardware planner, chunked SDPA, recovery)
├── direct3d_s2/          # Direct3D-S2 pre-Ampere fail-fast guard (no sparse-attn fallback)
│   └── __init__.py
├── ardy/                # ARDY worker-only NF4 LLM2Vec placement patch
│   ├── __init__.py
│   └── text_encoder.py
├── stable_fast_3d/       # Stable Fast 3D worker-only compatibility patch
│   ├── __init__.py
│   └── attention.py      # T4/pre-Ampere chunked SDPA; restores native SDPA on exit
├── taoflowforge/         # TaoFlowForge model-specific patcher
│   └── __init__.py       # Pre-Ampere SDPA attention router and compute dtype guard
└── triposg/              # TripoSG model-specific patcher
    ├── __init__.py       # Patcher initializer
    └── output_to_storage.py # Raw mesh output resolution for isolated worker processes
```

---

## 4. GPU Doctor Specification (`patcher/doctor.py`)

GPU Doctor is implemented as a single, fully typed, dependency-lightweight module (`patcher/doctor.py`) using native PyTorch and Hugging Face `accelerate`.

### Public Interfaces & Contracts
- **`GPUDoctor(config: Optional[DoctorConfig])`**:
  - `inspect_gpu(device: Optional[Union[int, str]]) -> GPUInfo`: Inspects physical GPU properties, compute capability (`major`, `minor`), total/free VRAM, BF16 native support (`major >= 8`), and FlashAttention compatibility.
  - `select_precision(model_profile: ModelProfile, gpu_info: Optional[GPUInfo]) -> torch.dtype`: Selects optimal precision adhering to Rule 1. Modern GPUs (`sm >= 80`) receive native BF16; pre-Ampere receives FP16 (or BF16 range for DiT Euler steps).
  - `select_attention_backend(gpu_info, preferred) -> str`: Selects `flash_attn` for `sm >= 80`; `sdpa` or `xformers` for `sm < 80`.
  - `build_memory_plan(model_name, model_profile, model, gpu_info) -> Dict[str, Any]`: Computes deterministic strategy (`resident`, `cpu_offload`, `accelerate_dispatch`).
  - `prepare_model(model, plan) -> Any`: Applies Accelerate auto device mapping or native pipeline `low_vram=True`.
  - `chunked_scaled_dot_product_attention(q, k, v, mask, chunk_size, scale)`: Mathematically exact query chunking across 3D and 4D tensors, reducing peak attention memory from 10.06 GiB down to ~30 MB (`diff = 0.0`).
  - `clean_cache()`: Garbage collection + PyTorch caching allocator purge + IPC collection.
  - `track_stage(stage_name) -> Generator[StageRecord]`: Context manager measuring stage duration and peak VRAM.
  - `classify_error(exc) -> str`: Categorizes errors into 7 taxonomy classes (`cuda_oom`, `unsupported_precision`, `dtype_mismatch`, `device_mismatch`, `attention_backend_failure`, `sparse_empty_voxels`, `unknown`).
  - `recover(stage_name, exc, retry_count) -> RecoveryEvent`: Bounded recovery (`max_retries=2`) preventing infinite failure loops.

### Declarative Model Profiles
Built-in profiles are registered for:
- **`trellis2`**: Native BF16 DiT, native FP16 decoder, sequential `low_vram=True` CPU offload, non-split module classes.
- **`pixal3d`**: Accelerate auto dispatch support, `DinoV3ProjFeatureExtractor` no-split module class, chunked SDPA enabled.
- **`taoflowforge`**: DiT BF16 range protection, stage-wise CPU offload (`offload="on"`), chunked SDPA (`chunk_size=1024`) preventing 10.06 GiB Stage 1 Math OOM.

---

## 5. Model-Specific Patchers

### `patcher/ardy/`
- **Problem addressed**: bitsandbytes 4-bit models cannot be moved with `.to()` after `device_map` placement; the upstream LLM2Vec wrapper calls `.to()` during construction, encoder setup and encoding. The previous adapter also relied on the default 4-bit quantization type rather than explicitly selecting NF4.
- **Fix applied**: Forces NF4 with double quantization and FP16 compute on the ARDY worker's assigned GPU, and makes LLM2Vec `.to()` a no-op only when its wrapped model is already quantized. The patch is applied only inside ARDY's isolated worker; the CPU motion core is untouched.

### `patcher/stable_fast_3d/`
- **Problem addressed**: Long triplane attention sequences can exhaust memory on pre-Ampere GPUs (sm < 80).
- **Fix applied**: A model-scoped context manager temporarily chunks SDPA queries only during Stable Fast 3D inference on pre-Ampere hardware, then restores the original function. Modern GPUs (sm >= 80) do not patch SDPA.

### `patcher/taoflowforge/`
- **Problem addressed**: Pre-Ampere GPUs (`sm < 80`) lack hardware FlashAttention 2/3. PyTorch's default SDPA falls back to `SDPBackend.MATH` during Stage 1 refinement (15,000+ tokens), allocating a 10.06 GiB dense attention matrix and causing immediate CUDA OOM crashes.
- **Fix applied**: Routes pre-Ampere attention requests through memory-efficient xFormers or query-chunked SDPA (`chunk_size=1024`), computing attention in slices with mathematical exactness (`diff = 0.0`). Modern GPUs (`sm >= 80`) continue running official native FlashAttention with zero overhead.

### `patcher/triposg/`
- **Problem addressed**: Generated mesh artifacts must integrate directly with ForMesh3D's canonical workspace storage (`storage/<workspace_id>/mesh/mesh.glb`) without creating diverging output folders like `triposg_output`.
- **Fix applied**: Routes TripoSG adapter output through the multiprocess scheduler's canonical workspace pipeline with density guards and database asset registration.

### `patcher/trellis2/`
- **Problem addressed**: `sparse_structure_decoder` checkpoint in `pipeline.json` references `microsoft/TRELLIS-image-large/ckpts/ss_dec_conv3d_16l8_fp16` (original TRELLIS repo), not compatible with TRELLIS.2's flow model. Produces all-negative logits (~ -75) → zero occupied voxels → hollow box output instead of input object.
- **Fix applied**: Monkey-patches `sample_sparse_structure` to print debug stats after `z_s` and raw logits computation, detect incompatible decoder (all logits negative), and raise a clear actionable error referencing microsoft/TRELLIS.2#160 instead of silently producing a hollow box.

---

## 6. How to Add a New Model Patcher (Rules for Contributors)

Follow this checklist strictly before adding anything to `patcher/`:

1. **Verify Root Cause First**: Check whether the issue can be resolved inside the adapter (`backend/adapters/<model>_adapter.py`) or upstream submodule. Only use `patcher/` if the fix must run **before** third-party imports occur or needs worker process encapsulation.
2. **One Model Per Subdirectory**: Create `patcher/<model-name>/`. Never combine patches for multiple models into a single file.
3. **Execute Strictly Inside Worker Process**: The patch must be imported and applied inside `_load_model()` of that specific model's adapter. Never apply patches globally at backend startup.
4. **Preserve Modern GPUs**: Always guard pre-Ampere workarounds behind `_is_pre_ampere` or capability checks. Never alter modern GPU (`sm >= 80`) native execution.
5. **Add Unit Tests**: Write unit tests in `backend/tests/` verifying both modern GPU parity and pre-Ampere compatibility.

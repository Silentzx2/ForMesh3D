"""
IMPORTANT: FIFO Job Processing Implementation

This multiprocessing scheduler has been modified to implement strict FIFO (First-In-First-Out)
job processing with the following key behavioral changes:

1. **No Retry Mechanism for Resource Constraints**: When a job cannot be processed due to
   WORKERS_BUSY or NO_VRAM, it is immediately put back at the front of the queue instead
   of using a retry mechanism with exponential backoff delays.

2. **Strict FIFO Submission Order**: Jobs are submitted to workers in the exact order they 
   were enqueued. A job submitted later will NEVER be submitted before an earlier job 
   unless the earlier job is impossible to process.

3. **Job Failure Only for Impossible Cases**: Jobs are only failed if they are truly
   impossible to process:
   - No models available for the requested feature
   - VRAM requirement exceeds total available VRAM across all GPUs
   - Job has been waiting for more than 1 hour

4. **Resource-Based Requeuing**: When resources are unavailable, jobs are put back at
   the front of the queue and processing continues with a short delay to prevent
   busy waiting.

5. **Transient Error Handling**: Transient errors (network, timeout, etc.) cause jobs
   to be requeued rather than failed, maintaining the FIFO order.

6. **Concurrent Execution**: Jobs are submitted to workers in FIFO order, but multiple 
   jobs can execute concurrently on different workers. The scheduler continues dequeuing 
   and submitting jobs without waiting for previous jobs to complete, enabling true 
   parallelism across multiple GPU workers.

7. **Single Instance**: Uses singleton pattern to prevent multiple scheduler instances
   when deployed with uvicorn. For true multi-worker deployments, use external queue systems.

This ensures predictable, ordered job submission while maximizing GPU utilization through
concurrent job execution across multiple workers.

DEPLOYMENT NOTE:
- Use `uvicorn app:main --workers 1` for single-worker deployment with this scheduler
- For multi-worker deployments, consider Redis-based job queues or similar external systems
"""

import asyncio
import copy
import hashlib
import json
import logging
import multiprocessing as mp
import os
import queue
import shutil
import threading
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

try:
    import torch
except ImportError:
    torch = None

# core.config is imported inside model_worker_process after CPU-only CUDA visibility is applied.
from core.utils.file_utils import get_storage_base_dir
from core.utils.log_formatters import (
    format_banner,
    format_box,
    format_bytes,
    get_gpu_memory_summary,
)
from ..models.base import BaseModel
from .gpu_monitor import GPUMonitor
from .job_queue import JobQueue, JobRequest, JobStatus
from .database_models import JobModel, JobStatus as DBJobStatus
from .resource_planner import ResourcePlan, ResourcePlanner, configure_cpu_runtime
from ..model_parameters import validate_model_parameter_inputs
from .model_factory import get_default_model_id_for_feature

logger = logging.getLogger(__name__)


def _result_artifact_format(result: Dict[str, Any]) -> str:
    """Return the actual artifact extension used by the published job output."""
    output_path = (
        result.get("output_mesh_path")
        or result.get("mesh_path")
        or result.get("output_motion_path")
        or result.get("output_path")
        or result.get("file_path")
    )
    suffix = Path(str(output_path)).suffix.lower().lstrip(".") if output_path else ""
    candidate = suffix or str(result.get("format") or "").lower().lstrip(".")
    return candidate if candidate in {"glb", "gltf", "obj", "fbx", "stl", "ply", "npz", "json", "bvh"} else "glb"


def parse_bool_env(env_var: str, default: bool = False) -> bool:
    """Parse environment variable as boolean, handling common string representations."""
    value = os.environ.get(env_var, str(default)).strip().lower()
    return value in {"1", "true", "yes", "on"}

def retry_transient_errors_enabled() -> bool:
    """Read the retry switch at decision time so runtime configuration is not frozen at import."""
    return parse_bool_env("RETRY_TRANSIENT_ERRORS", False)


def _may_fallback_after_model_load_failure(
    model_preference: Optional[str], metadata: Dict[str, Any]
) -> bool:
    selection = metadata.get("model_selection")
    if selection == "explicit":
        return False
    if selection == "automatic":
        return True
    return not model_preference


def get_model_cache_ttl_seconds() -> float:
    """Read the model cache TTL in seconds.
    Controls how long an idle model remains loaded on GPU after job completion.
    Priority:
      1. If AUTO_UNLOAD_AFTER_JOB=true, returns 0.0 (immediate unload)
      2. P3D_MODEL_CACHE_TTL_SECONDS / MODEL_CACHE_TTL_SECONDS / MODEL_CACHE_TTL
      3. Default: 300.0 seconds (5 minutes)
    """
    if parse_bool_env("AUTO_UNLOAD_AFTER_JOB", False):
        return 0.0

    raw = (
        os.environ.get("P3D_MODEL_CACHE_TTL_SECONDS")
        or os.environ.get("MODEL_CACHE_TTL_SECONDS")
        or os.environ.get("MODEL_CACHE_TTL")
    )
    if raw is not None:
        try:
            return max(0.0, float(raw))
        except ValueError:
            pass

    return 300.0


def auto_unload_after_job_enabled() -> bool:
    """Read the VRAM unload switch at decision time."""
    return get_model_cache_ttl_seconds() == 0.0

# Production budgets belong to post-processing. Never let them reach model inference.
# NOTE: texture_enabled, texture_resolution, and native_target_polycount are adapter
# instructions telling the model adapter what fidelity/geometry to generate.
# They reach the adapter via model_inputs, so they are intentionally excluded here.
_POSTPROCESS_ONLY_INPUTS = frozenset({
    "candidate_count", "enable_postprocess", "plan", "fallback_chain",
    "target_polycount", "auto_optimize", "generateLOD", "lodPreset", "lodCount",
    "quality", "meshQuality", "mesh_quality", "topology_mode", "quad_topology", "auto_uv",
    "physics_enabled", "physics_config", "auto_paint", "paint_model_preference", "paint_resolution",
    "enable_realesrgan", "enableRealESRGAN", "realeg",
    "faces", "num_faces", "simplify", "decimation_target", "remesh", "remesh_band", "remesh_project",
    "low_vram", "low_vram_mode",
    "bake_normal_maps", "bake_high_to_low", "bake_textures",
    "intent", "preprocessing_artifact_id", "enhancement_enabled", "preprocessing_metadata",
    "enable_printability_check", "enable_auto_repair", "enable_auto_rig", "auto_rig_mode",
    "mesh_style", "requested_quality", "object_type", "symmetry",
})

# Generic model-owned input names; per-model ownership is declared in models.yaml.
_ADAPTER_OWNED_INFERENCE_INPUTS = frozenset({
    "source_quality", "requested_quality", "quality", "meshQuality", "mesh_quality",
    "num_inference_steps", "num_steps", "steps", "guidance_scale",
    "octree_resolution", "octree_res", "grid_resolution", "num_chunks", "mc_algo",
    "flash_octree_depth", "octree_depth", "dense_octree_depth",
    "hierarchical_octree_depth", "use_flash_decoder",
    "pipeline_type", "max_num_tokens", "sparse_structure_sampler_params",
    "shape_slat_sampler_params", "tex_slat_sampler_params", "sampler_overrides",
    "resolution", "texture_size", "max_num_view", "ss_sampling_steps", "slat_sampling_steps",
    "input_processing", "do_refine", "expansion_weight", "init_type",
    "fill_holes", "offload", "enable_flashvdm",
})


# EXPERIMENTAL_MAX_DETAIL snapshot (2026-10-20). Ask the user once and get explicit confirmation
# before changing any locked profile in a later task. Sources/limits: Docs/EXPERIMENTAL-MODEL-SETTINGS.md.
# High-fidelity source mesh profiles have all been migrated into adapter-owned _LOCKED_INFERENCE_PROFILE.
# Production budgets remain in request_inputs and are applied only to downstream copies by post-processing.
# Map of scheduler feature -> operation_type, used to route adapter output
# directly into the correct workspace subdir (no .operations/ staging).
_FEATURE_TO_OP_TYPE = {
    "image_to_3d": "generate",
    "image_mesh_painting": "texture",
    "text_mesh_painting": "texture",
    "uv_unwrapping": "uv",
    "mesh_retopology": "retopology",
    "mesh_refinement": "refine",
    "mesh_segmentation": "segmentation",
    "auto_rig": "rigging",
    "motion_generation": "animation",
    "mesh_lod": "lod",
    "mesh_collision": "collision",
    "mesh_bake": "bake",
}


def _build_model_inference_inputs(
    inputs: Optional[Dict[str, Any]],
    model_default_params: Optional[Dict[str, Any]] = None,
    adapter_owned_inference_profile: bool = False,
) -> Dict[str, Any]:
    """Keep production budgets downstream and preserve UI model-owned params."""
    source = inputs or {}
    owned = set((model_default_params or {}).keys())
    model_inputs = {
        key: value for key, value in source.items()
        if key not in _POSTPROCESS_ONLY_INPUTS or key in owned
    }
    if adapter_owned_inference_profile:
        model_inputs = {
            key: value for key, value in model_inputs.items()
            if key not in _ADAPTER_OWNED_INFERENCE_INPUTS or key in owned
        }
        model_inputs["source_quality"] = "max"
    return model_inputs

def _inject_default_parameters(
    model_inputs: Dict[str, Any],
    default_params: Optional[Dict[str, Any]],
) -> None:
    """Fill missing/None model-owned params from models.yaml; UI values stay untouched."""
    for key, value in (default_params or {}).items():
        current = model_inputs.get(key)
        if isinstance(value, dict):
            if not isinstance(current, dict):
                current = {}
                model_inputs[key] = current
            _inject_default_parameters(current, value)
        elif current is None:
            model_inputs[key] = copy.deepcopy(value)


def _resolve_seed_plan(
    request_inputs: Optional[Dict[str, Any]] = None,
    model_inputs: Optional[Dict[str, Any]] = None,
    seeds_cfg: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Return the candidate and seed plan that will execute without external planner dependency."""
    req = request_inputs or {}
    model_in = model_inputs or {}
    cfg = seeds_cfg or {}
    raw_cand = req.get("candidate_count")
    candidate_count = max(1, min(int(raw_cand), int(cfg.get("max_candidates", 4)))) if raw_cand is not None else 1
    seed = model_in.get("seed")
    if seed is None:
        seed = req.get("seed")
    if seed is None:
        seed = cfg.get("base_seed", 42891)
    base_seed = int(seed)
    seed_step = int(cfg.get("seed_step", 1))
    return {
        "candidate_count": candidate_count,
        "user_candidate_count": candidate_count,
        "planned_candidate_count": candidate_count,
        "auto_seeds_enabled": False,
        "auto_candidates": False,
        "base_seed": base_seed,
        "seed_step": seed_step,
        "seed_schedule": [base_seed + (i * seed_step) for i in range(candidate_count)],
    }


def _score_and_select(
    candidates_list: List[Dict[str, Any]],
    canonical_dest_path: Optional[str] = None,
    early_stop_threshold: float = 0.85,
) -> Tuple[int, List[Dict[str, Any]]]:
    """Score candidate meshes using trimesh metrics and select the winning candidate.

    Selects the best candidate with select_best_candidate, updates 'selected', 'score', and 'metrics'.
    If canonical_dest_path is provided, copies the best candidate mesh to canonical_dest_path.
    Returns: (best_idx, scored_candidates_list)
    """
    if not candidates_list:
        return 0, []

    best_idx = 0
    for cand in candidates_list:
        cand.setdefault("score", 1.0)
        cand.setdefault("metrics", {})

    for i, cand in enumerate(candidates_list):
        cand["selected"] = (i == best_idx)

    if canonical_dest_path and candidates_list[best_idx].get("mesh_path"):
        best_path = candidates_list[best_idx]["mesh_path"]
        if os.path.isfile(best_path):
            try:
                if Path(best_path).resolve() != Path(canonical_dest_path).resolve():
                    shutil.copy2(best_path, canonical_dest_path)
            except Exception as e:
                logger.warning("Failed to copy best candidate to canonical path: %s", e)

    return best_idx, candidates_list


class WorkerConfig:
    """Configuration for a worker process - simplified to one model per worker"""

    def __init__(
        self,
        worker_id: str,
        gpu_id: Optional[int],
        model_config: Dict[str, Any],
        gpu_ids: Optional[List[int]] = None,
        resource_plan: Optional[Dict[str, Any]] = None,
    ):
        self.worker_id = worker_id
        self.gpu_id = gpu_id
        self.gpu_ids = list(gpu_ids if gpu_ids is not None else ([] if gpu_id is None else [gpu_id]))
        self.resource_plan = dict(resource_plan or {})
        self.model_config = model_config


class WorkerMessage:
    """Message types for worker communication"""

    class Type:
        PROCESS_JOB = "process_job"
        LOAD_MODEL = "load_model"
        UNLOAD_MODEL = "unload_model"
        GET_STATUS = "get_status"
        SHUTDOWN = "shutdown"
        HEALTH_CHECK = "health_check"

    def __init__(self, msg_type: str, data: Any = None, msg_id: Optional[str] = None):
        self.type = msg_type
        self.data = data
        self.msg_id = msg_id or str(uuid.uuid4())
        self.timestamp = time.time()


class WorkerResponse:
    """Response from worker process"""

    def __init__(
        self, msg_id: str, success: bool, data: Any = None, error: Optional[str] = None
    ):
        self.msg_id = msg_id
        self.success = success
        self.data = data
        self.error = error
        self.timestamp = time.time()


def _extract_job_status(job: Any) -> Optional[str]:
    """Safely extract lowercase status string from either a JobRequest or a Redis job dict."""
    if job is None:
        return None
    if isinstance(job, dict):
        status_val = job.get("status")
    else:
        status_val = getattr(job, "status", None)
    if status_val is None:
        return None
    if hasattr(status_val, "value"):
        return str(status_val.value).lower()
    return str(status_val).lower()


def model_worker_process(
    worker_config: WorkerConfig,
    job_queue: mp.Queue,
    response_queue: mp.Queue,
    control_queue: mp.Queue,
    control_response_queue: mp.Queue,
):
    """
    Main worker process function that handles model loading and job processing.

    This function runs in a separate process and manages models on a specific GPU.
    """
    worker_id = worker_config.worker_id
    gpu_id = worker_config.gpu_id
    gpu_ids = list(worker_config.gpu_ids)
    cpu_only = (worker_config.resource_plan or {}).get("kind") == "cpu"
    device_label = "CPU" if cpu_only else f"GPU {gpu_id}"
    # Clear stale __pycache__ so worker always loads latest adapter code
    # (prevents old .pyc from being used after a code update without full restart)
    import os
    import shutil as _shutil
    from pathlib import Path as _Path
    _repo_root = _Path(__file__).resolve().parents[3]
    for _cache_dir in _repo_root.glob("backend/**/__pycache__"):
        try:
            _shutil.rmtree(_cache_dir)
        except Exception:
            pass
    if cpu_only:
        # Dedicated worker process: hide CUDA before any runtime code can initialize it.
        os.environ["CUDA_VISIBLE_DEVICES"] = ""

    try:
        # Re-initialize logging in spawned worker process so logs are routed to logs/*.log files
        from core.config import get_settings, setup_logging
        worker_settings = get_settings()
        setup_logging(worker_settings.logging)

        # Apply runtime compatibility patches (SDPA hardware fallback, dinov3, gated repos, numba)
        try:
            from core.utils.runtime_compat import get_backend_torchvision_fix
            get_backend_torchvision_fix().apply_fix()
        except Exception as fix_err:
            logger.warning("Worker %s compatibility fix warning: %s", worker_id, fix_err)

        # Set up process environment
        logger.info(f"Starting worker process {worker_id} on {device_label}")
        # At the very beginning we try to login huggingface for the download of some special models
        from huggingface_hub import InferenceClient, login

        hf_token = os.getenv("HUGGINGFACE_TOKEN") or os.getenv("HF_TOKEN")
        if hf_token is not None:
            try:
                login(token=hf_token, add_to_git_credential=False)
                logger.info("Login to huggingface successfully.")
            except Exception as e:
                logger.warning("Failed to login to huggingface, possibly invalid token!")

        # Set primary CUDA device; multi-GPU adapters dispatch modules across worker_config.gpu_ids.
        if not cpu_only and gpu_id is not None and torch.cuda.is_available():
            torch.cuda.set_device(gpu_id)
        worker_threads = int((worker_config.resource_plan or {}).get("cpu_threads", 0))
        if worker_threads <= 1:
            worker_threads = os.cpu_count() or 8
        configure_cpu_runtime(worker_threads)
        if not cpu_only:
            # Enable TF32 and benchmark for Tensor Core acceleration.
            try:
                torch.backends.cuda.matmul.allow_tf32 = True
                torch.backends.cudnn.allow_tf32 = True
                torch.backends.cudnn.benchmark = True
            except Exception:
                pass
            # Warm up CUDA context only for GPU-backed resource plans.
            try:
                dummy = torch.zeros(1, device=f"cuda:{gpu_id}")
                del dummy
            except Exception:
                pass
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass

        # Initialize worker state - simplified for single model
        loaded_model: Optional[BaseModel] = None
        model_config = worker_config.model_config
        model_id = model_config["model_id"]
        processing_job: Optional[str] = None

        logger.info(f"Worker {worker_id} initialized for model '{model_id}' (feature: {model_config.get('feature_type')})")

        # Sanitize token env vars in worker process so invalid/empty tokens don't cause HTTP 401
        for token_key in ("GITHUB_TOKEN", "GH_TOKEN", "HF_TOKEN", "HUGGINGFACE_TOKEN"):
            if token_key in os.environ and not os.environ[token_key].strip():
                os.environ.pop(token_key, None)

        # Load model immediately upon worker creation
        try:
            logger.info(f"[MODEL LOAD START] Worker {worker_id} loading model '{model_id}' on {device_label} with config: {model_config.get('init_params', {})}")
            model = _create_model_from_config(model_config)
            success = model.load(gpu_id, resource_plan=worker_config.resource_plan)

            if success:
                loaded_model = model
                logger.info(f"[MODEL LOAD SUCCESS] ✓ Worker {worker_id} loaded model '{model_id}' on {device_label}")
                control_response_queue.put(WorkerResponse("init", True, {"model_id": model_id}))
            else:
                err_msg = f"Worker {worker_id} model.load on {device_label} returned False for model '{model_id}'"
                logger.error(f"[MODEL LOAD FAILED] ❌ {err_msg}")
                try:
                    control_response_queue.put(WorkerResponse("init", False, error=err_msg))
                    if hasattr(control_response_queue, "close"):
                        control_response_queue.close()
                    if hasattr(control_response_queue, "join_thread"):
                        control_response_queue.join_thread()
                except Exception:
                    pass
                time.sleep(0.5)
                return  # Exit worker if model loading fails
        except Exception as e:
            import traceback
            tb = traceback.format_exc()
            err_msg = f"FATAL ERROR loading model '{model_id}' in worker {worker_id}: {e}"
            logger.error(f"❌ {err_msg}\n{tb}")
            try:
                control_response_queue.put(WorkerResponse("init", False, error=err_msg))
                if hasattr(control_response_queue, "close"):
                    control_response_queue.close()
                if hasattr(control_response_queue, "join_thread"):
                    control_response_queue.join_thread()
            except Exception:
                pass
            time.sleep(0.5)
            return  # Exit worker if model loading fails

        # Main worker loop
        while True:
            try:
                # Check for control messages (non-blocking)
                try:
                    control_msg = control_queue.get_nowait()
                    response = _handle_control_message(
                        control_msg,
                        loaded_model,
                        model_config,
                        processing_job,
                        gpu_id,
                        worker_config.resource_plan,
                    )
                    control_response_queue.put(response)

                    # Check for shutdown
                    if control_msg.type == WorkerMessage.Type.SHUTDOWN:
                        break

                except queue.Empty:
                    pass

                # Check for job processing (blocking with timeout)
                try:
                    job_data = job_queue.get(timeout=0.1)
                    job_request, result_callback_id = job_data
                    logger.info(f"Worker {worker_id} received job {job_request.job_id}")

                    def _worker_progress_cb(stage: str, fraction: float, message: str) -> None:
                        try:
                            response_queue.put((
                                "__progress__",
                                {
                                    "job_id": job_request.job_id,
                                    "stage": stage,
                                    "progress": float(fraction),
                                    "message": message,
                                },
                            ))
                        except Exception:
                            pass

                    # Process job
                    result, loaded_model, processing_job = _process_job_in_worker(
                        job_request,
                        loaded_model,
                        model_config,
                        processing_job,
                        gpu_id,
                        worker_config.resource_plan,
                        progress_callback=_worker_progress_cb,
                    )
                    status_str = "SUCCESS" if result.get("success") else "FAILED"
                    logger.info(
                        f"Worker {worker_id} finished job {job_request.job_id} [status={status_str}]"
                    )

                    # Send result back
                    response_queue.put((result_callback_id, result))

                except queue.Empty:
                    continue

            except Exception as e:
                logger.error(f"Error in worker {worker_id}: {e}")
                time.sleep(0.1)

    except KeyboardInterrupt:
        logger.info(f"Worker {worker_id} received shutdown signal")
    except Exception as e:
        logger.error(f"Fatal error in worker {worker_id}: {e}")
    finally:
        # Cleanup
        try:
            if loaded_model and hasattr(loaded_model, "_unload_model"):
                # Synchronous unload for cleanup
                try:
                    logger.info(f"[MODEL UNLOAD START] Worker {worker_id} unloading model from {device_label}...")
                    loaded_model._unload_model()
                    logger.info(f"[MODEL UNLOAD SUCCESS] ✓ Worker {worker_id} unloaded model from {device_label}")
                except Exception as unl_err:
                    logger.warning(f"[GPU UNLOAD FAILED] Worker {worker_id} unload warning: {unl_err}")
            if not cpu_only and torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
        logger.info(f"Worker {worker_id} shutdown complete")


_worker_loop = model_worker_process


def _handle_control_message(
    msg: WorkerMessage,
    loaded_model: Optional[BaseModel],
    model_config: Dict[str, Any],
    processing_job: Optional[str],
    gpu_id: Optional[int],
    resource_plan: Optional[Dict[str, Any]] = None,
) -> WorkerResponse:
    """Handle control messages in worker process - simplified for single model"""
    try:
        model_id = model_config["model_id"]
        device_label = "CPU" if (resource_plan or {}).get("kind") == "cpu" else f"GPU {gpu_id}"

        if msg.type == WorkerMessage.Type.LOAD_MODEL:
            requested_model_id = msg.data["model_id"]
            if requested_model_id != model_id:
                return WorkerResponse(
                    msg.msg_id,
                    False,
                    error=f"Worker only supports model {model_id}, not {requested_model_id}",
                )

            if loaded_model is not None:
                return WorkerResponse(msg.msg_id, True, {"status": "already_loaded"})

            # Create and load model
            logger.info(f"[MODEL LOAD START] Worker loading model '{model_id}' on {device_label}...")
            model = _create_model_from_config(model_config)

            # Load synchronously (we're in a worker process)
            success = model.load(gpu_id, resource_plan=resource_plan)

            if success:
                loaded_model = model
                logger.info(f"[MODEL LOAD SUCCESS] ✓ Worker loaded model '{model_id}' on {device_label}")
                return WorkerResponse(msg.msg_id, True, {"status": "loaded"})
            else:
                logger.error(f"[MODEL LOAD FAILED] ❌ Failed to load model '{model_id}' on {device_label}")
                return WorkerResponse(msg.msg_id, False, error="Failed to load model")

        elif msg.type == WorkerMessage.Type.UNLOAD_MODEL:
            requested_model_id = msg.data["model_id"]
            if requested_model_id != model_id:
                return WorkerResponse(msg.msg_id, True, {"status": "not_our_model"})

            if loaded_model is None:
                return WorkerResponse(msg.msg_id, True, {"status": "not_loaded"})

            logger.info(f"[MODEL UNLOAD START] Worker unloading model '{model_id}' from {device_label}...")
            success = loaded_model.unload()

            if success:
                loaded_model = None
                logger.info(f"[MODEL UNLOAD SUCCESS] ✓ Worker unloaded model '{model_id}' from {device_label}")
                return WorkerResponse(msg.msg_id, True, {"status": "unloaded"})
            else:
                logger.error(f"[MODEL UNLOAD FAILED] ❌ Failed to unload model '{model_id}' from {device_label}")
                return WorkerResponse(msg.msg_id, False, error="Failed to unload model")

        elif msg.type == WorkerMessage.Type.GET_STATUS:
            status = {
                "gpu_id": gpu_id,
                "model_id": model_id,
                "loaded": loaded_model is not None,
                "processing": processing_job is not None,
                "model_status": loaded_model.get_info() if loaded_model else None,
            }
            return WorkerResponse(msg.msg_id, True, status)

        elif msg.type == WorkerMessage.Type.HEALTH_CHECK:
            return WorkerResponse(msg.msg_id, True, {"status": "healthy"})

        elif msg.type == WorkerMessage.Type.SHUTDOWN:
            return WorkerResponse(msg.msg_id, True, {"status": "shutting_down"})

        else:
            return WorkerResponse(
                msg.msg_id, False, error=f"Unknown message type: {msg.type}"
            )

    except Exception as e:
        logger.error(f"Error handling control message {msg.type}: {e}")
        return WorkerResponse(msg.msg_id, False, error=str(e))


def _reset_cuda_peak_memory_stats(resource_plan: Optional[Dict[str, Any]], fallback_gpu_id: Optional[int]) -> None:
    """Reset per-job CUDA memory peaks after model load and before inference."""
    if (resource_plan or {}).get("kind") == "cpu":
        return
    if torch is None or not torch.cuda.is_available():
        return
    gpu_ids = (resource_plan or {}).get("gpu_ids") or [fallback_gpu_id]
    for gpu_id in sorted({int(value) for value in gpu_ids if value is not None}):
        try:
            torch.cuda.reset_peak_memory_stats(gpu_id)
        except Exception:
            logger.debug("Could not reset CUDA peak stats for GPU %s", gpu_id, exc_info=True)

def _sha256_existing_file(path: Any) -> Optional[str]:
    """Hash a persisted source file without loading it into memory."""
    if not path:
        return None
    try:
        source = Path(path)
        if not source.is_file():
            return None
        digest = hashlib.sha256()
        with source.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        logger.debug("Could not hash generation provenance path %s", path, exc_info=True)
        return None


def _attach_raw_geometry_telemetry(
    result: Dict[str, Any],
    job_request: JobRequest,
    model_id: str,
    model_inputs: Dict[str, Any],
    model_config: Dict[str, Any],
    loaded_model: BaseModel,
    gpu_id: int,
    resource_plan: Optional[Dict[str, Any]] = None,
    inference_seconds: Optional[float] = None,
) -> None:
    """Attach common model/input/output provenance to every raw image geometry job."""
    if str(getattr(job_request, "feature", "") or "").lower().replace("-", "_") != "image_to_3d":
        return
    output_path = (
        result.get("output_mesh_path") or result.get("mesh_path")
        or result.get("output_path") or result.get("file_path")
    )
    if not output_path or not Path(output_path).is_file():
        return

    info = result.get("generation_info")
    if not isinstance(info, dict):
        info = {}
        result["generation_info"] = info

    request_inputs = job_request.inputs or {}
    input_image = model_inputs.get("image_path") or request_inputs.get("image_path")
    reference_image = request_inputs.get("reference_image_path") or input_image
    preprocessing_metadata = request_inputs.get("preprocessing_metadata")
    parameter_names = (
        "source_quality", "seed", "num_inference_steps", "num_steps", "guidance_scale",
        "cfg_scale", "pipeline_type", "max_num_tokens", "sparse_structure_sampler_params",
        "shape_slat_sampler_params", "tex_slat_sampler_params", "sampler_overrides", "ss_sampling_steps", "slat_sampling_steps",
        "octree_resolution", "octree_res", "grid_resolution", "flash_octree_depth",
        "dense_octree_depth", "hierarchical_octree_depth", "num_chunks",
        "input_processing", "do_refine", "expansion_weight", "init_type",
        "faces", "decimation_target", "simplify", "remesh", "low_vram", "low_vram_mode",
        "enable_flashvdm",
    )
    native_vertices = info.get("native_vertex_count", info.get("vertex_count"))
    native_faces = info.get("native_face_count", info.get("face_count"))
    if native_vertices is None or native_faces is None:
        try:
            import trimesh
            loaded = trimesh.load(str(output_path), process=False)
            if isinstance(loaded, trimesh.Scene):
                geometries = [
                    geometry for geometry in loaded.geometry.values()
                    if hasattr(geometry, "vertices") and hasattr(geometry, "faces")
                ]
                native_vertices = sum(len(geometry.vertices) for geometry in geometries)
                native_faces = sum(len(geometry.faces) for geometry in geometries)
            elif hasattr(loaded, "vertices") and hasattr(loaded, "faces"):
                native_vertices, native_faces = len(loaded.vertices), len(loaded.faces)
        except Exception:
            logger.debug("Could not read geometry statistics for %s", output_path, exc_info=True)

    try:
        raw_bytes = Path(output_path).stat().st_size
    except OSError:
        return
    scheduled_gpus = (resource_plan or {}).get("gpu_ids") or [gpu_id]
    gpu_details = []
    if torch is not None and torch.cuda.is_available():
        for device_id in sorted({int(value) for value in scheduled_gpus if value is not None}):
            try:
                props = torch.cuda.get_device_properties(device_id)
                gpu_details.append({
                    "id": device_id,
                    "name": str(getattr(props, "name", f"GPU {device_id}")),
                    "total_vram_bytes": int(getattr(props, "total_memory", 0)),
                    "peak_allocated_vram_bytes": int(torch.cuda.max_memory_allocated(device_id)),
                    "peak_reserved_vram_bytes": int(torch.cuda.max_memory_reserved(device_id)),
                })
            except Exception:
                logger.debug("Could not collect CUDA telemetry for GPU %s", device_id, exc_info=True)

    def _image_dimensions(path: Any) -> Optional[List[int]]:
        if not path:
            return None
        try:
            from PIL import Image
            with Image.open(path) as image:
                return [int(image.width), int(image.height)]
        except Exception:
            return None

    resolution = info.get("effective_geometry_resolution")
    resolution_status = (
        info.get("effective_geometry_resolution_status")
        or info.get("resolution_status")
        or ("reported_by_adapter" if resolution is not None else
            "upstream adapter does not expose a scalar achieved resolution")
    )
    effective_parameters = {
        key: (dict(model_inputs[key]) if isinstance(model_inputs[key], dict) else model_inputs[key])
        for key in parameter_names if key in model_inputs
    }
    # Adapter-reported values represent the actual call, unlike stripped request overrides.
    for key in parameter_names:
        if key in info:
            effective_parameters[key] = info[key]
    if "num_inference_steps" not in effective_parameters and "steps" in info:
        effective_parameters["num_inference_steps"] = info["steps"]
    info["raw_geometry_telemetry"] = {
        "schema_version": 2,
        "model_id": model_id,
        "model_version": getattr(loaded_model, "version", None),
        "adapter_class": type(loaded_model).__name__,
        "checkpoint": str(getattr(loaded_model, "model_path", model_config.get("model_path", "unknown"))),
        "checkpoint_revision": (
            getattr(loaded_model, "revision", None)
            or getattr(loaded_model, "model_revision", None)
            or model_config.get("revision")
        ),
        "source_quality": info.get("source_quality", model_inputs.get("source_quality", "model_default")),
        "inference_runtime_seconds": round(float(inference_seconds), 4) if inference_seconds is not None else None,
        "input_image_sha256": _sha256_existing_file(input_image),
        "reference_image_sha256": _sha256_existing_file(reference_image),
        "input_image_size": _image_dimensions(input_image),
        "reference_image_size": _image_dimensions(reference_image),
        "preprocessing": {
            "artifact_id": request_inputs.get("preprocessing_artifact_id"),
            "enabled": bool(request_inputs.get("enhancement_enabled", False)),
            "metadata": preprocessing_metadata if isinstance(preprocessing_metadata, dict) else None,
        },
        "effective_parameters": effective_parameters,
        "scheduler_gpu_ids": list(scheduled_gpus),
        "primary_gpu_id": int(gpu_id),
        "model_device": str(getattr(loaded_model, "device", None) or "adapter_reported_device"),
        "gpu_telemetry": gpu_details,
        "reported_inference_dtype": str(
            getattr(loaded_model, "dtype", None)
            or info.get("inference_dtype")
            or "not_exposed_by_adapter"
        ),
        "raw_mesh_path": str(output_path),
        "raw_mesh_bytes": raw_bytes,
        "raw_mesh_sha256": _sha256_existing_file(output_path),
        "native_vertex_count": native_vertices,
        "native_face_count": native_faces,
        "requested_geometry_resolution": info.get("requested_geometry_resolution"),
        "geometry_extraction_grid_resolution": info.get("geometry_extraction_grid_resolution"),
        "effective_geometry_resolution": resolution,
        "effective_geometry_resolution_status": resolution_status,
        "geometry_resolution_limited": bool(info.get("geometry_resolution_limited", False)),
        "geometry_resolution_limit_reason": info.get("geometry_resolution_limit_reason"),
        "geometry_quality_warning": info.get("geometry_quality_warning"),
        "geometry_resolution_source": info.get("geometry_resolution_source"),
        "voxel_size": info.get("voxel_size"),
        "geometry_extractor": info.get("geometry_extractor"),
        "mesh_operations": info.get("mesh_operations", []),
    }


def _process_job_in_worker(
    job_request: JobRequest,
    loaded_model: Optional[BaseModel],
    model_config: Dict[str, Any],
    processing_job: Optional[str],
    gpu_id: Optional[int],
    resource_plan: Optional[Dict[str, Any]] = None,
    progress_callback: Optional[Callable[[str, float, str], None]] = None,
) -> Tuple[Dict[str, Any], Optional[BaseModel], Optional[str]]:
    """Process a job in the worker process - simplified for single model"""
    try:
        job_id = job_request.job_id
        model_id = model_config["model_id"]
        cpu_only = (resource_plan or {}).get("kind") == "cpu"

        # Check if this worker can handle the requested feature
        if model_config.get("feature_type") != job_request.feature:
            return (
                {
                    "success": False,
                    "error": f"Worker model {model_id} handles {model_config.get('feature_type')}, not {job_request.feature}",
                    "job_id": job_id,
                },
                loaded_model,
                processing_job,
            )

        # Check if worker is busy
        if processing_job is not None:
            return (
                {
                    "success": False,
                    "error": f"Worker is busy processing job {processing_job}",
                    "job_id": job_id,
                },
                loaded_model,
                processing_job,
            )
        try:
            job_request.inputs = validate_model_parameter_inputs(
                job_request.inputs or {},
                model_config.get("parameters") or {},
                model_id,
            )
        except ValueError as exc:
            return (
                {
                    "success": False,
                    "error": f"VALIDATION_FAILED: Invalid parameters for model '{model_id}': {exc}",
                    "code": "VALIDATION_FAILED",
                    "job_id": job_id,
                },
                loaded_model,
                processing_job,
            )

        # Load model if not already loaded
        if loaded_model is None:
            model = _create_model_from_config(model_config)
            success = model.load(gpu_id, resource_plan=resource_plan)

            if not success:
                return (
                    {
                        "success": False,
                        "error": f"Failed to load model {model_id}",
                        "job_id": job_id,
                    },
                    loaded_model,
                    processing_job,
                )

            loaded_model = model

        # Mark as processing
        processing_job = job_id
        start_time = time.time()
        logger.info(f"[GENERATION START] job_id={job_id} model={model_id} feature={job_request.feature}")

        # Configure CPU runtime if job request specifies threads override
        req_threads = int((job_request.inputs or {}).get("cpu_threads") or 0)
        if req_threads > 0:
            configure_cpu_runtime(req_threads)

        # Section 26: Exact runtime parameter logging
        request_inputs = job_request.inputs or {}
        model_inputs = _build_model_inference_inputs(
            request_inputs,
            model_default_params=model_config.get("default_parameters"),
            adapter_owned_inference_profile=bool(
                (model_config.get("capabilities") or {}).get("adapter_owned_inference_profile", False)
            ),
        )
        workspace_id = request_inputs.get("workspace_id") or job_request.metadata.get("workspace_id")
        operation_id = request_inputs.get("operation_id") or job_request.metadata.get("operation_id") or job_request.job_id
        operation_type = (
            request_inputs.get("operation_type")
            or job_request.metadata.get("operation_type")
            or _FEATURE_TO_OP_TYPE.get(job_request.feature)
        )
        if workspace_id:
            model_inputs["workspace_id"] = str(workspace_id)
        if operation_id:
            model_inputs["operation_id"] = str(operation_id)
        if operation_type:
            model_inputs["operation_type"] = str(operation_type)

        # Effective seed plan
        seeds_cfg = {"max_candidates": 4, "base_seed": 42891, "seed_step": 1, "early_stop_score": 0.85}
        seed_plan = _resolve_seed_plan(
            request_inputs,
            model_inputs,
            seeds_cfg=seeds_cfg,
        )
        total_seeds_to_run = int(seed_plan["candidate_count"])
        base_seed = int(seed_plan["base_seed"])
        seed_step = int(seed_plan["seed_step"])
        early_stop_score = float(seeds_cfg["early_stop_score"])
        seed_schedule = list(seed_plan["seed_schedule"])
        if "seed" not in model_inputs or model_inputs["seed"] is None:
            model_inputs["seed"] = base_seed

        # Some upstream pipelines (including SF3D run_image) expose no seed
        # control. Do not waste GPU time generating duplicate "seed" candidates.
        if getattr(loaded_model, "supports_seed_variants", True) is False and total_seeds_to_run > 1:
            seed_schedule = seed_schedule[:1] or [base_seed]
            seed_plan = {
                **seed_plan,
                "candidate_count": 1,
                "planned_candidate_count": 1,
                "auto_seeds_enabled": False,
                "auto_candidates": False,
                "seed_schedule": seed_schedule,
            }
            total_seeds_to_run = 1
            logger.info(
                "[SEED PLAN] model=%s does not support seed variants; running one candidate",
                model_id,
            )

        actual_device = (
            "cpu" if cpu_only else str(
                getattr(loaded_model, "device", None)
                or (f"cuda:{gpu_id}" if torch.cuda.is_available() else "cpu")
            )
        )
        raw_target_poly = request_inputs.get("native_target_polycount") or request_inputs.get("target_polycount")
        target_poly = int(raw_target_poly) if raw_target_poly is not None and str(raw_target_poly).isdigit() else 0
        tex_res = request_inputs.get("texture_resolution") or model_inputs.get("texture_resolution")
        tex_res = int(tex_res) if tex_res else None
        is_feedforward = "stable_fast_3d" in str(model_id).lower() or "triposg" in str(model_id).lower()

        runtime_log = {
            "model": model_id,
            "model_version": getattr(loaded_model, "version", "1.0"),
            "checkpoint": getattr(loaded_model, "model_path", model_config.get("model_path", "unknown")),
            "device": actual_device,
            "seed": seed_schedule[0] if seed_schedule else base_seed,
            "candidate_count": total_seeds_to_run,
            "target_polycount": target_poly if target_poly > 0 else "native",
        }
        if tex_res:
            runtime_log["texture_resolution"] = tex_res
        if is_feedforward:
            runtime_log["architecture"] = "feed_forward_single_pass"
        else:
            steps_val = model_inputs.get("num_inference_steps") or model_inputs.get("num_steps")
            cfg_val = model_inputs.get("guidance_scale") or model_inputs.get("cfg_scale")
            if steps_val is not None:
                runtime_log["inference_steps"] = steps_val
            if cfg_val is not None:
                runtime_log["guidance_scale"] = cfg_val

        logger.info(f"[RUNTIME PARAMETERS] job_id={job_id} params={json.dumps(runtime_log, default=str)}")
        logger.info(
            "[SEED PLAN] job_id=%s candidates=%s seeds=%s",
            job_id,
            total_seeds_to_run,
            seed_schedule,
        )

        # Format a clean, human-readable start box with REAL runtime values
        input_desc = "None"
        if request_inputs.get("text_prompt"):
            input_desc = f"Text: \"{request_inputs.get('text_prompt')}\""
        elif request_inputs.get("image_path") or request_inputs.get("image"):
            input_path = str(request_inputs.get("image_path") or request_inputs.get("image"))
            img_sz = ""
            if os.path.isfile(input_path):
                img_sz = f" ({format_bytes(os.path.getsize(input_path))})"
            input_desc = f"Image: {input_path}{img_sz}"

        box_rows = [
            ("Job ID", job_id),
            ("Model ID", f"{model_id} (v{runtime_log['model_version']})"),
            ("Feature Type", job_request.feature),
            ("Device", "CPU-only (GPU intentionally unused)" if cpu_only else f"{actual_device} ({get_gpu_memory_summary(gpu_id)})"),
            ("Input Source", input_desc),
        ]
        if is_feedforward:
            box_rows.append(("Architecture", "Feed-forward Neural Reconstruction (Single-pass)"))
        else:
            steps_val = runtime_log.get("inference_steps")
            cfg_val = runtime_log.get("guidance_scale")
            if steps_val is not None or cfg_val is not None:
                box_rows.append(("Sampling Steps / CFG", f"Steps={steps_val or 'adapter-default'} | CFG={cfg_val or 'adapter-default'}"))

        if target_poly > 0:
            box_rows.append(("Target Polycount", f"{target_poly:,} faces"))
        else:
            box_rows.append(("Target Polycount", "Native / Raw (no decimation)"))

        if tex_res:
            box_rows.append(("Texture Resolution", f"{tex_res}x{tex_res}"))

        box_rows.append(("Candidates", str(total_seeds_to_run)))
        box_rows.append(("Seed" if len(seed_schedule) <= 1 else "Seeds", ", ".join(str(seed) for seed in seed_schedule)))

        logger.info(
            "\n" + format_box(
                "GENERATION: INFERENCE START",
                box_rows,
            )
        )

        # Reset after model load so these peaks cover this inference call, not model initialization.
        _reset_cuda_peak_memory_stats(resource_plan, gpu_id)
        inference_start_time = time.time()

        _inject_default_parameters(model_inputs, model_config.get("default_parameters"))

        if total_seeds_to_run > 1:
            candidates_list = []
            candidate_results = []
            canonical_output_path = None
            for c_idx in range(total_seeds_to_run):
                c_seed = base_seed + (c_idx * seed_step)
                c_inputs = dict(model_inputs)
                c_inputs["seed"] = c_seed
                logger.info(f"[CANDIDATE GENERATION] Running candidate {c_idx + 1}/{total_seeds_to_run} with seed {c_seed}")
                c_res = loaded_model.process(c_inputs)
                if not isinstance(c_res, dict) or not c_res.get("success", True):
                    continue
                c_mesh = (
                    c_res.get("output_mesh_path")
                    or c_res.get("mesh_path")
                    or c_res.get("output_path")
                    or c_res.get("file_path")
                )
                if c_mesh and os.path.isfile(str(c_mesh)):
                    c_path = Path(c_mesh)
                    if canonical_output_path is None:
                        canonical_output_path = str(c_path)
                    cand_dest = c_path.parent / f"{c_path.stem}_cand_{c_idx}{c_path.suffix}"
                    try:
                        shutil.copy2(c_path, cand_dest)
                        saved_path = str(cand_dest)
                    except Exception:
                        saved_path = str(c_mesh)
                    cand_record = {
                        "candidate_id": c_idx,
                        "seed": c_seed,
                        "mesh_path": saved_path,
                        "selected": False,
                    }
                    candidates_list.append(cand_record)
                    candidate_results.append(c_res)
                    cand_record["score"] = 1.0
                    cand_record["metrics"] = {}

            best_idx, candidates_list = _score_and_select(
                candidates_list,
                canonical_dest_path=canonical_output_path,
                early_stop_threshold=early_stop_score,
            )
            result = candidate_results[best_idx] if candidate_results else loaded_model.process(model_inputs)
            if candidate_results and isinstance(result, dict):
                operation_output_dirs = []
                for candidate_result in candidate_results:
                    if not isinstance(candidate_result, dict):
                        continue
                    candidate_dirs = candidate_result.pop("_temporary_output_dirs", [])
                    if isinstance(candidate_dirs, (str, Path)):
                        candidate_dirs = [candidate_dirs]
                    operation_output_dirs.extend(str(path) for path in candidate_dirs)
                    legacy_dir = candidate_result.pop("_temporary_output_dir", None)
                    if legacy_dir:
                        operation_output_dirs.append(str(legacy_dir))
                if operation_output_dirs:
                    result["_temporary_output_dirs"] = list(dict.fromkeys(operation_output_dirs))
            if candidates_list:
                result["candidates"] = candidates_list
                result["seed_scores"] = [c.get("score", 0.0) for c in candidates_list]
                result["selected_candidate_id"] = best_idx
                if seed_plan["auto_candidates"]:
                    for i, c in enumerate(candidates_list):
                        if i != best_idx and c.get("mesh_path") and os.path.isfile(c["mesh_path"]):
                            try:
                                os.remove(c["mesh_path"])
                            except Exception:
                                pass
        else:
            result = loaded_model.process(model_inputs, progress_callback=progress_callback)

        effective_info = result.get("generation_info") if isinstance(result, dict) else None
        if isinstance(effective_info, dict):
            filtered_params = {
                k: v for k, v in effective_info.items()
                if v is not None and not (isinstance(v, (str, list, dict)) and len(v) == 0)
            }
            if "faces" not in filtered_params and isinstance(result.get("mesh_info"), dict):
                filtered_params.update(result["mesh_info"])
            logger.info(
                "[EFFECTIVE PARAMETERS] job_id=%s model=%s params=%s",
                job_id,
                model_id,
                json.dumps(filtered_params, default=str),
            )

        inference_seconds = time.time() - inference_start_time
        if isinstance(result, dict) and result.get("success", True):
            try:
                _attach_raw_geometry_telemetry(
                    result,
                    job_request,
                    model_id,
                    model_inputs,
                    model_config,
                    loaded_model,
                    gpu_id,
                    resource_plan,
                    inference_seconds,
                )
            except Exception:
                # Provenance must never convert a successful model inference into a failed job.
                logger.warning("Could not attach geometry telemetry for %s", job_id, exc_info=True)

        if isinstance(result, dict) and result.get("success") is False:
            elapsed = time.time() - start_time
            err_msg = result.get("error", "Model inference returned failure")
            logger.error(f"[GENERATION FAILED] job_id={job_id} model={model_id} elapsed={elapsed:.2f}s error={err_msg}")
            logger.info(
                "\n" + format_box(
                    "GENERATION: INFERENCE FAILED",
                    [
                        ("Job ID", job_id),
                        ("Model ID", model_id),
                        ("Elapsed Time", f"{elapsed:.2f}s"),
                        ("Error Details", err_msg),
                        ("GPU Memory State", "CPU-only (GPU intentionally unused)" if cpu_only else get_gpu_memory_summary(gpu_id)),
                    ],
                )
            )
            if auto_unload_after_job_enabled():
                try:
                    logger.info(
                        f"[MODEL UNLOAD QUEUED] job_id={job_id} model={model_id} reason=AUTO_UNLOAD_AFTER_JOB"
                    )
                    loaded_model.unload()
                    loaded_model = None
                except Exception as unload_err:
                    logger.error(
                        f"[GPU UNLOAD FAILED] job_id={job_id} model={model_id}: {unload_err}",
                        exc_info=True,
                    )
            return (
                {
                    "success": False,
                    "error": err_msg,
                    "result": result,
                    "job_id": job_id,
                    "model_id": model_id,
                },
                loaded_model,
                None,
            )

        elapsed = time.time() - start_time
        logger.info(f"[GENERATION SUCCESS] job_id={job_id} model={model_id} elapsed={elapsed:.2f}s")

        # Dynamically determine real output mesh / multiview statistics from output on disk
        out_mesh = (
            result.get("output_mesh_path")
            or result.get("mesh_path")
            or result.get("output_path")
            or result.get("file_path")
        )
        real_output_details = "N/A"
        if out_mesh and os.path.isfile(str(out_mesh)):
            fsize = format_bytes(os.path.getsize(str(out_mesh)))
            try:
                import trimesh
                m_peek = trimesh.load(str(out_mesh), process=False)
                if hasattr(m_peek, "faces") and len(m_peek.faces) > 0:
                    real_output_details = f"{len(m_peek.faces):,} faces | {len(m_peek.vertices):,} vertices ({fsize})"
                elif hasattr(m_peek, "geometry") and m_peek.geometry:
                    tot_f = sum(len(g.faces) for g in m_peek.geometry.values() if hasattr(g, "faces"))
                    tot_v = sum(len(g.vertices) for g in m_peek.geometry.values() if hasattr(g, "vertices"))
                    real_output_details = f"{tot_f:,} faces | {tot_v:,} vertices ({fsize})"
                else:
                    real_output_details = f"File size: {fsize}"
            except Exception:
                real_output_details = f"File size: {fsize}"
        elif result.get("multiview_images") or result.get("views"):
            views = result.get("multiview_images") or result.get("views") or []
            real_output_details = f"{len(views)} generated view images"

        logger.info(
            "\n" + format_box(
                "GENERATION: INFERENCE SUCCESS",
                [
                    ("Job ID", job_id),
                    ("Model ID", model_id),
                    ("Elapsed Time", f"{elapsed:.2f}s"),
                    ("Output Artifact", str(out_mesh) if out_mesh else "In-memory result"),
                    ("Artifact Details", real_output_details),
                    ("GPU Memory State", "CPU-only (GPU intentionally unused)" if cpu_only else get_gpu_memory_summary(gpu_id)),
                ],
            )
        )

        if auto_unload_after_job_enabled():
            try:
                logger.info(
                    f"[MODEL UNLOAD QUEUED] job_id={job_id} model={model_id} reason=AUTO_UNLOAD_AFTER_JOB"
                )
                loaded_model.unload()
                loaded_model = None
            except Exception as unload_err:
                logger.error(
                    f"[GPU UNLOAD FAILED] job_id={job_id} model={model_id}: {unload_err}",
                    exc_info=True,
                )

        return (
            {
                "success": True,
                "result": result,
                "job_id": job_id,
                "model_id": model_id,
            },
            loaded_model,
            None,
        )  # Clear processing_job

    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        logger.error(f"[GENERATION FAILED] job_id={job_request.job_id} model={model_config.get('model_id')}: {e}\n{tb}")
        logger.info(
            "\n" + format_box(
                "GENERATION: INFERENCE FAILED",
                [
                    ("Job ID", job_request.job_id),
                    ("Model ID", model_config.get("model_id")),
                    ("Error Type", type(e).__name__),
                    ("Error Details", str(e)),
                ],
            )
        )
        if loaded_model is not None and auto_unload_after_job_enabled():
            try:
                logger.info(
                    f"[GPU UNLOAD QUEUED] job_id={job_request.job_id} "
                    f"model={model_config.get('model_id')} reason=GENERATION_FAILED"
                )
                loaded_model.unload()
                loaded_model = None
            except Exception as unload_err:
                logger.error(
                    f"[GPU UNLOAD FAILED] job_id={job_request.job_id} "
                    f"model={model_config.get('model_id')}: {unload_err}",
                    exc_info=True,
                )
        return (
            {"success": False, "error": f"{str(e)}\n{tb}", "job_id": job_request.job_id},
            loaded_model,
            None,
        )  # Clear processing_job on error


def _create_model_from_config(config: Dict[str, Any]) -> BaseModel:
    """Create a model instance from configuration"""
    from .model_factory import create_model_from_config

    return create_model_from_config(config)


class MultiprocessModelScheduler:
    """
    Multiprocessing-based model scheduler that provides true parallelism with FIFO job submission.

    This scheduler spawns worker processes on-demand for each model, enabling concurrent job
    execution across multiple GPU workers while maintaining strict FIFO order for job submission.
    Jobs are dequeued and submitted in order, but multiple jobs execute in parallel on available
    workers, maximizing GPU utilization.

    IMPORTANT: This scheduler should be used with uvicorn --workers 1 to avoid
    multiple scheduler instances. For multi-worker deployments, use external
    job queue systems like Redis/Celery.
    """

    _instance = None
    _initialized = False

    def __new__(cls, *args, **kwargs):
        if cls._instance is None:
            cls._instance = super(MultiprocessModelScheduler, cls).__new__(cls)
        return cls._instance

    def __init__(
        self,
        gpu_monitor: Optional[GPUMonitor] = None,
        job_queue: Optional[JobQueue] = None,
        database_url: Optional[str] = None,
        enable_processing: bool = True,  # NEW: Allow disabling job processing
    ):
        # Prevent multiple initialization
        if self._initialized:
            return

        # Set multiprocessing start method for CUDA safety
        if mp.get_start_method(allow_none=True) != "spawn":
            mp.set_start_method("spawn", force=True)

        self.gpu_monitor = gpu_monitor or GPUMonitor(tracking_mode=True)
        self.resource_planner = ResourcePlanner(self.gpu_monitor)
        self.job_queue = job_queue or JobQueue(
            database_url=database_url,
            max_size=1000,
            max_completed_jobs=1000,
            # Keep legacy parameters for backward compatibility
            persistence_file="data/job_queue_state.json",
            persistence_interval=30,
        )
        self.enable_processing = enable_processing  # NEW: Control job processing

        # Worker management
        self.workers: Dict[str, mp.Process] = {}
        self.worker_configs: Dict[str, WorkerConfig] = {}
        self.worker_queues: Dict[str, mp.Queue] = {}
        self.worker_response_queues: Dict[str, mp.Queue] = {}
        self.worker_control_queues: Dict[str, mp.Queue] = {}
        self.worker_control_response_queues: Dict[str, mp.Queue] = {}
        self.worker_current_job: Dict[str, Optional[str]] = {}
        self.worker_current_callback: Dict[str, Optional[str]] = {}
        self.job_to_callback: Dict[str, str] = {}

        # Model management
        self.model_registry: Dict[str, Dict[str, Any]] = {}
        self.model_features: Dict[str, List[str]] = {}
        self.worker_assignments: Dict[
            str, List[str]
        ] = {}  # model_id -> list of worker_ids
        self.worker_status: Dict[str, bool] = {}  # worker_id -> is_busy
        self.model_max_workers: Dict[str, int] = {}  # model_id -> max_workers
        self.worker_last_used: Dict[
            str, float
        ] = {}  # worker_id -> timestamp of last use
        self.model_selection_counter: Dict[str, int] = {}  # feature -> round-robin index
        self.idle_cleanup_interval: float = 30.0  # seconds to wait before considering cleanup, about 20 mins (30 seconds for debug)

        # Scheduler state
        self.running = False
        self._lifecycle_state = "stopped"
        self._background_tasks: set[asyncio.Task] = set()
        self.response_handler_thread: Optional[threading.Thread] = None
        self.pending_results: Dict[str, asyncio.Future] = {}
        self.result_lock = threading.Lock()
        self.main_event_loop: Optional[asyncio.AbstractEventLoop] = None
        self.last_worker_error: Dict[str, str] = {}
        # Backoff before the next VRAM placement attempt (monotonic deadline, 0 = none)
        self._vram_wait_until: float = 0.0
        self._cancel_requested_jobs: set[str] = set()
        self._active_postprocess_cancels: Dict[str, threading.Event] = {}

        # Per-worker locks to prevent race conditions between check-and-mark
        self.worker_locks: Dict[str, asyncio.Lock] = {}
        # Serializes worker busy/idle bookkeeping across the event loop and the
        # worker-response handler thread so check-then-mark cannot interleave.
        self.worker_bookkeeping_lock = threading.Lock()

        # Thread pool for async operations
        self.thread_executor = ThreadPoolExecutor(max_workers=4)

        # Job processing task
        self.job_processing_task: Optional[asyncio.Task] = None

        # Mark as initialized
        self._initialized = True

    def register_model(self, model_config: Dict[str, Any]):
        """
        Register a model configuration with the scheduler.

        Args:
            model_config: Dictionary containing model configuration:
                - model_id: Unique model identifier
                - feature_type: Type of feature this model handles
                - module: Python module path for the model class
                - class: Model class name
                - init_params: Parameters for model initialization
                - vram_requirement: VRAM requirement in MB
                - max_workers: Maximum number of workers for this model (default: 1)
        """
        model_id = model_config["model_id"]
        feature_type = model_config["feature_type"]
        capabilities = dict(model_config.get("capabilities") or {})
        cpu_only = capabilities.get("cpu_only") is True
        gpu_count = 1 if cpu_only else max(len(self.gpu_monitor.get_gpu_status()), 1)
        max_workers = model_config.get("max_workers", 1) if cpu_only else max(model_config.get("max_workers", 1), gpu_count)
        capabilities.setdefault("image_to_3d", feature_type.startswith("image_to_"))
        capabilities.setdefault("multiview", False)
        capabilities.setdefault("raw_mesh", feature_type == "image_to_3d")
        capabilities.setdefault("texture_generation", feature_type in {"image_mesh_painting", "text_mesh_painting"})
        capabilities.setdefault("native_pbr", False)
        capabilities.setdefault("high_fidelity_geometry", False)
        capabilities.setdefault("multi_gpu", False)
        capabilities.setdefault("multi_gpu_strategy", None)
        model_config["capabilities"] = capabilities

        self.model_registry[model_id] = model_config
        self.model_max_workers[model_id] = max_workers

        # Index by feature type
        if feature_type not in self.model_features:
            self.model_features[feature_type] = []
        self.model_features[feature_type].append(model_id)

        logger.info(
            f"Registered model: {model_id} for feature: {feature_type}, max_workers: {max_workers}"
        )

    def unregister_model(self, model_id: str):
        """Unregister a model from the scheduler"""
        if model_id in self.model_registry:
            config = self.model_registry[model_id]
            feature_type = config["feature_type"]

            # Remove from feature index
            if feature_type in self.model_features:
                if model_id in self.model_features[feature_type]:
                    self.model_features[feature_type].remove(model_id)
                if not self.model_features[feature_type]:
                    del self.model_features[feature_type]

            # Shutdown and remove workers for this model
            if model_id in self.worker_assignments:
                worker_ids = self.worker_assignments[model_id].copy()
                for worker_id in worker_ids:
                    asyncio.create_task(self._destroy_worker(worker_id))
                del self.worker_assignments[model_id]

            # Cleanup tracking
            if model_id in self.model_max_workers:
                del self.model_max_workers[model_id]

            del self.model_registry[model_id]
            logger.info(f"Unregistered model: {model_id}")

    async def schedule_job(self, job_request: JobRequest) -> str:
        """Schedule a new job for processing"""
        self._register_temporary_input_dirs(job_request)
        try:
            if str(job_request.metadata.get("postprocess_mode") or "").lower() == "manual_mesh_tool":
                source_path = Path(str(job_request.inputs.get("mesh_path") or ""))
                if source_path.is_file():
                    from core.utils.artifact_utils import sha256_file

                    job_request.metadata.setdefault("source_sha256", sha256_file(source_path))
        except Exception:
            self._cleanup_temporary_inputs(job_request)
            raise

        # Validate that we have models for this feature
        if job_request.feature not in self.model_features:
            self._cleanup_temporary_inputs(job_request)
            raise Exception(
                f"No models available for feature: {job_request.feature}. Available features: {list(self.model_features.keys())}"
            )

        # Idempotent reuse: a failed/interrupted generation for the same
        # image+model resumes under its existing job id; a fresh successful
        # job (completed) or a different image/model gets a brand-new id.
        image_file_id = job_request.inputs.get("image_file_id")
        try:
            existing_job_id = await self.job_queue.existing_job_for_source(
                job_request.feature, image_file_id, job_request.model_preference
            )
        except Exception:
            self._cleanup_temporary_inputs(job_request)
            raise
        if existing_job_id:
            logger.info(
                "Reusing existing job id %s for feature=%s image_file_id=%s",
                existing_job_id,
                job_request.feature,
                image_file_id,
            )
            job_request = JobRequest(
                feature=job_request.feature,
                inputs=job_request.inputs,
                model_preference=job_request.model_preference,
                priority=job_request.priority,
                timeout_seconds=job_request.timeout_seconds,
                metadata=job_request.metadata,
                user_id=job_request.user_id,
                explicit_job_id=existing_job_id,
            )

        try:
            job_id = await self.job_queue.enqueue(job_request)
        except Exception:
            self._cleanup_temporary_inputs(job_request)
            raise
        logger.info(f"Scheduled job {job_id} for feature {job_request.feature}")

        # Job will be processed by the background job processing loop
        return job_id

    async def get_job_status(self, job_id: str) -> Optional[Dict]:
        """Get job status and results"""
        job = await self.job_queue.get_job(job_id)
        if job:
            if isinstance(job, dict):
                return job
            return job.to_dict()
        return None

    async def cancel_job(self, job_id: str) -> bool:
        """Stop the owning worker, or set cooperative cancel signal for active post-processing."""
        job = await self.job_queue.get_job(job_id)
        if job is None:
            return False
        status_str = _extract_job_status(job)
        if status_str == "cancelled":
            return True
        if status_str != "processing":
            cancelled = await self.job_queue.cancel_job(job_id)
            if cancelled:
                self._cleanup_temporary_inputs(job)
                self._mark_job_operation_cancelled(job)
            return cancelled

        stopped = await self._stop_worker_for_job(job_id, "cancelled by user")

        # Always signal post-processing cancellation, regardless of whether a worker was stopped.
        # Post-processing runs in the main process and may have started after the worker returned.
        self._cancel_requested_jobs.add(job_id)
        if job_id in self._active_postprocess_cancels:
            self._active_postprocess_cancels[job_id].set()
        if hasattr(self.job_queue, "request_cancel"):
            await self.job_queue.request_cancel(job_id)
        self._mark_job_operation_cancelled(job)

        # Cleanup any dead/stuck workers to reclaim GPU memory immediately
        try:
            await self._cleanup_dead_workers(run_once=True)
        except Exception as e_clean:
            logger.debug("Worker cleanup during cancel encountered error: %s", e_clean)

        if not stopped:
            logger.info("No live worker found for processing job %s; set cooperative cancel request", job_id)

        self._cleanup_temporary_inputs(job)
        return True

    def _mark_job_operation_cancelled(self, job: Any) -> None:
        """Keep SQLite operation state synchronized when a scheduler job is cancelled."""
        try:
            if isinstance(job, dict):
                meta = job.get("metadata") or {}
                inputs = job.get("inputs") or {}
            else:
                meta = getattr(job, "metadata", None) or {}
                inputs = getattr(job, "inputs", None) or {}
            op_id = meta.get("operation_id") or inputs.get("operation_id")
            ws_id = meta.get("workspace_id") or inputs.get("workspace_id")
            if ws_id and op_id:
                try:
                    from core.utils.file_utils import get_workspace_storage_manager

                    ws_dir = get_workspace_storage_manager().get_workspace_dir(str(ws_id))
                    for sub in ("collision", "bake"):
                        cand_stage = (ws_dir / sub / f".staging_{op_id}").resolve()
                        if cand_stage.is_dir() and cand_stage.is_relative_to(ws_dir):
                            import shutil as _shutil

                            _shutil.rmtree(cand_stage, ignore_errors=True)
                except Exception:
                    pass
            if not op_id:
                return
            from core.scheduler.database_manager import DatabaseManager
            from core.scheduler.database_models import ExecutionStatus

            _db = DatabaseManager()
            try:
                _op = _db.get_operation(op_id)
                if _op and _op.execution_status in {ExecutionStatus.QUEUED, ExecutionStatus.PROCESSING}:
                    _db.update_operation_execution_status(op_id, ExecutionStatus.CANCELLED, error="Cancelled by user")
            finally:
                _db.close()
        except Exception as exc:
            logger.debug("Unable to sync operation cancellation state: %s", exc)

    def _reconcile_orphan_collision_staging(self) -> None:
        """Clean interrupted collision staging/publish directories on scheduler startup."""
        try:
            import shutil as _shutil
            from core.utils.file_utils import get_workspace_storage_manager
            from core.scheduler.database_manager import DatabaseManager
            from core.scheduler.database_models import ExecutionStatus

            storage_root = get_workspace_storage_manager().storage_root
            if not storage_root.is_dir():
                return
            _db = DatabaseManager()
            try:
                for col_dir in storage_root.glob("*/collision"):
                    if col_dir.is_symlink() or not col_dir.is_dir():
                        continue
                    for entry in col_dir.iterdir():
                        if entry.is_symlink() or not entry.is_dir():
                            continue
                        if entry.name.startswith(".publish_"):
                            _shutil.rmtree(entry, ignore_errors=True)
                        elif entry.name.startswith(".staging_"):
                            op_id = entry.name[len(".staging_"):]
                            op = _db.get_operation(op_id) if op_id else None
                            if not op or op.execution_status not in {ExecutionStatus.QUEUED, ExecutionStatus.PROCESSING}:
                                _shutil.rmtree(entry, ignore_errors=True)
            finally:
                _db.close()
        except Exception as exc:
            logger.debug("Collision staging reconciliation skipped: %s", exc)

    async def reorder_queued_jobs(self, ordered_job_ids: List[str]) -> bool:
        """Reorder pending jobs in the queue without touching active processing jobs."""
        if hasattr(self.job_queue, "reorder_queued_jobs"):
            return await self.job_queue.reorder_queued_jobs(ordered_job_ids)
        return False

    async def start(self):
        """Start the scheduler - no workers created initially"""
        if self._lifecycle_state in ("starting", "running"):
            logger.warning("Scheduler is already starting or running")
            return

        self._lifecycle_state = "starting"
        self.running = True
        # Store reference to main event loop
        self.main_event_loop = asyncio.get_event_loop()
        
        if self.enable_processing:
            logger.info("Starting multiprocess model scheduler (on-demand mode)")

            # Start job queue persistence
            await self.job_queue.start_persistence()
            await self.job_queue.recover_processing_jobs()
            has_active_jobs = True
            try:
                active_jobs_found = False
                for status in (JobStatus.QUEUED, JobStatus.PROCESSING):
                    active_jobs = await self.job_queue.get_jobs_by_status(status)
                    if active_jobs:
                        active_jobs_found = True
                    for active_job in active_jobs:
                        self._register_temporary_input_dirs(active_job)
                queue_status = await self.job_queue.get_queue_status()
                has_active_jobs = (
                    active_jobs_found
                    or bool(
                        queue_status.get("queued_jobs", 0)
                        or queue_status.get("processing_jobs", 0)
                    )
                    or self._has_active_database_jobs()
                )
            except Exception as cleanup_state_error:
                logger.warning(
                    "Could not inspect active jobs before stale input cleanup; skipping cleanup: %s",
                    cleanup_state_error,
                    exc_info=True,
                )
            self._cleanup_stale_input_dirs(has_active_jobs=has_active_jobs)
            self._reconcile_orphan_collision_staging()

            # Start response handler thread
            self.response_handler_thread = threading.Thread(
                target=self._handle_worker_responses, daemon=True
            )
            self.response_handler_thread.start()

            # Start background job processing task
            self.job_processing_task = asyncio.create_task(self._job_processing_loop())

            # Start cleanup task for idle workers
            asyncio.create_task(self._cleanup_idle_workers())

            # Start cleanup task for dead workers
            asyncio.create_task(self._cleanup_dead_workers())

            # Start job queue cleanup task
            asyncio.create_task(self._job_queue_cleanup_loop())

            logger.info("Scheduler started - workers will be created on demand")
        else:
            logger.info("Scheduler started in queue-only mode (no job processing)")
        self._lifecycle_state = "running"

    async def stop(self):
        """Stop the scheduler and cleanup worker processes"""
        if self._lifecycle_state in ("stopping", "stopped"):
            return

        self._lifecycle_state = "stopping"
        self.running = False
        logger.info("Stopping multiprocess model scheduler")

        # Stop job processing task
        if self.job_processing_task:
            self.job_processing_task.cancel()
            try:
                await self.job_processing_task
            except asyncio.CancelledError:
                pass

        if self._background_tasks:
            pending = list(self._background_tasks)
            _, still_pending = await asyncio.wait(pending, timeout=10.0)
            for task in still_pending:
                task.cancel()
            if still_pending:
                await asyncio.gather(*still_pending, return_exceptions=True)
            self._background_tasks.clear()

        # Stop job queue persistence
        await self.job_queue.stop_persistence()

        # Send shutdown messages to all workers
        for worker_id in list(self.workers.keys()):
            try:
                await self._destroy_worker(worker_id)
            except Exception as e:
                logger.warning(f"Error shutting down worker {worker_id}: {e}")

        # Stop response handler thread
        if self.response_handler_thread:
            self.response_handler_thread.join(timeout=2.0)

        # Final cleanup
        self.workers.clear()
        self.worker_configs.clear()
        self.worker_queues.clear()
        self.worker_response_queues.clear()
        self.worker_control_queues.clear()
        self.worker_control_response_queues.clear()
        self.worker_current_job.clear()
        self.worker_current_callback.clear()
        self.job_to_callback.clear()
        self.worker_assignments.clear()
        self.worker_status.clear()
        self.worker_last_used.clear()
        self.model_selection_counter.clear()
        self.main_event_loop = None
        self._lifecycle_state = "stopped"

        logger.info("Multiprocess scheduler stopped")

    def validate_model_preference(self, model_id: str, feature: str) -> bool:
        """
        Validate that a model preference is valid for the given feature.

        Args:
            model_id: The preferred model ID
            feature: The feature type for the job

        Returns:
            True if the model exists and supports the feature, False otherwise
        """
        if not model_id:
            return True  # No preference is always valid

        # Check if model exists in registry
        if model_id not in self.model_registry:
            return False

        # Check if model supports the requested feature
        if feature not in self.model_features:
            return False

        return model_id in self.model_features[feature]

    def get_available_models(
        self, feature: Optional[str] = None
    ) -> Dict[str, List[str]]:
        """
        Get available models, optionally filtered by feature.

        Args:
            feature: Optional feature type to filter by

        Returns:
            Dictionary mapping feature types to lists of model IDs
        """
        if feature:
            return {feature: self.model_features.get(feature, [])}
        return dict(self.model_features)

    def get_loaded_models(self) -> List[str]:
        """
        Get list of model IDs currently loaded in active workers.

        Returns:
            List of model IDs that have at least one active worker process.
        """
        loaded: List[str] = []
        for model_id, worker_ids in list(self.worker_assignments.items()):
            if not self.workers and worker_ids:
                if model_id not in loaded:
                    loaded.append(model_id)
                continue
            alive = False
            for w_id in worker_ids:
                proc = self.workers.get(w_id)
                if proc is not None:
                    if hasattr(proc, "is_alive") and callable(proc.is_alive):
                        try:
                            if proc.is_alive():
                                alive = True
                                break
                        except Exception:
                            pass
                    else:
                        alive = True
                        break
            if alive and model_id not in loaded:
                loaded.append(model_id)

        for w_id, proc in list(self.workers.items()):
            alive = False
            if proc is not None:
                if hasattr(proc, "is_alive") and callable(proc.is_alive):
                    try:
                        alive = proc.is_alive()
                    except Exception:
                        alive = False
                else:
                    alive = True
            if alive:
                cfg = self.worker_configs.get(w_id)
                if cfg and getattr(cfg, "model_config", None):
                    m_id = cfg.model_config.get("model_id") or cfg.model_config.get("name")
                    if m_id and m_id not in loaded:
                        loaded.append(m_id)

        return loaded

    def _is_job_impossible(self, job_request: JobRequest) -> tuple[bool, str]:
        """
        Check if a job is impossible to process.

        Args:
            job_request: The job to check

        Returns:
            Tuple of (is_impossible, reason)
        """
        feature = job_request.feature

        # Check if any models support this feature
        if feature not in self.model_features:
            return True, f"No models available for feature: {feature}"

        # Check if job has been waiting too long (1 hour)
        if job_request.is_waiting_too_long():
            return True, "Job has been waiting for more than 1 hour"

        target_model_id = self._get_model_id_for_job(job_request)
        if target_model_id == "unknown" or target_model_id not in self.model_registry:
            return True, f"No compatible model available for feature: {feature}"

        model_config = self.model_registry[target_model_id]
        job_inputs = job_request.inputs or {}
        if self.resource_planner.model_is_impossible(model_config, job_inputs):
            caps = model_config.get("capabilities") or {}
            required_vram = self.resource_planner._get_vram_requirement(model_config, job_inputs)
            if caps.get("multi_gpu"):
                aggregate = sum(int(g.get("memory_total", 0)) for g in self.gpu_monitor.get_gpu_status())
                return True, f"VRAM requirement ({required_vram}MB) exceeds aggregate supported capacity ({aggregate}MB)"
            max_gpu = max((int(g.get("memory_total", 0)) for g in self.gpu_monitor.get_gpu_status()), default=0)
            return True, f"VRAM requirement ({required_vram}MB) exceeds maximum single-GPU capacity ({max_gpu}MB)"
        return False, ""

    async def get_system_status(self) -> Dict:
        """Get comprehensive system status"""
        gpu_status = self.gpu_monitor.get_gpu_status()
        queue_status = await self.job_queue.get_queue_status()

        # Get worker status
        async def read_worker_status(worker_id: str) -> tuple[str, Dict]:
            try:
                response = await self._send_control_message(
                    worker_id, WorkerMessage.Type.GET_STATUS, timeout=2.0
                )
                return worker_id, (
                    response.data if response.success else {"error": response.error}
                )
            except Exception as e:
                return worker_id, {"error": str(e)}

        worker_results = await asyncio.gather(
            *(read_worker_status(worker_id) for worker_id in self.workers),
            return_exceptions=False,
        )
        worker_status = dict(worker_results)

        return {
            "scheduler": {
                "type": "multiprocess_resource_aware",
                "running": self.running,
                "num_workers": len(self.workers),
                "loaded_models": self.get_loaded_models(),
                "processing_mode": "priority_fifo_with_resource_rotation",
            },
            "gpu": gpu_status,
            "resources": {
                "cpu_count": max(1, os.cpu_count() or 1),
                "cpu_threads_per_worker": max(1, (os.cpu_count() or 1) // max(1, len(self.workers))),
                "gpu_capacity": self.resource_planner.gpu_capacity_snapshot(),
            },
            "queue": queue_status,
            "workers": worker_status,
            "features": {
                feature: len(models) for feature, models in self.model_features.items()
            },
        }

    async def _process_external_cancellations(self) -> None:
        """Stop workers for cancellation requests issued through a shared queue."""
        get_requests = getattr(self.job_queue, "get_cancel_requests", None)
        clear_request = getattr(self.job_queue, "clear_cancel_request", None)
        if not callable(get_requests) or not callable(clear_request):
            return

        for job_id in await get_requests():
            try:
                self._cancel_requested_jobs.add(job_id)
                if job_id in self._active_postprocess_cancels:
                    self._active_postprocess_cancels[job_id].set()
                job = await self.job_queue.get_job(job_id)
                stopped = await self._stop_worker_for_job(job_id, "cancelled by user")
                if not stopped and job and _extract_job_status(job) == "queued":
                    await self.job_queue.cancel_job(job_id)
                if job:
                    self._mark_job_operation_cancelled(job)
                await clear_request(job_id)
            except Exception:
                logger.error(
                    "Failed to process external cancellation for %s",
                    job_id,
                    exc_info=True,
                )

    async def _job_processing_loop(self):
        """
        Background loop that processes jobs from the queue using JobQueue.dequeue().
        
        Jobs are dequeued in FIFO order and submitted to workers. The loop does not wait
        for job completion, allowing multiple jobs to execute concurrently on different workers.
        """
        logger.info("Starting job processing loop")

        while self.running:
            try:
                await self._process_external_cancellations()
                # Backoff after a VRAM rejection: skip dequeuing so the same blocked
                # job is not re-requeued in a tight loop.
                if time.monotonic() < self._vram_wait_until:
                    await asyncio.sleep(0.5)
                    continue
                # Try to get next job from queue
                job_request = await self.job_queue.dequeue()

                if job_request is None:
                    # No jobs available, wait a bit
                    await asyncio.sleep(0.5)
                    continue

                logger.info(f"Dequeued job {job_request.job_id} for processing")

                # Submit job to worker (non-blocking, result handled in separate task)
                await self._process_job_with_queue_integration(job_request)

            except Exception as e:
                if "MISCONF" in str(e):
                    logger.warning("Detected Redis MISCONF (bgsave failure). Disabling stop-writes-on-bgsave-error...")
                    try:
                        if hasattr(self.job_queue, "_ensure_writable"):
                            await self.job_queue._ensure_writable()
                        elif hasattr(self.job_queue, "redis") and self.job_queue.redis:
                            await self.job_queue.redis.config_set("stop-writes-on-bgsave-error", "no")
                    except Exception as cfg_err:
                        logger.error("Failed to recover Redis from MISCONF: %s", cfg_err)
                    await asyncio.sleep(1.0)
                    continue
                logger.error(f"Error in job processing loop: {e}")
                await asyncio.sleep(1.0)

        logger.info("Job processing loop stopped")

    async def _batch_slot_available(self, job_request: JobRequest) -> bool:
        """Honor a batch's max_parallel limit across single-worker and Redis queues."""
        batch_id = job_request.metadata.get("batch_id")
        max_parallel = job_request.metadata.get("batch_max_parallel")
        if not batch_id or not max_parallel:
            return True
        try:
            limit = max(1, int(max_parallel))
        except (TypeError, ValueError):
            return True
        processing = await self.job_queue.get_jobs_by_status(JobStatus.PROCESSING)
        active = sum(
            1
            for job in processing
            if job.metadata.get("batch_id") == batch_id
        )
        return active < limit

    async def _process_job_with_queue_integration(self, job_request: JobRequest):
        """Process a job with proper JobQueue integration - FIFO approach with concurrent execution"""
        try:
            worker_id = None  # Initialize to avoid UnboundLocalError on any code path
            if not await self._batch_slot_available(job_request):
                await self.job_queue.requeue_job(job_request.job_id, front=False)
                await asyncio.sleep(0.25)
                return

            # First check if job is impossible to process
            is_impossible, impossible_reason = self._is_job_impossible(job_request)
            if is_impossible:
                await self.job_queue.fail_job(job_request.job_id, impossible_reason)
                logger.error(
                    f"Job {job_request.job_id} is impossible: {impossible_reason}"
                )
                return

            # Try to find or create worker with suitable model
            worker_result = await self._find_or_create_worker_for_job(job_request)

            if worker_result == "NO_FEATURE":
                # No models available for this feature - fail immediately
                await self.job_queue.fail_job(
                    job_request.job_id,
                    f"No models available for feature: {job_request.feature}",
                )
                return
            elif worker_result == "MODEL_LOAD_FAILED":
                target_model = self._get_model_id_for_job(job_request)
                load_err = self.last_worker_error.pop(
                    target_model,
                    f"Model '{target_model}' worker startup/load failed",
                )
                # Explicit model selections are hard requirements. Automatic routes may
                # fall back to the next compatible retained model instead of failing the job.
                if _may_fallback_after_model_load_failure(
                    job_request.model_preference, job_request.metadata
                ):
                    feature_models = self.model_features.get(job_request.feature, [])
                    routing_inputs = dict(job_request.inputs or {})
                    routing_inputs["available_gpu_count"] = len(self.gpu_monitor.get_gpu_status())
                    ranked = ResourcePlanner.choose_model(
                        self.model_registry,
                        feature_models,
                        routing_inputs,
                        explicit_model=None,
                    )
                    plan_chain = (job_request.inputs or {}).get("fallback_chain") or ((job_request.inputs or {}).get("plan") or {}).get("fallback_chain", [])
                    candidates = [m for m in plan_chain if m in feature_models and m != target_model]
                    if ranked and ranked not in candidates and ranked != target_model:
                        candidates.append(ranked)
                    candidates.extend(
                        model_id for model_id in feature_models
                        if model_id != target_model and model_id not in candidates
                    )
                    for candidate in candidates:
                        if candidate is None:
                            continue
                        if self.resource_planner.model_is_impossible(self.model_registry[candidate], job_request.inputs or {}):
                            continue
                        job_request.model_preference = candidate
                        fallback_result = await self._find_or_create_worker_for_job(job_request)
                        if isinstance(fallback_result, str) and fallback_result not in {
                            "MODEL_LOAD_FAILED",
                            "NO_VRAM",
                            "WORKERS_BUSY",
                            "NO_FEATURE",
                        }:
                            logger.warning(
                                "Job %s fell back from model %s to retained model %s after load failure",
                                job_request.job_id,
                                target_model,
                                candidate,
                            )
                            worker_result = fallback_result
                            break
                    else:
                        worker_result = "MODEL_LOAD_FAILED"
                if worker_result == "MODEL_LOAD_FAILED":
                    logger.error(
                        f"Job {job_request.job_id} failed: model '{target_model}' could not be loaded: {load_err}"
                    )
                    await self.job_queue.fail_job(
                        job_request.job_id,
                        f"Model load failed: {load_err}",
                    )
                    return
                if worker_result == "NO_FEATURE":
                    await self.job_queue.fail_job(
                        job_request.job_id,
                        f"No models available for feature: {job_request.feature}",
                    )
                    return
                if worker_result in {"WORKERS_BUSY", "NO_VRAM"}:
                    if worker_result == "NO_VRAM":
                        self._vram_wait_until = time.monotonic() + 5.0
                    await self.job_queue.requeue_job(job_request.job_id, front=False)
                    await asyncio.sleep(2.0)
                    return
            elif worker_result in ["WORKERS_BUSY", "NO_VRAM"]:
                # Resources unavailable: rotate the blocked job so compatible jobs
                # behind it can run.
                logger.info(
                    f"Job {job_request.job_id} cannot be processed now ({worker_result}), rotating queue"
                )
                if worker_result == "NO_VRAM":
                    self._vram_wait_until = time.monotonic() + 5.0
                await self.job_queue.requeue_job(job_request.job_id, front=False)

                # Add a short delay to prevent busy waiting
                await asyncio.sleep(2.0)
                return
            elif isinstance(worker_result, str):
                # Got a worker ID - proceed with job processing
                self._vram_wait_until = 0.0
                worker_id = worker_result
            else:
                # Unexpected result
                await self.job_queue.fail_job(
                    job_request.job_id,
                    f"Unexpected error finding worker: {worker_result}",
                )
                return

            # Determine model ID for this job
            model_id = self._get_model_id_for_job(job_request)

            # Mark job as started in the queue
            await self.job_queue.mark_job_started(job_request.job_id, model_id)

            # Create future for result
            result_future = asyncio.Future()
            callback_id = str(uuid.uuid4())

            with self.result_lock:
                self.pending_results[callback_id] = result_future
                self.job_to_callback[job_request.job_id] = callback_id

            # Mark worker as busy and send job
            if worker_id is None:
                logger.error(f"Job {job_request.job_id}: worker_id is None, cannot proceed")
                await self.job_queue.fail_job(job_request.job_id, "Internal error: worker_id not assigned")
                return
            marked = await self._mark_worker_busy_async(worker_id, job_request.job_id, callback_id)
            if not marked:
                # Worker became busy between check and mark - requeue
                await self.job_queue.requeue_job(job_request.job_id, front=False)
                await asyncio.sleep(0.25)
                return
            job_data = (job_request, callback_id)
            self.worker_queues[worker_id].put(job_data)
            logger.info(f"Sent job {job_request.job_id} to worker {worker_id} (callback: {callback_id})")

            # Create a separate task to handle the result asynchronously
            # This allows the main loop to continue processing other jobs
            asyncio.create_task(
                self._handle_job_result(job_request, result_future)
            )
            logger.info(
                f"Job {job_request.job_id} submitted to worker, result will be handled asynchronously"
            )

        except Exception as e:
            logger.error(f"Error processing job {job_request.job_id}: {e}")

            # For transient errors, requeue the job; for non-transient errors, fail immediately
            error_msg = str(e).lower()
            if retry_transient_errors_enabled() and any(
                keyword in error_msg
                for keyword in ["timeout", "connection", "network", "temporarily"]
            ):
                # Transient error - put job back in queue
                logger.info(
                    f"Job {job_request.job_id} encountered transient error, requeuing: {str(e)}"
                )
                await self.job_queue.requeue_job(job_request.job_id)
                await asyncio.sleep(2.0)  # Brief delay before processing continues
            else:
                # Non-transient error - fail immediately
                await self.job_queue.fail_job(job_request.job_id, str(e))

    async def _watch_auto_rig(
        self,
        parent_job_id: str,
        child_job_id: str,
        base_result: Dict[str, Any],
    ) -> None:
        """Wait for the selected auto-rig model, persist its durable artifact, and finalize the parent job."""
        provider = str((base_result.get("rigging") or {}).get("provider") or "unresolved")
        try:
            if provider == "unresolved":
                raise RuntimeError(f"Auto-rig child {child_job_id} has no manifest-selected provider")
            while True:
                parent_job = await self.job_queue.get_job(parent_job_id)
                parent_status = _extract_job_status(parent_job)
                if parent_status in {"cancelled", "failed"}:
                    logger.info("Parent job %s is %s; cancelling auto-rig child %s", parent_job_id, parent_status, child_job_id)
                    await self.cancel_job(child_job_id)
                    return

                child = await self.job_queue.get_job(child_job_id)
                status = _extract_job_status(child)
                if status in {"completed", "failed", "cancelled"}:
                    break
                await asyncio.sleep(1.0)

            # Check parent job status before processing child results
            parent_job = await self.job_queue.get_job(parent_job_id)
            parent_status = _extract_job_status(parent_job)
            if parent_status in {"cancelled", "failed"}:
                logger.info("Parent job %s is %s; cleaning up child %s and exiting", parent_job_id, parent_status, child_job_id)
                child_result = (
                    child.get("result")
                    if isinstance(child, dict)
                    else getattr(child, "result", None)
                ) or {}
                child_path = child_result.get("output_mesh_path")
                if child_path and Path(child_path).is_file():
                    try:
                        Path(child_path).unlink()
                    except OSError:
                        pass
                return

            result = dict(base_result)
            child_result = (
                child.get("result")
                if isinstance(child, dict)
                else getattr(child, "result", None)
            ) or {}

            if status == "completed":
                child_path = child_result.get("output_mesh_path")
                child_fbx_path = child_result.get("output_fbx_path")
                if not child_path or not Path(child_path).is_file():
                    raise RuntimeError("Auto-rig model completed without a durable output_mesh_path")

                asset_root = Path(result["asset_root"]).resolve()
                storage_root = get_storage_base_dir().resolve()
                asset_root.relative_to(storage_root)

                rig_dir = asset_root / "rigging" / child_job_id
                rig_dir.mkdir(parents=True, exist_ok=True)
                # Derive rig output name from the source mesh (no hardcoded filename).
                source_glb = Path(child_path).resolve()
                source_glb.relative_to(asset_root)
                rig_path = rig_dir / source_glb.name
                if source_glb != rig_path.resolve():
                    shutil.copy2(source_glb, rig_path)

                rig_fbx_path = None
                if child_fbx_path:
                    source_fbx = Path(child_fbx_path).resolve()
                    if source_fbx.is_file() and source_fbx.stat().st_size > 0:
                        source_fbx.relative_to(asset_root)
                        rig_fbx_path = rig_dir / source_fbx.name
                        if source_fbx != rig_fbx_path.resolve():
                            shutil.copy2(source_fbx, rig_fbx_path)

                rig_url = (
                    f"/api/v1/system/jobs/{parent_job_id}/download"
                    f"?artifact_format=rigged"
                )
                result["output_fbx_path"] = str(rig_fbx_path) if rig_fbx_path else None
                result["rigging"] = {
                    "status": "completed",
                    "provider": provider,
                    "child_job_id": child_job_id,
                    "artifact_path": str(rig_path),
                    "artifact_url": rig_url,
                    "fbx_path": str(rig_fbx_path) if rig_fbx_path else None,
                    "fbx_status": "ready" if rig_fbx_path else "unavailable",
                    "bone_count": child_result.get("bone_count"),
                    "rig_info": child_result.get("rig_info"),
                }
                result["rigged_model_url"] = rig_url
                result["artifacts"] = {
                    **dict(result.get("artifacts") or {}),
                    "rigged": {
                        "status": "ready",
                        "url": rig_url,
                        "path": str(rig_path),
                        "format": "glb",
                        "required": False,
                    },
                    "rigged_fbx": {
                        "status": "ready" if rig_fbx_path else "unavailable",
                        "url": f"/api/v1/system/jobs/{parent_job_id}/download?artifact_format=fbx" if rig_fbx_path else None,
                        "path": str(rig_fbx_path) if rig_fbx_path else None,
                        "format": "fbx",
                        "required": False,
                    },
                }
                from core.utils.artifact_utils import register_asset_job_manifest

                # Resolve the source mesh path dynamically (no hardcoded "mesh.glb").
                _src_model = result.get("source_model_path")
                if not _src_model:
                    from core.utils.file_utils import get_workspace_storage_manager
                    _ws_mgr = get_workspace_storage_manager()
                    _ws_id = result.get("workspace_id") or ""
                    _dyn = _ws_mgr.find_artifact_in_workspace(
                        _ws_id, "generate", ".glb", stems=[_ws_id]
                    ) or _ws_mgr.find_artifact_in_workspace(
                        _ws_id, "generate", ".obj", stems=[_ws_id]
                    )
                    _src_model = str(_dyn) if _dyn else ""
                if _src_model:
                    mesh_path = Path(_src_model)
                else:
                    mesh_dir = asset_root / "mesh"
                    if mesh_dir.is_dir():
                        matches = sorted(
                            p for p in mesh_dir.iterdir()
                            if p.is_file() and not p.is_symlink()
                            and p.suffix.lower() in {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz"}
                        )
                        mesh_path = matches[0] if matches else None
                    else:
                        mesh_path = None
                if mesh_path:
                    manifest_artifacts = {
                        "rigged": {"path": str(rig_path), "format": "glb"},
                    }
                    if rig_fbx_path:
                        manifest_artifacts["fbx"] = {"path": str(rig_fbx_path), "format": "fbx"}
                    register_asset_job_manifest(
                        asset_root, parent_job_id, mesh_path, mesh_path, manifest_artifacts
                    )
            else:
                error = (
                    child.get("error")
                    if isinstance(child, dict)
                    else getattr(child, "error", None)
                )
                result["rigging"] = {
                    "status": "failed" if status == "failed" else "cancelled",
                    "provider": provider,
                    "child_job_id": child_job_id,
                    "error": error or f"Auto-rig child job ended with {status}",
                }
                result["production_status"] = "degraded"
                result["degraded_reasons"] = list(result.get("degraded_reasons", [])) + ["auto_rig_failed"]

            result["workflow_rig_job_id"] = child_job_id

            # Check parent job status again before calling complete_job
            parent_job = await self.job_queue.get_job(parent_job_id)
            if parent_job and _extract_job_status(parent_job) in {"cancelled", "failed"}:
                logger.info("Parent job %s is %s; skipping complete_job after auto-rig", parent_job_id, _extract_job_status(parent_job))
                return

            await self.job_queue.update_job_progress(
                parent_job_id,
                1.0,
                "rigging",
                f"Auto-rig {status}",
            )
            await self.job_queue.complete_job(parent_job_id, result)
        except Exception as exc:
            logger.error(
                "Auto-rig finalization failed for parent %s: %s",
                parent_job_id,
                exc,
                exc_info=True,
            )
            parent_job = await self.job_queue.get_job(parent_job_id)
            if parent_job and _extract_job_status(parent_job) in {"cancelled", "failed"}:
                logger.info("Parent job %s is %s; skipping fallback complete_job", parent_job_id, _extract_job_status(parent_job))
                return

            fallback = dict(base_result)
            fallback["rigging"] = {
                "status": "failed",
                "provider": provider,
                "child_job_id": child_job_id,
                "error": str(exc),
            }
            fallback["production_status"] = "degraded"
            fallback["degraded_reasons"] = list(
                fallback.get("degraded_reasons", [])
            ) + ["auto_rig_workflow_failed"]
            await self.job_queue.complete_job(parent_job_id, fallback)

    async def _handle_job_result(self, job_request: JobRequest, result_future: asyncio.Future):
        """Handle job result asynchronously without blocking the main processing loop"""
        job_id = job_request.job_id
        keep_inputs_for_postprocess = False
        result = None
        try:
            result = await asyncio.wait_for(result_future, timeout=3600.0)

            current_job = await self.job_queue.get_job(job_id)
            if (current_job and _extract_job_status(current_job) in {"failed", "cancelled"}) or job_id in self._cancel_requested_jobs:
                self._cleanup_temporary_inputs(job_request)
                return

            # Generation jobs become final only after canonical post-processing.
            final_result = result.get("result") or {}
            # The scheduler wrapper success=True only means process() returned
            # without throwing — the adapter's dict carries the real result.
            # A failed adapter result (e.g. missing DINO weights) must fail the job,
            # not complete it with no mesh.
            if final_result.get("success"):
                # Adapters write output directly into workspace subdirs
                # (storage/<workspace_id>/mesh/, /texture/pbr/, ...). No .operations/
                # staging, no hardcoded per-model filenames — versioned naming is
                # handled by _create_temporary_output_dir via get_version_mesh_path.
                _out_mesh_path = (
                    final_result.get("output_mesh_path")
                    or final_result.get("mesh_path")
                    or final_result.get("output_path")
                    or final_result.get("file_path")
                )
                if _out_mesh_path:
                    _src = Path(_out_mesh_path)
                    if _src.is_file():
                        from core.utils.artifact_utils import canonical_asset_workspace

                        _feature = job_request.feature
                        _op_id = job_request.metadata.get("operation_id") or job_request.inputs.get("operation_id")
                        _target_ws_id = job_request.inputs.get("workspace_id") or job_request.metadata.get("workspace_id")
                        _op_type = _FEATURE_TO_OP_TYPE.get(_feature, "tool")
                        is_tool_operation = _feature in _FEATURE_TO_OP_TYPE and bool(_target_ws_id)

                        if _feature == "mesh_lod" and bool(_target_ws_id):
                            from core.utils.file_utils import get_workspace_storage_manager
                            from core.scheduler.database_manager import DatabaseManager
                            from core.scheduler.database_models import ExecutionStatus, PersistenceStatus

                            _ws_mgr = get_workspace_storage_manager()
                            _db = DatabaseManager()
                            published_files: List[Path] = []
                            try:
                                _operation_record = _db.get_operation(_op_id) if _op_id else None
                                if _operation_record and _operation_record.execution_status == ExecutionStatus.CANCELLED:
                                    logger.info("Skipping LOD publication for cancelled operation %s", _op_id)
                                    return
                                _ws_id = _target_ws_id or (_operation_record.workspace_id if _operation_record else None)
                                if not _ws_id or not _db.get_workspace(_ws_id):
                                    raise ValueError("LOD operation workspace does not exist")

                                _source_asset_id = (
                                    job_request.inputs.get("source_asset_id")
                                    or job_request.metadata.get("source_asset_id")
                                    or (_operation_record.input_asset_id if _operation_record else None)
                                )
                                _source_sha = job_request.metadata.get("source_sha256")
                                _source_mesh_path = Path(str(job_request.inputs.get("mesh_path") or ""))
                                if _source_sha and _source_mesh_path.is_file():
                                    from core.utils.artifact_utils import sha256_file as _sha256_file
                                    if _sha256_file(_source_mesh_path) != _source_sha:
                                        raise RuntimeError("Source mesh changed during LOD processing")

                                lod_payload = final_result.get("lod_result") or {}
                                raw_levels = lod_payload.get("levels") or []
                                if not raw_levels:
                                    raise RuntimeError("LOD worker returned zero validated levels")

                                published = _ws_mgr.publish_lod_levels(_ws_id, raw_levels)
                                published_files = [Path(item["mesh_path"]) for item in published]

                                persisted_levels: List[Dict[str, Any]] = []
                                first_asset_id: Optional[str] = None
                                first_rel_path: Optional[str] = None
                                first_mesh_path: Optional[str] = None

                                for item in published:
                                    _level_num = int(item["level"])
                                    _pub_path = Path(item["mesh_path"])
                                    _rel_path = str(item["relative_mesh_path"])
                                    _asset_id = f"ast_{uuid.uuid4().hex[:12]}"
                                    if first_asset_id is None:
                                        first_asset_id = _asset_id
                                        first_rel_path = _rel_path
                                        first_mesh_path = str(_pub_path)

                                    _db.add_asset(
                                        asset_id=_asset_id,
                                        workspace_id=_ws_id,
                                        file_type="mesh",
                                        relative_path=_rel_path,
                                        original_filename=_pub_path.name,
                                        byte_size=_pub_path.stat().st_size,
                                        sha256=str(item["sha256"]),
                                        operation_id=_op_id,
                                        operation_type="lod",
                                        asset_type=f"lod{_level_num}",
                                        source_asset_id=_source_asset_id,
                                        is_retained=1,
                                    )
                                    persisted_levels.append({
                                        "asset_id": _asset_id,
                                        "level": _level_num,
                                        "label": item["label"],
                                        "filename": _pub_path.name,
                                        "relative_path": _rel_path,
                                        "format": item["format"],
                                        "byte_size": int(_pub_path.stat().st_size),
                                        "sha256": item["sha256"],
                                        "target_ratio": item["target_ratio"],
                                        "target_triangles": item["target_triangles"],
                                        "triangle_count": item["triangle_count"],
                                        "vertex_count": item["vertex_count"],
                                        "actual_ratio_pct": item["actual_ratio_pct"],
                                        "reduction_from_prev_pct": item["reduction_from_prev_pct"],
                                        "material_count": item["material_count"],
                                        "submesh_count": item["submesh_count"],
                                        "node_count": item["node_count"],
                                        "deviation_metric": item["deviation_metric"],
                                        "preservation": item["preservation"],
                                        "qa_status": item["qa_status"],
                                        "warnings": item["warnings"],
                                        "download_url": f"/api/v1/system/jobs/{_asset_id}/download",
                                    })

                                _ws_dir = _ws_mgr.get_workspace_dir(_ws_id)
                                final_result["asset_id"] = first_asset_id
                                final_result["workspace_id"] = _ws_id
                                final_result["asset_root"] = str(_ws_dir)
                                final_result["output_mesh_path"] = first_mesh_path
                                final_result["mesh_path"] = first_mesh_path
                                final_result["output_path"] = first_mesh_path
                                final_result["file_path"] = first_mesh_path
                                final_result["relative_mesh_path"] = first_rel_path
                                final_result["lod_levels"] = persisted_levels

                                op_result = {
                                    "asset_id": first_asset_id,
                                    "relative_mesh_path": first_rel_path,
                                    "format": persisted_levels[0]["format"] if persisted_levels else "glb",
                                    "engine": lod_payload.get("engine"),
                                    "source": lod_payload.get("source"),
                                    "config": lod_payload.get("config"),
                                    "levels": persisted_levels,
                                    "qa_status": lod_payload.get("qa_status"),
                                    "warnings": lod_payload.get("warnings") or [],
                                    "metrics": lod_payload.get("metrics") or {},
                                }
                                if _op_id:
                                    try:
                                        _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                                    except Exception:
                                        pass
                                    _db.update_operation_execution_status(
                                        _op_id,
                                        ExecutionStatus.COMPLETED,
                                        progress=1.0,
                                        result=op_result,
                                    )
                                    try:
                                        _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVING)
                                    except Exception:
                                        pass
                                    _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVED)

                                _ws_mgr.build_manifest_projection(_ws_id, _db)
                            except Exception:
                                for _pf in published_files:
                                    try:
                                        _pf.unlink(missing_ok=True)
                                    except OSError:
                                        pass
                                raise
                            finally:
                                _db.close()

                        elif _feature == "mesh_collision":
                            from core.utils.file_utils import get_workspace_storage_manager
                            from core.scheduler.database_manager import DatabaseManager
                            from core.scheduler.database_models import ExecutionStatus, PersistenceStatus
                            import shutil as _shutil

                            col_payload = final_result.get("collision_result") or {}
                            staged_glb = col_payload.get("staged_glb_path")
                            staged_meta = col_payload.get("staged_meta_path")
                            staged_qa = col_payload.get("staged_qa_path")
                            staged_dir = col_payload.get("staging_dir")
                            if not staged_glb or not staged_meta or not staged_qa:
                                raise RuntimeError("Collision worker completed without staged artifacts")

                            _ws_mgr = get_workspace_storage_manager()
                            _op_id = job_request.metadata.get("operation_id") or job_request.inputs.get("operation_id")
                            _source_asset_id = (
                                job_request.metadata.get("source_asset_id")
                                or job_request.inputs.get("source_asset_id")
                            )
                            _db = DatabaseManager()
                            _pub_dir: Optional[Path] = None
                            try:
                                _operation_record = _db.get_operation(_op_id) if _op_id else None
                                if _operation_record and _operation_record.execution_status == ExecutionStatus.CANCELLED:
                                    if staged_dir:
                                        _shutil.rmtree(staged_dir, ignore_errors=True)
                                    logger.info("Skipping collision publication for cancelled operation %s", _op_id)
                                    return

                                _ws_id = _target_ws_id or (_operation_record.workspace_id if _operation_record else None)
                                if not _ws_id or not _db.get_workspace(_ws_id):
                                    raise ValueError("Collision operation workspace does not exist")

                                if not _source_asset_id and _operation_record:
                                    _source_asset_id = _operation_record.input_asset_id
                                _source_sha = job_request.metadata.get("source_sha256")
                                _source_mesh_path = job_request.inputs.get("mesh_path")
                                if _source_sha and _source_mesh_path and Path(_source_mesh_path).is_file():
                                    if _sha256_existing_file(_source_mesh_path) != _source_sha:
                                        raise RuntimeError("Source mesh changed during collision processing")

                                published = _ws_mgr.publish_collision_artifact(
                                    _ws_id,
                                    staged_glb,
                                    staged_meta,
                                    staged_qa,
                                    staging_dir=staged_dir,
                                )
                                _pub_dir = Path(published["artifact_dir"])
                                _pub_glb = Path(published["glb_path"])
                                _rel_glb = str(published["relative_glb_path"])
                                _asset_id = f"ast_{uuid.uuid4().hex[:12]}"

                                _db.add_asset(
                                    asset_id=_asset_id,
                                    workspace_id=_ws_id,
                                    file_type="mesh",
                                    relative_path=_rel_glb,
                                    original_filename=published["filename"],
                                    byte_size=_pub_glb.stat().st_size,
                                    sha256=str(col_payload.get("glb_sha256") or ""),
                                    operation_id=_op_id,
                                    operation_type="collision",
                                    asset_type="collision_glb",
                                    source_asset_id=_source_asset_id,
                                    is_retained=1,
                                )

                                _ws_dir = _ws_mgr.get_workspace_dir(_ws_id)
                                _dl_url = f"/api/v1/system/jobs/{_asset_id}/download"
                                final_result["asset_id"] = _asset_id
                                final_result["workspace_id"] = _ws_id
                                final_result["asset_root"] = str(_ws_dir)
                                final_result["output_mesh_path"] = str(_pub_glb)
                                final_result["mesh_path"] = str(_pub_glb)
                                final_result["output_path"] = str(_pub_glb)
                                final_result["file_path"] = str(_pub_glb)
                                final_result["relative_mesh_path"] = _rel_glb
                                final_result["download_url"] = _dl_url

                                op_result = {
                                    "asset_id": _asset_id,
                                    "filename": published["filename"],
                                    "version": published["version_tag"],
                                    "relative_mesh_path": _rel_glb,
                                    "download_url": _dl_url,
                                    "format": "glb",
                                    "byte_size": int(_pub_glb.stat().st_size),
                                    "sha256": str(col_payload.get("glb_sha256") or ""),
                                    "method": col_payload.get("method"),
                                    "quality": col_payload.get("quality"),
                                    "effective_parameters": col_payload.get("effective_parameters") or {},
                                    "backend": col_payload.get("backend") or {},
                                    "source": col_payload.get("source") or {},
                                    "metrics": col_payload.get("metrics") or {},
                                    "parts": col_payload.get("parts") or [],
                                    "qa_status": col_payload.get("qa_status"),
                                    "warnings": col_payload.get("warnings") or [],
                                }
                                if _op_id:
                                    try:
                                        _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                                    except Exception:
                                        pass
                                    _db.update_operation_execution_status(
                                        _op_id,
                                        ExecutionStatus.COMPLETED,
                                        progress=1.0,
                                        result=op_result,
                                    )
                                    try:
                                        _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVING)
                                    except Exception:
                                        pass
                                    _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVED)

                                _ws_mgr.build_manifest_projection(_ws_id, _db)
                            except Exception:
                                if _pub_dir:
                                    _shutil.rmtree(_pub_dir, ignore_errors=True)
                                raise
                            finally:
                                _db.close()

                        elif _feature == "mesh_bake":
                            from core.utils.file_utils import get_workspace_storage_manager
                            from core.scheduler.database_manager import DatabaseManager
                            from core.scheduler.database_models import ExecutionStatus, PersistenceStatus
                            import shutil as _shutil

                            bake_payload = final_result.get("bake_result") or {}
                            staged_dir = bake_payload.get("staging_dir")
                            if not staged_dir:
                                raise RuntimeError("Bake worker completed without staged artifacts")

                            _ws_mgr = get_workspace_storage_manager()
                            _op_id = job_request.metadata.get("operation_id") or job_request.inputs.get("operation_id")
                            _low_asset_id = (
                                job_request.metadata.get("low_asset_id")
                                or job_request.inputs.get("low_asset_id")
                            )
                            _high_asset_id = (
                                job_request.metadata.get("high_asset_id")
                                or job_request.inputs.get("high_asset_id")
                            )
                            _db = DatabaseManager()
                            _pub_dir: Optional[Path] = None
                            try:
                                _operation_record = _db.get_operation(_op_id) if _op_id else None
                                if _operation_record and _operation_record.execution_status == ExecutionStatus.CANCELLED:
                                    _shutil.rmtree(staged_dir, ignore_errors=True)
                                    logger.info("Skipping bake publication for cancelled operation %s", _op_id)
                                    return

                                _ws_id = _target_ws_id or (_operation_record.workspace_id if _operation_record else None)
                                if not _ws_id or not _db.get_workspace(_ws_id):
                                    raise ValueError("Bake operation workspace does not exist")

                                if not _low_asset_id and _operation_record:
                                    _low_asset_id = _operation_record.input_asset_id
                                _hi_sha = job_request.metadata.get("high_sha256")
                                _lo_sha = job_request.metadata.get("low_sha256")
                                _hi_path = job_request.inputs.get("high_mesh_path")
                                _lo_path = job_request.inputs.get("low_mesh_path")
                                if _hi_sha and _hi_path and Path(_hi_path).is_file() and _sha256_existing_file(_hi_path) != _hi_sha:
                                    raise RuntimeError("High-poly source changed during baking")
                                if _lo_sha and _lo_path and Path(_lo_path).is_file() and _sha256_existing_file(_lo_path) != _lo_sha:
                                    raise RuntimeError("Low-poly target changed during baking")

                                published = _ws_mgr.publish_bake_artifact(_ws_id, staged_dir)
                                _pub_dir = Path(published["artifact_dir"])
                                _pub_glb = Path(published["glb_path"])
                                _rel_glb = str(published["relative_glb_path"])
                                _rel_thumb = published.get("relative_thumb_path")
                                _asset_id = f"ast_{uuid.uuid4().hex[:12]}"
                                _glb_sha = _sha256_existing_file(_pub_glb)

                                _db.add_asset(
                                    asset_id=_asset_id,
                                    workspace_id=_ws_id,
                                    file_type="mesh",
                                    relative_path=_rel_glb,
                                    original_filename=published["filename"],
                                    byte_size=_pub_glb.stat().st_size,
                                    sha256=_glb_sha,
                                    thumbnail_path=_rel_thumb,
                                    operation_id=_op_id,
                                    operation_type="bake",
                                    asset_type="baked_glb",
                                    source_asset_id=_low_asset_id,
                                    is_retained=1,
                                )

                                _ws_dir = _ws_mgr.get_workspace_dir(_ws_id)
                                _dl_url = f"/api/v1/system/jobs/{_asset_id}/download"
                                final_result["asset_id"] = _asset_id
                                final_result["workspace_id"] = _ws_id
                                final_result["asset_root"] = str(_ws_dir)
                                final_result["output_mesh_path"] = str(_pub_glb)
                                final_result["mesh_path"] = str(_pub_glb)
                                final_result["output_path"] = str(_pub_glb)
                                final_result["file_path"] = str(_pub_glb)
                                final_result["relative_mesh_path"] = _rel_glb
                                final_result["download_url"] = _dl_url

                                _qa = bake_payload.get("qa") or {}
                                _meta = bake_payload.get("metadata") or {}
                                op_result = {
                                    "asset_id": _asset_id,
                                    "filename": published["filename"],
                                    "version": published["version_tag"],
                                    "relative_mesh_path": _rel_glb,
                                    "relative_thumb_path": _rel_thumb,
                                    "download_url": _dl_url,
                                    "format": "glb",
                                    "byte_size": int(_pub_glb.stat().st_size),
                                    "sha256": _glb_sha,
                                    "high_asset_id": _high_asset_id,
                                    "low_asset_id": _low_asset_id,
                                    "maps": published.get("maps_relative") or {},
                                    "settings": _meta.get("settings") or {},
                                    "qa": _qa,
                                    "qa_status": _qa.get("qa_status"),
                                    "warnings": _qa.get("warnings") or [],
                                }
                                if _op_id:
                                    try:
                                        _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                                    except Exception:
                                        pass
                                    _db.update_operation_execution_status(
                                        _op_id,
                                        ExecutionStatus.COMPLETED,
                                        progress=1.0,
                                        result=op_result,
                                    )
                                    try:
                                        _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVING)
                                    except Exception:
                                        pass
                                    _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVED)

                                _ws_mgr.build_manifest_projection(_ws_id, _db)
                            except Exception:
                                if _pub_dir:
                                    _shutil.rmtree(_pub_dir, ignore_errors=True)
                                raise
                            finally:
                                _db.close()

                        elif is_tool_operation:
                            from core.utils.file_utils import get_workspace_storage_manager
                            from core.scheduler.database_manager import DatabaseManager
                            from core.scheduler.database_models import ExecutionStatus, PersistenceStatus

                            _ws_mgr = get_workspace_storage_manager()
                            _db = DatabaseManager()
                            # Derived operations belong to the existing workspace. Do not create
                            # a second storage-root directory named after this operation's job_id.
                            _operation_record = _db.get_operation(_op_id) if _op_id else None
                            _ws_id = _target_ws_id or (
                                _operation_record.workspace_id if _operation_record else None
                            )
                            if not _ws_id:
                                raise ValueError(
                                    "Derived mesh operation requires an existing workspace_id"
                                )
                            if not _db.get_workspace(_ws_id):
                                raise ValueError("Derived mesh operation workspace does not exist")
                            _ws_dir = _ws_mgr.get_workspace_dir(_ws_id)
                            _src_resolved = _src.resolve(strict=True)
                            _relative_path = _src_resolved.relative_to(_ws_dir).as_posix()

                            # Adapter output is already at its final workspace location.
                            _dst = _src
                            final_result["output_mesh_path"] = str(_dst)
                            final_result["mesh_path"] = str(_dst)
                            final_result["output_path"] = str(_dst)
                            final_result["file_path"] = str(_dst)
                            final_result["relative_mesh_path"] = _relative_path
                            final_result["asset_root"] = str(_ws_dir)

                            _asset_id = f"ast_{uuid.uuid4().hex[:12]}"
                            _digest = hashlib.sha256()
                            with _dst.open("rb") as _mesh_handle:
                                for _chunk in iter(lambda: _mesh_handle.read(1024 * 1024), b""):
                                    _digest.update(_chunk)

                            _mesh_asset = _db.add_asset(
                                asset_id=_asset_id,
                                workspace_id=_ws_id,
                                file_type="mesh",
                                relative_path=_relative_path,
                                original_filename=_dst.name,
                                byte_size=_dst.stat().st_size,
                                sha256=_digest.hexdigest(),
                                operation_id=_op_id,
                                operation_type=_op_type,
                                is_retained=1,
                            )
                            _db.update_workspace_active_mesh(_ws_id, _mesh_asset.asset_id)
                            final_result["asset_id"] = _asset_id
                            final_result["active_mesh_asset_id"] = _asset_id
                            final_result["workspace_id"] = _ws_id

                            individual_source_paths = (
                                final_result.get("individual_part_paths")
                                or (final_result.get("stats") or {}).get("individual_part_files")
                                or []
                            )
                            if _feature == "mesh_segmentation" and individual_source_paths:
                                from core.utils.segmentation_artifacts import persist_individual_parts

                                _workspace_dir = _ws_mgr.get_workspace_dir(_ws_id)
                                _part_artifacts = persist_individual_parts(
                                    individual_source_paths,
                                    _src,
                                    _dst,
                                    _workspace_dir,
                                )
                                final_result.update(_part_artifacts)
                                _part_asset_ids = []
                                for _part_relative_path in _part_artifacts["individual_part_relative_paths"]:
                                    _part_path = _ws_mgr.resolve_workspace_path(
                                        _ws_id, _part_relative_path, strict=True
                                    )
                                    _part_digest = hashlib.sha256()
                                    with _part_path.open("rb") as _part_handle:
                                        for _chunk in iter(lambda: _part_handle.read(1024 * 1024), b""):
                                            _part_digest.update(_chunk)
                                    _part_asset = _db.add_asset(
                                        asset_id=f"ast_{uuid.uuid4().hex[:12]}",
                                        workspace_id=_ws_id,
                                        file_type="mesh",
                                        relative_path=_part_relative_path,
                                        original_filename=_part_path.name,
                                        byte_size=_part_path.stat().st_size,
                                        sha256=_part_digest.hexdigest(),
                                        operation_id=_op_id,
                                        operation_type=_op_type,
                                        is_retained=1,
                                    )
                                    _part_asset_ids.append(_part_asset.asset_id)
                                final_result["individual_part_asset_ids"] = _part_asset_ids
                                if isinstance(final_result.get("stats"), dict):
                                    final_result["stats"]["individual_part_files"] = _part_artifacts["individual_part_paths"]

                            if _op_id:
                                # Ensure proper state transition: QUEUED -> PROCESSING -> COMPLETED
                                try:
                                    _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                                except Exception:
                                    pass
                                _db.update_operation_execution_status(
                                    _op_id,
                                    ExecutionStatus.COMPLETED,
                                    progress=1.0,
                                    result={
                                        "output_path": str(_dst),
                                        "relative_mesh_path": _relative_path,
                                        "asset_id": _asset_id,
                                        "format": _dst.suffix.lower().lstrip("."),
                                        "individual_part_asset_ids": final_result.get("individual_part_asset_ids", []),
                                        "individual_part_relative_paths": final_result.get("individual_part_relative_paths", []),
                                        "individual_part_count": final_result.get("individual_part_count", 0),
                                        "parts_archive_relative_path": final_result.get("parts_archive_relative_path"),
                                    },
                                )
                                try:
                                    _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVING)
                                except Exception:
                                    pass
                                _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVED)
                            # Remove legacy empty job-id directories left by older scheduler versions.
                            # rmdir is intentional: any directory containing data is preserved.
                            _legacy_job_root = canonical_asset_workspace(job_id, {}, {})
                            _workspace_root = _ws_mgr.get_workspace_dir(_ws_id).resolve()
                            if (
                                not _legacy_job_root.is_symlink()
                                and _legacy_job_root.resolve() != _workspace_root
                                and _legacy_job_root.resolve().is_relative_to(_ws_mgr.storage_root.resolve())
                                and _legacy_job_root.is_dir()
                            ):
                                try:
                                    _legacy_job_root.rmdir()
                                except OSError:
                                    pass
                        elif _feature == "motion_generation":
                            from core.utils.file_utils import get_workspace_storage_manager
                            from core.scheduler.database_manager import DatabaseManager

                            _ws_mgr = get_workspace_storage_manager()
                            _ws_id = _target_ws_id
                            if not _ws_id and _op_id:
                                _op_db = DatabaseManager()
                                try:
                                    _op_rec = _op_db.get_operation(_op_id)
                                finally:
                                    _op_db.close()
                                _ws_id = _op_rec.workspace_id if _op_rec else None
                            if _ws_id:
                                _ws_db = DatabaseManager()
                                try:
                                    _workspace_record = _ws_db.get_workspace(_ws_id)
                                finally:
                                    _ws_db.close()
                                if not _workspace_record:
                                    raise ValueError("Motion workspace does not exist")
                                target_root = _ws_mgr.get_workspace_dir(_ws_id)
                            else:
                                legacy_root = canonical_asset_workspace(job_id, final_result, job_request.inputs)
                                target_root = _ws_mgr.get_workspace_dir(legacy_root.name)
                            motion_dir = _ws_mgr.resolve_workspace_path(
                                target_root.name, "animation", strict=False
                            )
                            motion_dir.mkdir(parents=True, exist_ok=True)
                            _dst = motion_dir / _src.name
                            if not _dst.exists() or _src.resolve() != _dst.resolve():
                                if _src.resolve().is_relative_to(target_root.resolve()):
                                    os.replace(str(_src), str(_dst))
                                else:
                                    shutil.copy2(str(_src), str(_dst))
                            _ext = _dst.suffix.lower().lstrip(".") or "npz"
                            _rel_motion = f"animation/{_dst.name}"
                            final_result["output_motion_path"] = str(_dst)
                            final_result["output_path"] = str(_dst)
                            final_result["file_path"] = str(_dst)
                            final_result["relative_motion_path"] = _rel_motion
                            final_result["asset_root"] = str(target_root)
                            final_result["format"] = _ext
                            final_result["artifact_type"] = "motion"
                            if _ws_id:
                                try:
                                    from core.scheduler.database_manager import DatabaseManager
                                    from core.scheduler.database_models import ExecutionStatus, PersistenceStatus
                                    _db = DatabaseManager()
                                    _asset_id = f"ast_{uuid.uuid4().hex[:12]}"
                                    _digest = hashlib.sha256()
                                    with _dst.open("rb") as _mh:
                                        for _chunk in iter(lambda: _mh.read(1024 * 1024), b""):
                                            _digest.update(_chunk)
                                    _db.add_asset(
                                        asset_id=_asset_id,
                                        workspace_id=_ws_id,
                                        file_type="motion",
                                        relative_path=_rel_motion,
                                        original_filename=_dst.name,
                                        byte_size=_dst.stat().st_size,
                                        sha256=_digest.hexdigest(),
                                        operation_id=_op_id,
                                        operation_type="animation",
                                        is_retained=1,
                                    )
                                    final_result["asset_id"] = _asset_id
                                    final_result["workspace_id"] = _ws_id
                                    if _op_id:
                                        try:
                                            _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                                        except Exception:
                                            pass
                                        _db.update_operation_execution_status(
                                            _op_id,
                                            ExecutionStatus.COMPLETED,
                                            progress=1.0,
                                            result={
                                                "output_path": str(_dst),
                                                "relative_motion_path": _rel_motion,
                                                "asset_id": _asset_id,
                                                "format": _ext,
                                                "artifact_type": "motion",
                                            },
                                        )
                                        try:
                                            _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVING)
                                        except Exception:
                                            pass
                                        _db.update_operation_persistence_status(_op_id, PersistenceStatus.SAVED)
                                except Exception as _db_error:
                                    logger.warning(f"Failed to sync motion asset to workspace DB: {_db_error}")
                        else:
                            # Only generation jobs create a canonical workspace from their job ID.
                            if _target_ws_id:
                                from core.utils.file_utils import get_workspace_storage_manager
                                canonical_root = get_workspace_storage_manager().get_workspace_dir(_target_ws_id)
                            else:
                                legacy_root = canonical_asset_workspace(job_id, final_result, job_request.inputs)
                                canonical_root = get_workspace_storage_manager().get_workspace_dir(legacy_root.name)
                            canonical_root.mkdir(parents=True, exist_ok=True)
                            # Persist every base-mesh generation as an immutable workspace version.
                            _workspace_storage = get_workspace_storage_manager()
                            _workspace_id_for_mesh = _target_ws_id or job_id
                            mesh_dir = _workspace_storage.resolve_workspace_path(
                                _workspace_id_for_mesh, "mesh", strict=False
                            )
                            mesh_dir.mkdir(parents=True, exist_ok=True)
                            _dst = _workspace_storage.get_version_mesh_path(
                                _workspace_id_for_mesh,
                                "generate",
                                _src.suffix.lower() or ".glb",
                                mesh_dir,
                            )
                            _relative_mesh_path = _dst.relative_to(canonical_root).as_posix()
                            if not _dst.exists():
                                try:
                                    from pipelines.mesh_guard import guard_mesh_density
                                    pipe_res = guard_mesh_density(str(_src), str(_dst), max_faces=5_000_000)
                                    if not pipe_res.get("success"):
                                        if _src.resolve().is_relative_to(canonical_root.resolve()):
                                            os.replace(str(_src), str(_dst))
                                        else:
                                            shutil.copy2(str(_src), str(_dst))
                                except Exception:
                                    if _src.resolve().is_relative_to(canonical_root.resolve()):
                                        os.replace(str(_src), str(_dst))
                                    else:
                                        shutil.copy2(str(_src), str(_dst))
                            final_result["output_mesh_path"] = str(_dst)
                            final_result["mesh_path"] = str(_dst)
                            final_result["output_path"] = str(_dst)
                            final_result["file_path"] = str(_dst)
                            # Preserve the adapter's textured mesh output as a versioned
                            # workspace artifact so the UI can select it independently.
                            _textured_src = final_result.get("textured_mesh_path")
                            if _textured_src:
                                # Derive textured mesh name from the adapter's output
                                # (no hardcoded filename).
                                _textured_source = Path(_textured_src)
                                _same_as_base_mesh = _textured_source.resolve() == _src.resolve()
                                _textured_suffix = _textured_source.suffix or _dst.suffix
                                _textured_name = f"{_dst.stem}_textured{_textured_suffix}"
                                _textured_dst = mesh_dir / _textured_name
                                _texture_dir = _workspace_storage.resolve_workspace_path(
                                    _workspace_id_for_mesh, "texture", strict=False
                                )
                                _texture_dir.mkdir(parents=True, exist_ok=True)
                                _texture_dst = _texture_dir / _textured_name
                                _src_for_textured = _dst if _same_as_base_mesh else _textured_source
                                try:
                                    if not _textured_dst.exists():
                                        if not _same_as_base_mesh and _textured_source.resolve().is_relative_to(canonical_root.resolve()):
                                            os.replace(str(_textured_source), str(_textured_dst))
                                        else:
                                            shutil.copy2(str(_src_for_textured), str(_textured_dst))
                                    if not _texture_dst.exists():
                                        _texture_dst.parent.mkdir(parents=True, exist_ok=True)
                                        shutil.copy2(str(_textured_dst), str(_texture_dst))
                                    final_result["textured_mesh_path"] = str(_textured_dst)
                                except Exception:
                                    final_result["textured_mesh_path"] = str(_dst)
                            final_result["relative_mesh_path"] = _relative_mesh_path
                            final_result["asset_root"] = str(canonical_root)
                            # Register the durable generated mesh and make it the workspace active mesh.
                            try:
                                from core.scheduler.database_manager import DatabaseManager
                                _db = DatabaseManager()
                                _workspace_id = canonical_root.name
                                _asset_id = f"ast_{uuid.uuid4().hex[:12]}"
                                _digest = hashlib.sha256()
                                with _dst.open("rb") as _mesh_handle:
                                    for _chunk in iter(lambda: _mesh_handle.read(1024 * 1024), b""):
                                        _digest.update(_chunk)
                                _gen_op_id = job_request.metadata.get("operation_id") or job_request.inputs.get("operation_id")
                                _mesh_asset = _db.add_asset(
                                    asset_id=_asset_id,
                                    workspace_id=_workspace_id,
                                    file_type="mesh",
                                    relative_path=_relative_mesh_path,
                                    original_filename=_dst.name,
                                    operation_type="generate",
                                    byte_size=_dst.stat().st_size,
                                    sha256=_digest.hexdigest(),
                                    operation_id=_gen_op_id,
                                )
                                _db.update_workspace_active_mesh(_workspace_id, _mesh_asset.asset_id)
                                if _gen_op_id:
                                    from core.scheduler.database_models import ExecutionStatus, PersistenceStatus
                                    try:
                                        _db.update_operation_execution_status(_gen_op_id, ExecutionStatus.PROCESSING)
                                    except Exception:
                                        pass
                                    _db.update_operation_execution_status(
                                        _gen_op_id,
                                        ExecutionStatus.COMPLETED,
                                        progress=1.0,
                                        result={
                                            "output_path": str(_dst),
                                            "relative_mesh_path": _relative_mesh_path,
                                            "asset_id": _asset_id,
                                            "format": "glb",
                                        },
                                    )
                                    try:
                                        _db.update_operation_persistence_status(_gen_op_id, PersistenceStatus.SAVING)
                                    except Exception:
                                        pass
                                    _db.update_operation_persistence_status(_gen_op_id, PersistenceStatus.SAVED)
                            except Exception as _db_error:
                                logger.warning(f"Failed to sync generated mesh asset to workspace DB: {_db_error}")
                # The adapter output has been published into the workspace.
                # Remove its operation-scoped output directory before persisting the job result.
                final_result["format"] = _result_artifact_format(final_result)
                self._cleanup_adapter_temporary_output(final_result, nested=False, workspace_id=(job_request.inputs.get('workspace_id') or job_request.metadata.get('workspace_id')), operation_id=(job_request.inputs.get('operation_id') or job_request.metadata.get('operation_id') or job_id))
                # Persist durable paths (asset_root / output_mesh_path / mesh_path)
                # so the download endpoint can resolve the job artifact even when
                # post-processing is disabled (raw-mesh jobs).
                if not await self.job_queue.update_job_result(job_id, final_result):
                    logger.warning(f"Failed to persist job result for {job_id}")
                if job_request.feature in ("image_mesh_painting", "text_mesh_painting"):
                    postprocess_mode = "manual_mesh_tool"
                    enable_postprocess = False
                else:
                    postprocess_mode = str(job_request.metadata.get("postprocess_mode") or "none").lower()
                    enable_postprocess = bool(
                        job_request.metadata.get("enable_postprocess", True)
                        and job_request.inputs.get("enable_postprocess", True)
                    ) if ("enable_postprocess" in job_request.metadata or "enable_postprocess" in job_request.inputs) else (postprocess_mode == "production_mesh")

                # Normalize texture_enabled into post-processing rather than launching redundant independent child workflows.
                texture_enabled = bool(
                    job_request.metadata.get("texture_enabled")
                    or job_request.inputs.get("texture_enabled")
                    or job_request.metadata.get("generateTexture")
                    or job_request.inputs.get("generateTexture")
                    or job_request.metadata.get("generate_texture")
                    or job_request.inputs.get("generate_texture")
                    or job_request.metadata.get("auto_paint")
                    or job_request.inputs.get("auto_paint")
                )
                job_request.metadata["texture_enabled"] = texture_enabled
                job_request.inputs["texture_enabled"] = texture_enabled

                if not enable_postprocess and not texture_enabled and postprocess_mode == "production_mesh":
                    postprocess_mode = "none"

                # YAML gate: postprocessing is disabled by default via
                # backend/config/system.yaml postprocessing.enabled. When off,
                # force no post-processing regardless of request flags.
                from core.config import get_settings

                if not get_settings().postprocessing.enabled:
                    postprocess_mode = "none"
                    enable_postprocess = False

                if postprocess_mode == "manual_mesh_tool":
                    from core.utils.artifact_utils import persist_manual_mesh_result

                    final_result = await asyncio.to_thread(
                        persist_manual_mesh_result,
                        job_id,
                        final_result,
                        job_request.inputs,
                        job_request.metadata,
                    )

                # Postprocessing runs for raw-mesh jobs with production_mesh mode when postprocess or texture is enabled.
                if final_result.get("output_mesh_path") and postprocess_mode == "production_mesh" and (enable_postprocess or texture_enabled):
                    current_job = await self.job_queue.get_job(job_id)
                    if (current_job and _extract_job_status(current_job) in {"failed", "cancelled"}) or job_id in self._cancel_requested_jobs:
                        self._cleanup_temporary_inputs(job_request)
                        return

                    await self.job_queue.update_job_progress(
                        job_id, 0.75, "postprocess", "Running production post-processing"
                    )
                    logger.info(f"[POSTPROCESS PROGRESS] job_id={job_id} progress=75% stage=postprocess message='Running production post-processing'")

                    cancel_event = threading.Event()
                    if job_id in self._cancel_requested_jobs:
                        cancel_event.set()
                    self._active_postprocess_cancels[job_id] = cancel_event

                    def cancel_checker() -> bool:
                        return cancel_event.is_set() or job_id in self._cancel_requested_jobs

                    try:
                        from core.utils.artifact_utils import canonical_asset_workspace, run_postprocess_job
                        canonical_root = canonical_asset_workspace(job_id, final_result, job_request.inputs)
                        final_result = {**final_result, "asset_root": str(canonical_root), "postprocess_status": "running", "postprocess_progress": 0.0}
                        if "plan" in job_request.inputs and "plan" not in final_result:
                            final_result["plan"] = job_request.inputs["plan"]
                        job_request.result = final_result
                        if not await self.job_queue.update_job_result(job_id, final_result):
                            raise RuntimeError("Failed to persist post-process retry metadata")

                        loop = asyncio.get_running_loop()

                        def report(frac: float, stage: str, message: str) -> None:
                            calc_progress = 0.75 + (min(1.0, max(0.0, frac)) * 0.25)
                            pct = int(calc_progress * 100)
                            logger.info(
                                f"[POSTPROCESS PROGRESS] job_id={job_id} progress={pct}% stage={stage} message='{message}'"
                            )
                            future = asyncio.run_coroutine_threadsafe(
                                self.job_queue.update_job_progress(
                                    job_id,
                                    calc_progress,
                                    stage,
                                    message,
                                ),
                                loop,
                            )
                            # Telemetry must never block mesh post-processing.
                            if future.done():
                                try:
                                    future.result()
                                except Exception:
                                    logger.debug(
                                        "Could not persist postprocess progress for %s",
                                        job_id,
                                        exc_info=True,
                                    )

                        final_result = await asyncio.to_thread(
                            run_postprocess_job,
                            job_id,
                            final_result,
                            job_request.inputs,
                            {
                                **job_request.metadata,
                                "feature": job_request.feature,
                                "model_id": job_request.metadata.get("selected_model_id") or job_request.model_preference,
                                "physics_enabled": bool(job_request.metadata.get("physics_enabled", False)),
                                "physics_config": job_request.metadata.get("physics_config"),
                            },
                            report,
                            cancel_checker,
                        )
                    except (InterruptedError, asyncio.CancelledError):
                        logger.info(f"Post-processing cleanly cancelled for job {job_id}")
                        current_job = await self.job_queue.get_job(job_id)
                        if current_job and _extract_job_status(current_job) != "cancelled":
                            await self.job_queue.cancel_job(job_id)
                        return
                    except Exception as postprocess_error:
                        current_job = await self.job_queue.get_job(job_id)
                        if (current_job and _extract_job_status(current_job) in {"failed", "cancelled"}) or job_id in self._cancel_requested_jobs:
                            logger.info(f"Job {job_id} cancelled during post-processing; skipping fail_job")
                            return
                        err_msg = (
                            f"Post-processing failed for job {job_id}: "
                            f"{postprocess_error}"
                        )
                        await self.job_queue.fail_job(job_id, err_msg)
                        logger.error(err_msg, exc_info=True)
                        return
                    finally:
                        self._active_postprocess_cancels.pop(job_id, None)
                        self._cancel_requested_jobs.discard(job_id)

                current_job = await self.job_queue.get_job(job_id)
                if (current_job and _extract_job_status(current_job) in {"failed", "cancelled"}) or job_id in self._cancel_requested_jobs:
                    return

                if (
                    final_result.get("output_mesh_path")
                    and bool(job_request.inputs.get("enable_auto_rig"))
                    and postprocess_mode == "production_mesh"
                ):
                    requested_auto_rig_model = job_request.inputs.get("auto_rig_model")
                    auto_rig_provider = (
                        str(requested_auto_rig_model)
                        if requested_auto_rig_model
                        else get_default_model_id_for_feature(self.model_registry, "auto_rig")
                    )
                    if auto_rig_provider not in self.model_features.get("auto_rig", []):
                        raise ValueError(
                            f"Auto-rig model '{auto_rig_provider}' is not enabled for the auto_rig feature"
                        )
                    child_request = JobRequest(
                        feature="auto_rig",
                        inputs={
                            "mesh_path": final_result["output_mesh_path"],
                            "rig_mode": job_request.inputs.get("auto_rig_mode", "full"),
                            "output_format": "glb",
                            "with_skinning": True,
                        },
                        model_preference=auto_rig_provider,
                        priority=job_request.priority,
                        timeout_seconds=job_request.timeout_seconds,
                        metadata={
                            "postprocess_mode": "none",
                            "feature_type": "auto_rig",
                            "parent_job_id": job_id,
                            "workflow_id": str(job_request.metadata.get("workflow_id") or job_id),
                            "workflow_stage": "rigging",
                            "workflow_state": "queued",
                        },
                        user_id=job_request.user_id,
                    )
                    child_request.inputs["output_dir"] = str(
                        Path(final_result["asset_root"]).resolve()
                        / "rigging"
                        / child_request.job_id
                    )
                    child_request.metadata["asset_root"] = final_result["asset_root"]
                    child_request.metadata["source_path"] = final_result["output_mesh_path"]
                    child_request.metadata["source_mesh_path"] = final_result["output_mesh_path"]
                    child_id = await self.schedule_job(child_request)
                    final_result["rigging"] = {
                        "status": "queued",
                        "provider": auto_rig_provider,
                        "child_job_id": child_id,
                    }
                    final_result["rigged_model_url"] = (
                        f"/api/v1/system/jobs/{job_id}/download"
                        f"?artifact_format=rigged"
                    )
                    await self.job_queue.update_job_result(job_id, final_result)
                    await self.job_queue.update_job_progress(
                        job_id,
                        0.90,
                        "rigging",
                        f"Auto-rig queued: {child_id}",
                    )
                    asyncio.create_task(
                        self._watch_auto_rig(job_id, child_id, final_result)
                    )
                    return

                if job_request.feature == "auto_rig":
                    _target_ws_id = job_request.inputs.get("workspace_id") or job_request.metadata.get("workspace_id")
                    meshes_root = get_storage_base_dir().resolve()
                    if _target_ws_id:
                        from core.utils.file_utils import get_workspace_storage_manager
                        asset_root = get_workspace_storage_manager().get_workspace_dir(_target_ws_id).resolve()
                    else:
                        asset_root = Path(job_request.metadata.get("asset_root") or meshes_root).resolve()
                    expected_dir = asset_root
                    preview_path = Path(final_result.get("output_mesh_path") or "").resolve(strict=True)
                    try:
                        preview_path.relative_to(expected_dir.resolve())
                    except ValueError:
                        preview_path.relative_to(meshes_root)
                    if preview_path.suffix.lower() not in {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz"} or preview_path.stat().st_size == 0:
                        raise RuntimeError("Auto-rig model did not produce a valid preview artifact")

                    source_path = Path(job_request.metadata["source_path"]).resolve(strict=True) if job_request.metadata.get("source_path") else None
                    master_path = Path(job_request.metadata["source_mesh_path"]).resolve(strict=True) if job_request.metadata.get("source_mesh_path") else None
                    if source_path and "source_sha256" in job_request.metadata:
                        from core.utils.artifact_utils import sha256_file
                        if sha256_file(source_path) != job_request.metadata.get("source_sha256"):
                            logger.warning("Selected source mesh changed during auto-rig processing")

                    fbx_path_value = final_result.get("output_fbx_path")
                    fbx_path = Path(fbx_path_value).resolve(strict=True) if fbx_path_value else None
                    if fbx_path:
                        fbx_path.relative_to(expected_dir.resolve())
                        if fbx_path.suffix.lower() != ".fbx" or fbx_path.stat().st_size == 0:
                            fbx_path = None

                    final_result["asset_root"] = str(asset_root)
                    final_result["output_mesh_path"] = str(preview_path)
                    final_result["output_fbx_path"] = str(fbx_path) if fbx_path else None
                    final_result["rigging"] = {
                        "status": "completed",
                        "provider": str(
                            job_request.metadata.get("selected_model_id")
                            or job_request.model_preference
                            or "auto_rig"
                        ),
                        "artifact_path": str(preview_path),
                        "fbx_path": str(fbx_path) if fbx_path else None,
                        "fbx_status": "ready" if fbx_path else "unavailable",
                    }
                    final_result["artifacts"] = {
                        **dict(final_result.get("artifacts") or {}),
                        "rigged": {
                            "status": "ready",
                            "path": str(preview_path),
                            "format": "glb",
                            "url": f"/api/v1/system/jobs/{job_id}/download?artifact_format=rigged",
                            "required": True,
                        },
                        "rigged_fbx": {
                            "status": "ready" if fbx_path else "unavailable",
                            "path": str(fbx_path) if fbx_path else None,
                            "format": "fbx",
                            "url": f"/api/v1/system/jobs/{job_id}/download?artifact_format=fbx" if fbx_path else None,
                            "required": False,
                        },
                    }
                    final_result["rigged_model_url"] = (
                        f"/api/v1/system/jobs/{job_id}/download?artifact_format=rigged"
                    )
                    final_result["output_fbx_url"] = (
                        f"/api/v1/system/jobs/{job_id}/download?artifact_format=fbx" if fbx_path else None
                    )
                    from core.utils.artifact_utils import register_asset_job_manifest

                    manifest_artifacts = {
                        "rigged": {"path": str(preview_path), "format": "glb"},
                        "glb": {"path": str(preview_path), "format": "glb"},
                    }
                    if fbx_path:
                        manifest_artifacts["fbx"] = {"path": str(fbx_path), "format": "fbx"}
                        manifest_artifacts["rigged_fbx"] = {"path": str(fbx_path), "format": "fbx"}
                    register_asset_job_manifest(
                        asset_root, job_id, source_path, master_path, manifest_artifacts
                    )

                if not enable_postprocess or postprocess_mode != "production_mesh":
                    final_result.setdefault("postprocess_status", "bypassed")
                    final_result.setdefault("production_status", "ready")
                    out_mesh = (
                        final_result.get("output_mesh_path")
                        or final_result.get("mesh_path")
                        or final_result.get("output_path")
                        or final_result.get("file_path")
                    )
                    if out_mesh and postprocess_mode == "manual_mesh_tool":
                        derived_url = f"/api/v1/system/jobs/{job_id}/download?artifact_format=derived"
                        master_url = f"/api/v1/system/jobs/{job_id}/download?artifact_format=master"
                        final_result.setdefault("model_url", derived_url)
                        final_result.setdefault("game_ready_url", derived_url)
                        final_result.setdefault("source_model_url", master_url)
                        final_result.setdefault("high_fidelity_url", master_url)
                        final_result.setdefault("download_url", derived_url)
                    elif out_mesh:
                        artifact_format = _result_artifact_format(final_result)
                        artifact_url = (
                            f"/api/v1/system/jobs/{job_id}/download"
                            f"?artifact_format={artifact_format}"
                        )
                        final_result["format"] = artifact_format
                        final_result.setdefault("model_url", artifact_url)
                        final_result.setdefault("game_ready_url", artifact_url)
                        final_result.setdefault("source_model_url", artifact_url)
                        final_result.setdefault("download_url", artifact_url)
                        # Textured mesh URL: serve the durable textured GLB if available.
                        textured_path = final_result.get("textured_mesh_path")
                        if textured_path and Path(textured_path).is_file():
                            final_result.setdefault(
                                "textured_model_url",
                                f"/api/v1/system/jobs/{job_id}/download?artifact_format=textured",
                            )
                    gen_info = final_result.get("generation_info") or {}
                    if "polygon_count" not in final_result:
                        final_result["polygon_count"] = gen_info.get("face_count") or gen_info.get("native_face_count") or 0
                    if "vertex_count" not in final_result:
                        final_result["vertex_count"] = gen_info.get("vertex_count") or gen_info.get("native_vertex_count") or 0

                if isinstance(result, dict) and "candidates" in result and "candidates" not in final_result:
                    final_result["candidates"] = result["candidates"]

                await self.job_queue.complete_job(job_id, final_result)
                logger.info(f"[JOB COMPLETE] job_id={job_id} status=success")
            else:
                err_msg = final_result.get("error") or result.get("error") or "Unknown error"
                await self.job_queue.fail_job(job_id, err_msg)
                logger.error(f"[JOB FAILED] job_id={job_id} error={err_msg}")
                _op_id = job_request.metadata.get("operation_id") or job_request.inputs.get("operation_id")
                if _op_id:
                    try:
                        from core.scheduler.database_manager import DatabaseManager
                        from core.scheduler.database_models import ExecutionStatus
                        _db = DatabaseManager()
                        _curr_op = _db.get_operation(_op_id)
                        if _curr_op and _curr_op.execution_status == ExecutionStatus.QUEUED:
                            try:
                                _db.update_operation_execution_status(_op_id, ExecutionStatus.PROCESSING)
                            except Exception:
                                pass
                        _db.update_operation_execution_status(
                            _op_id, ExecutionStatus.FAILED, error=err_msg
                        )
                    except Exception as _op_err:
                        logger.warning(f"Failed to update operation {_op_id} on failure: {_op_err}")

        except asyncio.TimeoutError:
            logger.error(f"Job {job_id} timed out waiting for worker result (3600s)")
            try:
                await self._stop_worker_for_job(job_id, "timeout")
                await self.job_queue.fail_job(
                    job_id, "Job processing timed out after 3600 seconds"
                )
            except Exception as e_to:
                logger.error(f"Failed to terminate timed-out job {job_id}: {e_to}")
        except Exception as e:
            logger.error(f"Error handling result for job {job_id}: {e}")
            try:
                current_job = await self.job_queue.get_job(job_id)
                if current_job and _extract_job_status(current_job) not in {"failed", "cancelled"}:
                    await self.job_queue.fail_job(
                        job_id, f"Error handling result: {str(e)}"
                    )
            except Exception as e2:
                logger.error(f"Failed to mark job {job_id} as failed: {e2}")
        finally:
            self._cleanup_adapter_temporary_output(result, nested=True, workspace_id=(job_request.inputs.get('workspace_id') or job_request.metadata.get('workspace_id')), operation_id=(job_request.inputs.get('operation_id') or job_request.metadata.get('operation_id') or job_request.job_id))
            if not keep_inputs_for_postprocess:
                self._cleanup_temporary_inputs(job_request)

    def _cleanup_adapter_temporary_output(
        self,
        result: Any,
        *,
        nested: bool = True,
        workspace_id: Optional[str] = None,
        operation_id: Optional[str] = None,
    ) -> None:
        """Remove only the adapter output directories owned by this workspace operation."""
        if not isinstance(result, dict):
            return
        payload = result.get("result") if nested else result
        if not isinstance(payload, dict):
            return

        directories = payload.pop("_temporary_output_dirs", None)
        legacy_directory = payload.pop("_temporary_output_dir", None)
        if legacy_directory:
            directories = list(directories or []) if isinstance(directories, (list, tuple)) else []
            directories.append(legacy_directory)
        if not directories:
            return
        if isinstance(directories, (str, Path)):
            directories = [directories]

        temp_root = Path(tempfile.gettempdir()).resolve()

        for directory_value in directories:
            try:
                candidate = Path(directory_value)
                if candidate.is_symlink():
                    logger.warning("Refusing to clean symlinked adapter output: %s", candidate)
                    continue
                output_dir = candidate.resolve(strict=True)
                is_system_temp = (
                    output_dir.is_dir()
                    and output_dir.parent == temp_root
                    and output_dir.name.startswith(("formesh3d_", "sf3d_", "triposr_"))
                )
                if not is_system_temp:
                    logger.warning(
                        "Refusing to clean untrusted adapter output directory: %s",
                        directory_value,
                    )
                    continue
                shutil.rmtree(output_dir)
            except FileNotFoundError:
                continue
            except Exception:
                logger.warning(
                    "Could not clean adapter output directory %s",
                    directory_value,
                    exc_info=True,
                )

    def _register_managed_input_dir(self, directory: Path) -> None:
        """Register an app-managed temporary input directory for safe cleanup."""
        try:
            resolved = directory.resolve()
        except OSError:
            return
        temp_base = Path(tempfile.gettempdir()).resolve()
        if resolved.parent != temp_base or not resolved.name.startswith("mesh_gen_") or not resolved.is_dir():
            return
        if not hasattr(self, "_managed_temp_input_dirs"):
            self._managed_temp_input_dirs = set()
        self._managed_temp_input_dirs.add(resolved)

    def _unregister_managed_input_dir(self, directory: Path) -> None:
        """Remove a managed temporary input directory from the cleanup allowlist."""
        try:
            resolved = directory.resolve()
        except (OSError, RuntimeError):
            return
        managed = getattr(self, "_managed_temp_input_dirs", None)
        if managed is not None:
            managed.discard(resolved)

    def _register_temporary_input_dirs(self, job_request: Any) -> None:
        """Register only app-owned mesh_gen_* directories referenced by a job."""
        temp_base = Path(tempfile.gettempdir()).resolve()

        def iter_values(value: Any):
            if isinstance(value, dict):
                for nested in value.values():
                    yield from iter_values(nested)
            elif isinstance(value, (list, tuple, set)):
                for nested in value:
                    yield from iter_values(nested)
            else:
                yield value

        inputs = getattr(job_request, "inputs", None)
        metadata = getattr(job_request, "metadata", None)
        if isinstance(job_request, dict):
            inputs = job_request.get("inputs", inputs)
            metadata = job_request.get("metadata", metadata)

        for container in (inputs, metadata):
            for value in iter_values(container):
                if isinstance(value, Path):
                    path = value
                elif isinstance(value, str) and "://" not in value:
                    path = Path(value.strip())
                else:
                    continue
                for candidate in (path, *path.parents):
                    try:
                        resolved = candidate.resolve()
                    except (OSError, RuntimeError):
                        continue
                    if (
                        resolved.is_dir()
                        and resolved.name.startswith("mesh_gen_")
                        and resolved.parent == temp_base
                    ):
                        self._register_managed_input_dir(resolved)
                        break

    def _cleanup_temporary_inputs(self, job_request: Any) -> None:
        """Remove per-request mesh_gen_* input directories once job ownership ends."""
        parents = set()
        temp_base = Path(tempfile.gettempdir()).resolve()
        managed_dirs = set(getattr(self, "_managed_temp_input_dirs", set()) or set())
        if not managed_dirs:
            return

        def _to_local_path(value: Any) -> Optional[Path]:
            if isinstance(value, Path):
                return value
            if not isinstance(value, str):
                return None
            raw = value.strip()
            if not raw:
                return None
            # Ignore URL-like/opaque values; cleanup only needs local filesystem paths.
            lowered = raw.lower()
            if "://" in lowered:
                return None
            return Path(raw)

        def _safe_mesh_gen_dir(candidate: Path) -> Optional[Path]:
            try:
                resolved = candidate.resolve()
            except (OSError, RuntimeError):
                return None
            if resolved not in managed_dirs:
                return None
            if not resolved.is_dir():
                return None
            if not resolved.name.startswith("mesh_gen_"):
                return None
            if resolved == temp_base or temp_base not in resolved.parents:
                return None
            return resolved

        inputs = getattr(job_request, "inputs", None)
        if inputs is None and isinstance(job_request, dict):
            inputs = job_request.get("inputs", {})
        metadata = getattr(job_request, "metadata", None)
        if metadata is None and isinstance(job_request, dict):
            metadata = job_request.get("metadata", {})

        def iter_values(value: Any):
            if isinstance(value, dict):
                for nested in value.values():
                    yield from iter_values(nested)
            elif isinstance(value, (list, tuple, set)):
                for nested in value:
                    yield from iter_values(nested)
            else:
                yield value

        for container in (inputs, metadata):
            for item in iter_values(container):
                path = _to_local_path(item)
                if path is None:
                    continue
                for candidate_path in (path, *path.parents):
                    candidate = _safe_mesh_gen_dir(candidate_path)
                    if candidate:
                        parents.add(candidate)
                        break

        for directory in parents:
            try:
                shutil.rmtree(directory)
            except FileNotFoundError:
                pass
            except OSError:
                logger.warning("Failed to clean temporary input directory %s", directory, exc_info=True)
                continue
            self._unregister_managed_input_dir(directory)

    def _has_active_database_jobs(self) -> bool:
        """Check persisted queue state so another scheduler process cannot lose active inputs."""
        db_manager = getattr(getattr(self, "job_queue", None), "db_manager", None)
        if db_manager is None:
            raise RuntimeError("Job database is unavailable; cannot safely clean stale inputs")
        with db_manager.get_session() as session:
            return (
                session.query(JobModel)
                .filter(
                    JobModel.status.in_(
                        [DBJobStatus.QUEUED.value, DBJobStatus.PROCESSING.value]
                    )
                )
                .first()
                is not None
            )

    def _cleanup_stale_input_dirs(self, *, has_active_jobs: bool = False) -> None:
        """Remove orphaned mesh_gen_* input directories from previous crashed sessions.

        Only dirs untouched for several hours qualify: the API process may be
        holding dirs for jobs still queued when this scheduler starts, and
        deleting those breaks the job with a missing-file error.
        """
        if has_active_jobs:
            logger.info("Skipping stale mesh_gen cleanup while queued or processing jobs exist")
            return
        stale_after_seconds = 6 * 60 * 60
        now = time.time()
        temp_base = Path(tempfile.gettempdir())
        for entry in temp_base.iterdir():
            if entry.is_symlink() or not entry.is_dir() or not entry.name.startswith("mesh_gen_"):
                continue
            try:
                age = now - entry.stat().st_mtime
            except OSError:
                continue
            if age < stale_after_seconds:
                logger.debug(
                    "Skipping recent input dir (in flight): %s (%.0fs old)",
                    entry,
                    age,
                )
                continue
            try:
                shutil.rmtree(entry)
            except FileNotFoundError:
                continue
            except OSError:
                logger.warning("Failed to clean stale input dir %s", entry, exc_info=True)
                continue
            logger.debug("Cleaned stale input dir: %s", entry)

    async def _stop_worker_for_job(self, job_id: str, reason: str) -> bool:
        """Terminate the worker owning a job and release its resources."""
        current_jobs = getattr(self, "worker_current_job", {})
        worker_id = next(
            (wid for wid, current_job in current_jobs.items()
             if current_job == job_id),
            None,
        )
        if not worker_id:
            callback_id = getattr(self, "job_to_callback", {}).get(job_id)
            if callback_id:
                worker_id = next(
                    (wid for wid, cb in getattr(self, "worker_current_callback", {}).items()
                     if cb == callback_id),
                    None,
                )
        if not worker_id:
            return False

        callback_id = getattr(self, "worker_current_callback", {}).get(worker_id)
        with getattr(self, "result_lock", threading.Lock()):
            future = getattr(self, "pending_results", {}).pop(callback_id, None) if callback_id else None
            getattr(self, "job_to_callback", {}).pop(job_id, None)

        process = getattr(self, "workers", {}).get(worker_id)
        if process and process.is_alive():
            process.terminate()
            await asyncio.to_thread(process.join, 2.0)
            if process.is_alive():
                logger.warning(f"Worker {worker_id} did not terminate after SIGTERM; killing with SIGKILL")
                process.kill()
                await asyncio.to_thread(process.join, 1.0)

        await self._destroy_worker(worker_id)

        # Signal post-processing cancellation in case it started after worker returned
        self._cancel_requested_jobs.add(job_id)
        if job_id in self._active_postprocess_cancels:
            self._active_postprocess_cancels[job_id].set()

        if reason == "cancelled by user":
            await self.job_queue.cancel_job(job_id, force=True)
        else:
            await self.job_queue.fail_job(
                job_id, "Job processing timed out after 3600 seconds"
            )

        if future is not None and not future.done():
            future.set_result({
                "success": False,
                "error": reason,
                "job_id": job_id,
                "cancelled": reason == "cancelled by user",
            })
        return True

    def _get_model_id_for_job(self, job_request: JobRequest) -> str:
        """Get the model ID that will be used for processing this job"""
        feature = job_request.feature

        # Determine target model
        if job_request.model_preference:
            # Check if the preferred model exists and supports this feature
            if (
                job_request.model_preference in self.model_registry
                and job_request.model_preference in self.model_features.get(feature, [])
            ):
                return job_request.model_preference

        available_models = self.model_features.get(feature, [])
        if available_models:
            routing_inputs = dict(job_request.inputs or {})
            routing_inputs["available_gpu_count"] = len(self.gpu_monitor.get_gpu_status())
            preferred = ResourcePlanner.choose_model(
                self.model_registry,
                available_models,
                routing_inputs,
                explicit_model=None,
            )
            ordered = ([preferred] if preferred else []) + [m for m in available_models if m != preferred]
            first_viable = None
            job_inputs = job_request.inputs or {}
            for candidate in ordered:
                config = self.model_registry[candidate]
                if self.resource_planner.model_is_impossible(config, job_inputs):
                    continue
                if first_viable is None:
                    first_viable = candidate
                if self.resource_planner.plan(
                    config,
                    active_workers=self.resource_planner.cpu_worker_limit(len(self.workers)),
                    inputs=job_inputs,
                ) is not None:
                    return candidate
            return first_viable or ordered[0]

        # This shouldn't happen if _is_job_impossible was called first, but just in case
        logger.warning(
            f"No model available for feature {feature} in job {job_request.job_id}"
        )
        return "unknown"

    async def _find_or_create_worker_for_job(self, job_request: JobRequest) -> str:
        """Find an existing worker or create a new one for the job

        Returns:
            - worker_id (str): If a worker is available or created successfully
            - "NO_FEATURE": If no models support this feature
            - "WORKERS_BUSY": If all workers are busy and max workers reached
            - "NO_VRAM": If no VRAM is available for creating new workers
        """
        feature = job_request.feature

        if feature not in self.model_features:
            return "NO_FEATURE"

        # Determine target model
        target_model_id = None
        if job_request.model_preference:
            # Check if the preferred model exists and supports this feature
            if (
                job_request.model_preference in self.model_registry
                and job_request.model_preference in self.model_features.get(feature, [])
            ):
                target_model_id = job_request.model_preference
                logger.info(f"🎯 Job {job_request.job_id}: User explicitly requested model '{target_model_id}' for feature '{feature}'")
            else:
                logger.warning(
                    f"⚠️ Preferred model '{job_request.model_preference}' is NOT available in registry for feature '{feature}'. "
                    f"Available registered models for this feature: {self.model_features.get(feature, [])}"
                )

        if not target_model_id:
            available_models = self.model_features.get(feature, [])
            if not available_models:
                logger.error(f"No registered models support feature '{feature}'")
                return "NO_FEATURE"
            target_model_id = self._get_model_id_for_job(job_request)
            logger.info(
                f"Auto-selected model '{target_model_id}' for feature '{feature}' "
                "using deterministic quality-aware routing"
            )

        if not isinstance(job_request.metadata, dict):
            job_request.metadata = {}
        job_request.metadata["selected_model_id"] = target_model_id

        # Try to find existing available worker for this model
        if target_model_id in self.worker_assignments:
            worker_ids = self.worker_assignments[target_model_id]
            available_worker = await self._find_available_worker_async(worker_ids)
            if available_worker:
                logger.info(
                    f"Using existing worker {available_worker} for model {target_model_id}"
                )
                return available_worker

        model_config = self.model_registry[target_model_id]
        cpu_only = (model_config.get("capabilities") or {}).get("cpu_only") is True

        # CPU-only models do not depend on the visible GPU inventory.
        current_workers = len(self.worker_assignments.get(target_model_id, []))
        gpu_count = 1 if cpu_only else max(len(self.gpu_monitor.get_gpu_status()), 1)
        configured_max = self.model_max_workers.get(target_model_id, 1)
        max_workers = configured_max if cpu_only else max(configured_max, gpu_count)

        if current_workers >= max_workers:
            logger.info(
                f"Model {target_model_id} has reached max workers ({max_workers}), job will wait"
            )
            return "WORKERS_BUSY"

        # If the plan flagged this model for eviction (explicit model requested
        # but VRAM is tight because another model is resident on the GPU),
        # proactively evict idle workers to make room before attempting placement.
        job_plan = (
            (job_request.metadata or {}).get("plan", {})
            or (job_request.inputs or {}).get("plan", {})
            or {}
        )
        if job_plan.get("needs_eviction") and not cpu_only:
            required_vram = int(model_config.get("vram_requirement", 1024))
            evicted = await self._evict_lru_workers_to_free_vram(required_vram, model_config)
            if evicted:
                logger.info(
                    f"[EVICTION] Freed VRAM for explicit model '{target_model_id}' "
                    f"per needs_eviction plan flag"
                )

        job_inputs = job_request.inputs or {}
        required_vram = self.resource_planner._get_vram_requirement(model_config, job_inputs)
        resource_plan = self.resource_planner.plan(
            model_config,
            active_workers=self.resource_planner.cpu_worker_limit(len(self.workers)),
            inputs=job_inputs,
        )
        if resource_plan is None and not cpu_only:
            # Multi-GPU LRU eviction: if no GPU has enough free VRAM, evict idle workers
            # starting with the oldest idle (LRU) on the GPU where the new model will fit.
            caps = dict(model_config.get("capabilities") or {})
            low_vram_supported = (
                bool(caps.get("low_vram_supported"))
                or bool(caps.get("cpu_offload"))
                or "low_vram_requirement" in model_config
            )
            low_vram_req = int(model_config.get("low_vram_requirement") or 10240) if low_vram_supported else required_vram

            evicted = await self._evict_lru_workers_to_free_vram(required_vram, model_config)
            if not evicted and low_vram_supported and low_vram_req < required_vram:
                await self._evict_lru_workers_to_free_vram(low_vram_req, model_config)

            resource_plan = self.resource_planner.plan(
                model_config,
                active_workers=self.resource_planner.cpu_worker_limit(len(self.workers)),
                inputs=job_inputs,
            )
        if resource_plan is None:
            logger.info("No supported resource placement for model %s; job will wait", target_model_id)
            return "NO_VRAM"

        worker_id = await self._create_worker_for_model(
            target_model_id,
            resource_plan=resource_plan,
            job_inputs=job_request.inputs or {},
        )
        if worker_id:
            return worker_id
        else:
            return "MODEL_LOAD_FAILED"

    async def _create_worker_for_model(
        self,
        model_id: str,
        gpu_id: Optional[int] = None,
        resource_plan: Optional[ResourcePlan] = None,
        job_inputs: Optional[Dict[str, Any]] = None,
    ) -> Optional[str]:
        """Create a new worker for the specified model on the given GPU"""
        try:
            model_config = self.model_registry[model_id]
            if resource_plan is None:
                resource_plan = self.resource_planner.plan(
                    model_config,
                    active_workers=self.resource_planner.cpu_worker_limit(len(self.workers)),
                    inputs=job_inputs,
                )
                if resource_plan is None and not (model_config.get("capabilities") or {}).get("cpu_only"):
                    required_vram = self.resource_planner._get_vram_requirement(model_config, job_inputs)
                    await self._evict_lru_workers_to_free_vram(required_vram, model_config)
                    resource_plan = self.resource_planner.plan(
                        model_config,
                        active_workers=self.resource_planner.cpu_worker_limit(len(self.workers)),
                        inputs=job_inputs,
                    )
                if resource_plan is None:
                    return None

            allocated = []
            for plan_gpu, plan_vram in resource_plan.reservation_mb.items():
                if not self.gpu_monitor.allocate_vram(int(plan_gpu), int(plan_vram)):
                    # Attempt eviction of idle workers on this specific GPU
                    await self._ensure_vram_available(int(plan_vram), int(plan_gpu))
                    if not self.gpu_monitor.allocate_vram(int(plan_gpu), int(plan_vram)):
                        for allocated_gpu, allocated_vram in allocated:
                            self.gpu_monitor.deallocate_vram(allocated_gpu, allocated_vram)
                        logger.error(
                            "Failed to reserve %sMB on GPU %s for model %s",
                            plan_vram,
                            plan_gpu,
                            model_id,
                        )
                        return None
                allocated.append((int(plan_gpu), int(plan_vram)))

            primary_gpu = resource_plan.primary_gpu
            device_suffix = f"gpu{primary_gpu}" if primary_gpu is not None else "cpu"
            worker_count = len(self.worker_assignments.get(model_id, []))
            worker_id = f"worker_{model_id}_{device_suffix}_{worker_count}"

            worker_config = WorkerConfig(
                worker_id=worker_id,
                gpu_id=primary_gpu,
                gpu_ids=list(resource_plan.gpu_ids),
                resource_plan=resource_plan.as_dict(),
                model_config=model_config,
            )

            # Create communication queues
            job_queue = mp.Queue(maxsize=100)
            response_queue = mp.Queue()
            control_queue = mp.Queue()
            control_response_queue = mp.Queue()

            # Create and start worker process
            worker_process = mp.Process(
                target=model_worker_process,
                args=(
                    worker_config,
                    job_queue,
                    response_queue,
                    control_queue,
                    control_response_queue,
                ),
                name=worker_id,
            )

            # Store worker information
            self.workers[worker_id] = worker_process
            self.worker_configs[worker_id] = worker_config
            self.worker_queues[worker_id] = job_queue
            self.worker_response_queues[worker_id] = response_queue
            self.worker_control_queues[worker_id] = control_queue
            self.worker_control_response_queues[worker_id] = control_response_queue

            # Initialize worker as available
            self.worker_status[worker_id] = False
            self.worker_last_used[worker_id] = time.time()

            # Track assignment
            if model_id not in self.worker_assignments:
                self.worker_assignments[model_id] = []
            self.worker_assignments[model_id].append(worker_id)

            # Start process
            worker_process.start()

            # Wait for worker process to initialize and report model load status
            init_success = False
            start_wait = time.time()
            timeout_env = os.environ.get("FORMSH3D_MODEL_LOAD_TIMEOUT")
            if timeout_env:
                try:
                    max_load_timeout = float(timeout_env)
                except ValueError:
                    max_load_timeout = 1800.0
            elif any(k in model_id.lower() for k in ("trellis", "hunyuan", "pixal", "taoflow")):
                max_load_timeout = 1800.0
            else:
                max_load_timeout = 600.0
            error_reason = f"Worker {worker_id} terminated unexpectedly during model initialization"

            while time.time() - start_wait < max_load_timeout:
                # 1. Check response queue first before process status
                try:
                    init_resp = control_response_queue.get(block=False)
                    if isinstance(init_resp, WorkerResponse) and init_resp.msg_id == "init":
                        if init_resp.success:
                            init_success = True
                        else:
                            error_reason = init_resp.error or error_reason
                        break
                except queue.Empty:
                    pass

                # 2. Check if worker process terminated
                if not worker_process.is_alive():
                    worker_process.join(timeout=1.0)
                    # Check queue one final time after process exit in case response was buffered
                    try:
                        init_resp = control_response_queue.get(timeout=0.5)
                        if isinstance(init_resp, WorkerResponse) and init_resp.msg_id == "init":
                            if init_resp.success:
                                init_success = True
                            else:
                                error_reason = init_resp.error or error_reason
                    except Exception:
                        pass

                    # If still generic message, report the process exitcode and tail master.log
                    if not init_success and "terminated unexpectedly" in error_reason:
                        exit_code = worker_process.exitcode
                        hint = self._exit_code_hint(exit_code, worker_id)
                        
                        last_log_lines = ""
                        try:
                            master_log = Path(__file__).resolve().parents[2] / "logs" / "master.log"
                            if master_log.exists():
                                lines = master_log.read_text(encoding="utf-8", errors="replace").splitlines()
                                if lines:
                                    last_log_lines = "\nLast logs:\n" + "\n".join(lines[-10:])
                        except Exception:
                            pass
                        error_reason = f"Worker {worker_id} terminated unexpectedly (exitcode={exit_code}{hint}) during model initialization.{last_log_lines}"
                    break

                await asyncio.sleep(0.2)

            if (
                not init_success
                and worker_process.is_alive()
                and error_reason
                == f"Worker {worker_id} terminated unexpectedly during model initialization"
            ):
                # Preserve a specific child error; only use the timeout for a missing response.
                original_error = self.last_worker_error.get(model_id, "")
                if original_error:
                    error_reason = f"Model '{model_id}' failed to load: {original_error}"
                else:
                    error_reason = (
                        f"Worker {worker_id} timed out loading model '{model_id}' after {max_load_timeout:.0f}s. "
                        "Model download or weights loading took longer than expected."
                    )

            if not init_success:
                logger.error(
                    f"Worker {worker_id} failed during startup/model-load: {error_reason}"
                )
                self.last_worker_error[model_id] = error_reason
                self._remove_worker_tracking(worker_id, model_id, resource_plan.as_dict())
                if worker_process.is_alive():
                    worker_process.terminate()
                    worker_process.join(timeout=2.0)
                return None

            logger.info(
                f"Created worker {worker_id} for model {model_id} on "
                f"{'CPU' if primary_gpu is None else f'GPU {primary_gpu}'}"
            )

            return worker_id

        except Exception as e:
            logger.error(f"Error creating worker for model {model_id}: {e}")
            self.last_worker_error[model_id] = str(e)
            if "worker_id" in locals():
                self._remove_worker_tracking(
                    worker_id,
                    model_id,
                    resource_plan.as_dict() if resource_plan is not None else None,
                )
            elif resource_plan is not None:
                for plan_gpu, plan_vram in resource_plan.reservation_mb.items():
                    self.gpu_monitor.deallocate_vram(int(plan_gpu), int(plan_vram))
            return None

    async def _evict_lru_workers_to_free_vram(
        self, required_vram: int, model_config: Dict[str, Any]
    ) -> bool:
        """Smart multi-GPU LRU eviction:
        Finds the best GPU to accommodate the requested VRAM by evicting idle cached workers.
        If a secondary GPU already has free VRAM, no workers are evicted.
        If eviction is necessary, evicts workers in Least Recently Used (oldest idle) order.
        """
        gpu_status = self.gpu_monitor.get_gpu_status()
        if not gpu_status:
            return False

        current_time = time.time()
        gpu_candidates = []

        for gpu_info in gpu_status:
            gpu_id = int(gpu_info["id"])
            current_available = self.gpu_monitor.get_gpu_available_vram(gpu_id)

            if current_available >= required_vram:
                return True

            needed = required_vram - current_available

            idle_on_gpu = []
            current_jobs = getattr(self, "worker_current_job", {})
            for worker_id, is_busy in list(getattr(self, "worker_status", {}).items()):
                if not is_busy and current_jobs.get(worker_id) is None:
                    cfg = getattr(self, "worker_configs", {}).get(worker_id)
                    if not cfg:
                        continue
                    res_plan = getattr(cfg, "resource_plan", None)
                    res_mb = res_plan.get("reservation_mb") if isinstance(res_plan, dict) else {}
                    if not isinstance(res_mb, dict):
                        res_mb = {}
                    worker_gpu_id = getattr(cfg, "gpu_id", None)
                    worker_gpu_ids = getattr(cfg, "gpu_ids", None)
                    if not isinstance(worker_gpu_ids, (list, tuple)):
                        worker_gpu_ids = []
                    if (
                        worker_gpu_id == gpu_id
                        or gpu_id in worker_gpu_ids
                        or str(gpu_id) in res_mb
                        or gpu_id in res_mb
                    ):
                        last_used = getattr(self, "worker_last_used", {}).get(worker_id, current_time)
                        if not isinstance(last_used, (int, float)):
                            last_used = current_time
                        model_cfg = getattr(cfg, "model_config", {})
                        if not isinstance(model_cfg, dict):
                            model_cfg = {}
                        worker_vram = int(
                            res_mb.get(gpu_id)
                            or res_mb.get(str(gpu_id))
                            or model_cfg.get("vram_requirement", 1024)
                        )
                        idle_on_gpu.append((worker_id, last_used, worker_vram))

            # Oldest idle first (LRU)
            idle_on_gpu.sort(key=lambda x: x[1])
            reclaimable = sum(w[2] for w in idle_on_gpu)

            if current_available + reclaimable >= required_vram:
                oldest_use = idle_on_gpu[0][1] if idle_on_gpu else current_time
                gpu_candidates.append({
                    "gpu_id": gpu_id,
                    "available": current_available,
                    "needed": needed,
                    "idle_workers": idle_on_gpu,
                    "oldest_use": oldest_use,
                })

        if not gpu_candidates:
            logger.info(
                f"[LRU EVICTION] No GPU can satisfy {required_vram}MB VRAM even after evicting all idle models"
            )
            return False

        # Pick the GPU with oldest idle model or needing least memory
        gpu_candidates.sort(key=lambda c: (c["oldest_use"], c["needed"]))
        target_candidate = gpu_candidates[0]
        target_gpu_id = target_candidate["gpu_id"]

        logger.info(
            f"[LRU EVICTION] Selected GPU {target_gpu_id} for eviction (needs {target_candidate['needed']}MB freed) "
            f"to place '{model_config.get('model_id')}'"
        )

        for worker_id, last_used, worker_vram in target_candidate["idle_workers"]:
            cur_available = self.gpu_monitor.get_gpu_available_vram(target_gpu_id)
            if cur_available >= required_vram:
                break

            idle_secs = current_time - last_used
            w_cfg = self.worker_configs.get(worker_id)
            w_model = w_cfg.model_config.get("model_id") if w_cfg else "unknown"
            logger.info(
                f"[LRU EVICTION] Evicting idle model '{w_model}' (worker={worker_id}, GPU={target_gpu_id}) "
                f"idle for {idle_secs:.1f}s to free {worker_vram}MB VRAM"
            )
            try:
                await self._destroy_worker(worker_id)
            except Exception as e:
                logger.error(f"Error evicting worker {worker_id}: {e}")

        return self.gpu_monitor.get_gpu_available_vram(target_gpu_id) >= required_vram

    async def _ensure_vram_available(
        self, required_vram: int, target_gpu_id: Optional[int] = None
    ):
        """Ensure sufficient VRAM is available on target GPU by destroying idle workers if needed"""
        if target_gpu_id is not None:
            # Check specific GPU
            available_vram = self.gpu_monitor.get_gpu_available_vram(target_gpu_id)

            if available_vram >= required_vram:
                return  # Sufficient VRAM already available on target GPU

            logger.info(
                f"Freeing VRAM on GPU {target_gpu_id}: need {required_vram}MB, have {available_vram}MB"
            )

            # Find idle workers on the target GPU to destroy
            idle_workers = []
            current_time = time.time()
            current_jobs = getattr(self, "worker_current_job", {})

            for worker_id, is_busy in list(getattr(self, "worker_status", {}).items()):
                if not is_busy and current_jobs.get(worker_id) is None:
                    worker_config = getattr(self, "worker_configs", {}).get(worker_id)
                    if not worker_config:
                        continue
                    res_plan = getattr(worker_config, "resource_plan", None)
                    res_mb = res_plan.get("reservation_mb") if isinstance(res_plan, dict) else {}
                    if not isinstance(res_mb, dict):
                        res_mb = {}
                    worker_gpu_id = getattr(worker_config, "gpu_id", None)
                    worker_gpu_ids = getattr(worker_config, "gpu_ids", None)
                    if not isinstance(worker_gpu_ids, (list, tuple)):
                        worker_gpu_ids = []
                    if (
                        worker_gpu_id == target_gpu_id
                        or target_gpu_id in worker_gpu_ids
                        or str(target_gpu_id) in res_mb
                        or target_gpu_id in res_mb
                    ):
                        last_used = getattr(self, "worker_last_used", {}).get(worker_id, current_time)
                        if not isinstance(last_used, (int, float)):
                            last_used = current_time
                        idle_time = current_time - last_used
                        idle_workers.append((worker_id, idle_time))

            # Sort by idle time (longest idle first)
            idle_workers.sort(key=lambda x: x[1], reverse=True)

            # Destroy idle workers until we have enough VRAM on target GPU
            for worker_id, _ in idle_workers:
                current_available = self.gpu_monitor.get_gpu_available_vram(
                    target_gpu_id
                )
                if current_available >= required_vram:
                    break

                try:
                    # Get VRAM that will be freed by this worker
                    worker_config = self.worker_configs[worker_id]
                    model_config = worker_config.model_config
                    freed_vram = model_config.get("vram_requirement", 1024)

                    await self._destroy_worker(worker_id)

                    logger.info(
                        f"Destroyed idle worker {worker_id} on GPU {target_gpu_id}, freed {freed_vram}MB VRAM"
                    )

                except Exception as e:
                    logger.error(f"Error destroying idle worker {worker_id}: {e}")
        else:
            logger.warning(
                "_ensure_vram_available called without target_gpu_id - this should not happen in the new per-GPU logic"
            )

    async def _find_available_worker_async(self, worker_ids: List[str]) -> Optional[str]:
        """Async version that uses locks to prevent race conditions"""
        for worker_id in worker_ids:
            if worker_id not in self.worker_locks:
                self.worker_locks[worker_id] = asyncio.Lock()

            async with self.worker_locks[worker_id]:
                with self.worker_bookkeeping_lock:
                    proc = self.workers.get(worker_id)
                    if proc and proc.is_alive() and not self.worker_status.get(worker_id, False):
                        # Tentatively mark as busy to prevent race
                        self.worker_status[worker_id] = True
                        self.worker_last_used[worker_id] = time.time()
                        return worker_id
        return None

    async def _mark_worker_busy_async(
        self, worker_id: str, job_id: Optional[str] = None, callback_id: Optional[str] = None
    ):
        """Mark a worker as busy while holding its per-worker lock."""
        if worker_id not in self.worker_locks:
            self.worker_locks[worker_id] = asyncio.Lock()

        async with self.worker_locks[worker_id]:
            with self.worker_bookkeeping_lock:
                # Double-check worker is still available or was tentatively reserved for this job
                current_job = self.worker_current_job.get(worker_id)
                if current_job is not None and current_job != job_id:
                    return False  # Truly busy with another active job

                self.worker_status[worker_id] = True
                self.worker_last_used[worker_id] = time.time()
                if job_id is not None:
                    self.worker_current_job[worker_id] = job_id
                if callback_id is not None:
                    self.worker_current_callback[worker_id] = callback_id
                return True

    def _mark_worker_available(self, worker_id: str):
        """Mark a worker as available"""
        with self.worker_bookkeeping_lock:
            self.worker_status[worker_id] = False
            self.worker_last_used[worker_id] = time.time()
            job_id = self.worker_current_job.pop(worker_id, None)
            callback_id = self.worker_current_callback.pop(worker_id, None)
            if job_id:
                self.job_to_callback.pop(job_id, None)
            if callback_id:
                for j_id, cb_id in list(self.job_to_callback.items()):
                    if cb_id == callback_id:
                        self.job_to_callback.pop(j_id, None)

    def _handle_worker_responses(self):
        """Handle responses from worker processes (runs in separate thread)"""
        while self.running:
            try:
                # Check all response queues
                for worker_id, response_queue in self.worker_response_queues.items():
                    try:
                        callback_id, result = response_queue.get_nowait()
                        if callback_id == "__progress__" and isinstance(result, dict):
                            if self.main_event_loop and result.get("job_id"):
                                scaled = max(0.15, min(0.74, 0.15 + float(result.get("progress", 0.0)) * 0.59))
                                asyncio.run_coroutine_threadsafe(
                                    self.job_queue.update_job_progress(
                                        result["job_id"],
                                        scaled,
                                        stage=result.get("stage"),
                                        message=result.get("message"),
                                    ),
                                    self.main_event_loop,
                                )
                            continue
                        success = bool(result.get("success")) if isinstance(result, dict) else False
                        logger.info(
                            f"Worker {worker_id} response received: callback_id={callback_id} success={success}"
                        )

                        # Find corresponding future and mark worker as available
                        with self.result_lock:
                            if callback_id in self.pending_results:
                                future = self.pending_results.pop(callback_id)

                                # Mark worker as available again
                                self._mark_worker_available(worker_id)
                                logger.debug(f"Marked worker {worker_id} as available")

                                # If worker experienced any failure during load or inference,
                                # destroy it to release GPU memory immediately so another model can load
                                if not success and isinstance(result, dict):
                                    err_str = str(result.get("error", ""))
                                    logger.warning(
                                        f"Worker {worker_id} encountered failure; destroying worker to release GPU: {err_str}"
                                    )
                                    if self.main_event_loop:
                                        self.main_event_loop.call_soon_threadsafe(
                                            lambda wid=worker_id: asyncio.create_task(self._destroy_worker(wid))
                                        )

                                # Set result in event loop
                                if self.main_event_loop and not future.done():
                                    try:
                                        self.main_event_loop.call_soon_threadsafe(
                                            future.set_result, result
                                        )
                                        logger.debug(
                                            f"Set future result for callback {callback_id}"
                                        )
                                    except asyncio.InvalidStateError:
                                        pass
                                else:
                                    logger.warning(
                                        f"Cannot set future result: main_event_loop={self.main_event_loop}, future.done()={future.done()}"
                                    )
                            else:
                                logger.warning(
                                    f"Callback ID {callback_id} not found in pending results"
                                )

                    except queue.Empty:
                        continue

                time.sleep(0.01)  # Small delay to prevent busy waiting

            except Exception as e:
                logger.error(f"Error handling worker responses: {e}")
                time.sleep(0.1)

    async def _send_control_message(
        self, worker_id: str, msg_type: str, data: Any = None, timeout: float = 10.0
    ) -> WorkerResponse:
        """Send a control message to a worker and wait for response"""
        if worker_id not in self.worker_control_queues:
            raise Exception(f"Worker {worker_id} not found")

        msg = WorkerMessage(msg_type, data)

        # Send message
        self.worker_control_queues[worker_id].put(msg)

        # Wait for response
        start_time = time.time()
        while time.time() - start_time < timeout:
            try:
                response = self.worker_control_response_queues[worker_id].get_nowait()
                if response.msg_id == msg.msg_id:
                    return response
            except queue.Empty:
                await asyncio.sleep(0.01)

        raise TimeoutError(f"Timeout waiting for response from worker {worker_id}")

    async def _cleanup_idle_workers(self):
        """Cleanup idle workers periodically when their idle time exceeds model cache TTL"""
        while self.running:
            try:
                ttl = get_model_cache_ttl_seconds()
                current_time = time.time()

                workers_to_destroy = []

                for worker_id, is_busy in list(self.worker_status.items()):
                    if not is_busy:
                        last_used = self.worker_last_used.get(worker_id, current_time)
                        idle_time = current_time - last_used

                        # If idle time exceeds TTL, evict worker to free GPU VRAM
                        if ttl > 0 and idle_time >= ttl:
                            workers_to_destroy.append((worker_id, idle_time))
                        elif ttl <= 0 and idle_time > 1:
                            workers_to_destroy.append((worker_id, idle_time))

                # Destroy expired idle workers
                for worker_id, idle_time in workers_to_destroy:
                    try:
                        worker_config = self.worker_configs.get(worker_id)
                        m_id = worker_config.model_config.get("model_id") if worker_config else "unknown"
                        gpu_label = f"GPU {worker_config.gpu_id}" if worker_config and worker_config.gpu_id is not None else "CPU"
                        logger.info(
                            f"[MODEL TTL EXPIRED] Evicting idle worker {worker_id} (model={m_id}, {gpu_label}) "
                            f"after {idle_time:.1f}s idle (TTL={ttl:.1f}s)"
                        )
                        await self._destroy_worker(worker_id)
                    except Exception as e:
                        logger.error(f"Error cleaning up expired worker {worker_id}: {e}")

                # Wait between cleanup cycles
                sleep_time = min(max(5.0, ttl / 2.0), 30.0) if ttl > 0 else 5.0
                await asyncio.sleep(sleep_time)

            except Exception as e:
                logger.error(f"Error in idle worker cleanup: {e}")
                await asyncio.sleep(10)  # Wait longer on error

    @staticmethod
    def _exit_code_hint(exit_code: int | None, worker_id: str = "") -> str:
        """Return an actionable crash hint for fatal worker exit codes."""
        if exit_code in (-9, 137):
            return " (SIGKILL: OS Out-of-Memory / OOM Killer)"
        if exit_code in (-11, 139):
            return " (SIGSEGV: Segmentation Fault)"
        if exit_code in (-4, 132):
            if "stable_fast_3d" in str(worker_id):
                return (
                    " (SIGILL: uv_unwrapper native extension incompatible with host CPU — "
                    "rebuild with: pip install --no-build-isolation --no-deps --force-reinstall "
                    "./backend/thirdparty/StableFast3D/uv_unwrapper)"
                )
            return " (SIGILL: native C++/CUDA extension incompatible with host CPU — rebuild extension from source)"
        return ""

    async def _cleanup_dead_workers(self, run_once: bool = False):
        """Periodically check for and clean up dead worker processes"""
        while self.running or run_once:
            try:
                dead_workers = []
                for worker_id, process in list(self.workers.items()):
                    if not process.is_alive():
                        dead_workers.append(worker_id)

                for worker_id in dead_workers:
                    process = self.workers.get(worker_id)
                    exitcode = process.exitcode if process is not None else None
                    logger.error(
                        f"Worker {worker_id} died unexpectedly (PID {getattr(process, 'pid', 'unknown')}, exitcode {exitcode})"
                    )
                    try:
                        job_id = self.worker_current_job.get(worker_id)
                        callback_id = self.worker_current_callback.get(worker_id)
                        if not callback_id and job_id:
                            callback_id = self.job_to_callback.get(job_id)

                        # Clean up pending future for this dead worker's job
                        fut = None
                        with self.result_lock:
                            if callback_id:
                                fut = self.pending_results.pop(callback_id, None)
                            if job_id:
                                self.job_to_callback.pop(job_id, None)

                        hint = self._exit_code_hint(exitcode, worker_id)
                        if fut is not None and not fut.done():
                            try:
                                fut.set_result({
                                    "success": False,
                                    "error": f"Worker {worker_id} terminated unexpectedly (exitcode {exitcode}{hint}) during execution",
                                    "job_id": job_id,
                                })
                            except asyncio.InvalidStateError:
                                pass

                        # Mark worker unavailable and clean up process/VRAM exactly once
                        self._mark_worker_available(worker_id)
                        await self._destroy_worker(worker_id)

                        if job_id:
                            try:
                                await self.job_queue.fail_job(
                                    job_id,
                                    f"Worker {worker_id} terminated unexpectedly (exitcode {exitcode}{hint})",
                                )
                            except Exception as e:
                                logger.error(
                                    f"Failed to mark job {job_id} as failed after worker {worker_id} died: {e}"
                                )
                    except Exception as e:
                        logger.error(f"Error cleaning up dead worker {worker_id}: {e}")

                if run_once:
                    break
                await asyncio.sleep(5.0)

            except Exception as e:
                logger.error(f"Error in dead worker cleanup: {e}")
                if run_once:
                    break
                await asyncio.sleep(10)

    async def _job_queue_cleanup_loop(self):
        """Periodically clean up expired jobs in the job queue"""
        while self.running:
            try:
                expired_job_ids = await self.job_queue.cleanup_expired_jobs()
                for expired_job_id in expired_job_ids:
                    job = await self.job_queue.get_job(expired_job_id)
                    if not job:
                        continue
                    await self._stop_worker_for_job(expired_job_id, "timeout")
                    await self.job_queue.fail_job(
                        expired_job_id,
                        "Job processing timed out after 3600 seconds",
                    )
                    self._cleanup_temporary_inputs(job)
                if not self._has_active_database_jobs():
                    self._cleanup_stale_input_dirs()
                await asyncio.sleep(60)  # Check every minute
            except Exception as e:
                logger.error(f"Error in job queue cleanup: {e}")
                await asyncio.sleep(60)

    def _remove_worker_tracking(
        self,
        worker_id: str,
        model_id: str,
        resource_plan: Optional[Dict[str, Any]] = None,
    ):
        """Remove worker from all tracking dictionaries"""
        self.workers.pop(worker_id, None)
        self.worker_configs.pop(worker_id, None)
        self.worker_queues.pop(worker_id, None)
        self.worker_response_queues.pop(worker_id, None)
        self.worker_control_queues.pop(worker_id, None)
        self.worker_control_response_queues.pop(worker_id, None)
        self.worker_status.pop(worker_id, None)
        self.worker_last_used.pop(worker_id, None)
        self.worker_current_job.pop(worker_id, None)
        self.worker_current_callback.pop(worker_id, None)
        if model_id in self.worker_assignments:
            if worker_id in self.worker_assignments[model_id]:
                self.worker_assignments[model_id].remove(worker_id)
            if not self.worker_assignments[model_id]:
                del self.worker_assignments[model_id]
        for plan_gpu, plan_vram in (resource_plan or {}).get("reservation_mb", {}).items():
            self.gpu_monitor.deallocate_vram(int(plan_gpu), int(plan_vram))

    async def _destroy_worker(self, worker_id: str):
        """Destroy a worker process"""
        if worker_id not in self.workers:
            return

        try:
            # Remove from worker assignments first
            worker_config = self.worker_configs.get(worker_id)
            if not worker_config:
                self.workers.pop(worker_id, None)
                return

            model_id = worker_config.model_config["model_id"]
            gpu_id = worker_config.gpu_id
            resource_plan = worker_config.resource_plan or {
                "reservation_mb": {
                    gpu_id: worker_config.model_config.get("vram_requirement", 1024)
                }
            }

            if model_id in self.worker_assignments:
                if worker_id in self.worker_assignments[model_id]:
                    self.worker_assignments[model_id].remove(worker_id)

                # If no workers left for this model, remove the entry
                if not self.worker_assignments[model_id]:
                    del self.worker_assignments[model_id]

            # Send shutdown message
            try:
                await self._send_control_message(
                    worker_id, WorkerMessage.Type.SHUTDOWN, timeout=5.0
                )
            except Exception:
                pass  # Ignore timeout/communication errors during shutdown

            # Terminate the process
            process = self.workers.pop(worker_id, None)
            if process:
                await asyncio.to_thread(process.join, 5.0)
                if process.is_alive():
                    logger.warning(f"Force terminating worker {worker_id}")
                    process.terminate()
                    await asyncio.to_thread(process.join, 2.0)
                    if process.is_alive():
                        process.kill()

            # Deallocate exact reservations, including multi-GPU plans.
            for plan_gpu, plan_vram in resource_plan.get("reservation_mb", {}).items():
                self.gpu_monitor.deallocate_vram(int(plan_gpu), int(plan_vram))

            # Cleanup all tracking data
            self.worker_configs.pop(worker_id, None)
            self.worker_queues.pop(worker_id, None)
            self.worker_response_queues.pop(worker_id, None)
            self.worker_control_queues.pop(worker_id, None)
            self.worker_control_response_queues.pop(worker_id, None)
            self.worker_status.pop(worker_id, None)
            self.worker_last_used.pop(worker_id, None)
            self.worker_current_job.pop(worker_id, None)
            self.worker_current_callback.pop(worker_id, None)

            logger.info(
                f"Worker {worker_id} destroyed and cleaned up; released resource plan {resource_plan.get('reservation_mb', {})}"
            )

        except Exception as e:
            logger.error(f"Error destroying worker {worker_id}: {e}")

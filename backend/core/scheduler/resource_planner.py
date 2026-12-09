
"""GPU/CPU resource planning for ForMesh3D."""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import torch
except ImportError:
    torch = None

logger = logging.getLogger(__name__)


def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except (TypeError, ValueError):
        return default


def cpu_count() -> int:
    return max(1, os.cpu_count() or 1)


def cpu_threads_for_workers(active_workers: int = 1) -> int:
    explicit = _env_int("FORMSH3D_CPU_THREADS", 0)
    if explicit:
        return explicit
    cores = cpu_count()
    # Allocate all available cores (or min(8, cpu_count)) to the worker rather than dividing into 1 thread
    return max(1, min(8, cores) if cores >= 8 else cores)


def configure_cpu_runtime(threads: Optional[int] = None, optimize_for_throughput: bool = False) -> int:
    explicit = _env_int("FORMSH3D_CPU_THREADS", 0)
    if optimize_for_throughput or threads is None or int(threads) <= 0:
        threads = explicit if explicit > 0 else (os.cpu_count() or 8)
    threads = max(1, int(threads))
    threads_str = str(threads)
    os.environ["OMP_NUM_THREADS"] = threads_str
    os.environ["MKL_NUM_THREADS"] = threads_str
    os.environ["OPENBLAS_NUM_THREADS"] = threads_str
    os.environ["NUMEXPR_NUM_THREADS"] = threads_str
    os.environ["VECLIB_MAXIMUM_THREADS"] = threads_str
    if torch is not None:
        try:
            torch.set_num_threads(threads)
        except Exception:
            logger.debug("Unable to set torch CPU thread count", exc_info=True)
        try:
            if hasattr(torch, "set_num_interop_threads"):
                torch.set_num_interop_threads(max(1, min(4, threads)))
        except Exception:
            pass
    return threads


@dataclass(frozen=True)
class ResourcePlan:
    kind: str
    gpu_ids: Tuple[int, ...]
    primary_gpu: Optional[int]
    reservation_mb: Dict[int, int]
    max_memory_mb: Dict[str, int]
    cpu_threads: int
    strategy: str
    reason: str

    @property
    def is_multi_gpu(self) -> bool:
        return len(self.gpu_ids) > 1

    def as_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "gpu_ids": list(self.gpu_ids),
            "primary_gpu": self.primary_gpu,
            "reservation_mb": dict(self.reservation_mb),
            "max_memory_mb": dict(self.max_memory_mb),
            "cpu_threads": self.cpu_threads,
            "strategy": self.strategy,
            "reason": self.reason,
        }


def supports_multi_gpu(capabilities: Dict[str, Any]) -> bool:
    """Return true only for the explicitly supported placement strategies."""
    strategy = str(capabilities.get("multi_gpu_strategy") or "accelerate_component_dispatch")
    return capabilities.get("multi_gpu") is True and strategy in {
        "accelerate_component_dispatch",
        "accelerate_auto_device_map",
    }


class ResourcePlanner:
    def __init__(self, gpu_monitor: Any, safety_margin_mb: Optional[int] = None):
        self.gpu_monitor = gpu_monitor
        self.safety_margin_mb = (
            max(256, int(safety_margin_mb))
            if safety_margin_mb is not None
            else max(256, _env_int("VRAM_SAFETY_MARGIN_MB", 1024))
        )

    def gpu_capacity_snapshot(self) -> List[Dict[str, Any]]:
        result = []
        for gpu in self.gpu_monitor.get_gpu_status():
            gpu_id = int(gpu["id"])
            result.append(
                {
                    "id": gpu_id,
                    "name": gpu.get("name", f"GPU {gpu_id}"),
                    "total_mb": int(gpu.get("memory_total", 0)),
                    "free_mb": int(gpu.get("memory_free", 0)),
                    "available_mb": int(self.gpu_monitor.get_gpu_available_vram(gpu_id)),
                }
            )
        return result

    @staticmethod
    def _get_vram_requirement(model_config: Dict[str, Any], inputs: Optional[Dict[str, Any]] = None) -> int:
        """Get VRAM requirement for a model, considering per-resolution settings from inputs.

        Resolution is read from job inputs first (e.g. ``sdf_resolution`` for Direct3D-S2,
        ``octree_resolution`` for Hunyuan3D 2.1), then from the model's ``default_parameters``
        in models.yaml so the check works even when the UI hasn't sent an explicit value.
        Falls back to the model's flat ``vram_requirement`` when neither is available.
        """
        # Collect candidate resolution values from inputs and yaml defaults
        resolution = None
        if inputs:
            model_parameters = inputs.get("model_parameters")
            if isinstance(model_parameters, dict):
                resolution = model_parameters.get("sdf_resolution") or model_parameters.get("octree_resolution")
            resolution = resolution or inputs.get("sdf_resolution") or inputs.get("octree_resolution")
        if resolution is None:
            defaults = model_config.get("default_parameters") or {}
            resolution = defaults.get("sdf_resolution") or defaults.get("octree_resolution")
        if resolution is not None:
            per_res = model_config.get("vram_requirements_per_resolution") or {}
            if str(resolution) in per_res:
                return int(per_res[str(resolution)])
        # Fall back to model's default vram_requirement
        return max(1, int(model_config.get("vram_requirement", 1024)))

    def model_is_impossible(self, model_config: Dict[str, Any], inputs: Optional[Dict[str, Any]] = None) -> bool:
        # Manifest VRAM values are advisory estimates; allow trial inference and
        # report capacity pressure through the planner/worker logs instead.
        return False

    def plan(self, model_config: Dict[str, Any], active_workers: int = 1, inputs: Optional[Dict[str, Any]] = None) -> Optional[ResourcePlan]:
        required = self._get_vram_requirement(model_config, inputs)
        caps = dict(model_config.get("capabilities") or {})
        threads = cpu_threads_for_workers(active_workers)
        if caps.get("cpu_only") is True:
            return ResourcePlan(
                kind="cpu",
                gpu_ids=(),
                primary_gpu=None,
                reservation_mb={},
                max_memory_mb={},
                cpu_threads=threads,
                strategy="cpu_only",
                reason="Model manifest requires CPU-only inference.",
            )

        snapshot = sorted(
            self.gpu_capacity_snapshot(),
            key=lambda item: item["available_mb"],
            reverse=True,
        )
        if not snapshot:
            return None

        for gpu in snapshot:
            if gpu["available_mb"] >= required:
                return ResourcePlan(
                    kind="single_gpu",
                    gpu_ids=(gpu["id"],),
                    primary_gpu=gpu["id"],
                    reservation_mb={gpu["id"]: required},
                    max_memory_mb={str(gpu["id"]): gpu["available_mb"]},
                    cpu_threads=threads,
                    strategy="single_gpu",
                    reason="Model fits on one GPU.",
                )

        if supports_multi_gpu(caps):
            aggregate = sum(g["available_mb"] for g in snapshot)
            if aggregate >= required:
                selected = []
                remaining = required
                for gpu in snapshot:
                    if remaining <= 0:
                        break
                    take = min(int(gpu["available_mb"]), remaining)
                    if take > 0:
                        selected.append((gpu, take))
                        remaining -= take

                if remaining <= 0 and len(selected) >= 2:
                    reservation = {int(gpu["id"]): int(take) for gpu, take in selected}
                    # Reservations enforce scheduler exclusivity; Accelerate needs each
                    # selected GPU's usable capacity to shard large layers correctly.
                    max_memory = {
                        str(gpu["id"]): int(gpu["available_mb"])
                        for gpu, _ in selected
                    }

                    try:
                        import psutil
                        cpu_memory = max(4096, int(psutil.virtual_memory().available / (1024 * 1024) * 0.8))
                    except Exception:
                        cpu_memory = 4096
                    max_memory["cpu"] = _env_int("FORMSH3D_CPU_OFFLOAD_MB", cpu_memory)

                    gpu_ids = tuple(int(gpu["id"]) for gpu, _ in selected)
                    return ResourcePlan(
                        kind="multi_gpu",
                        gpu_ids=gpu_ids,
                        primary_gpu=gpu_ids[0],
                        reservation_mb=reservation,
                        max_memory_mb=max_memory,
                        cpu_threads=threads,
                        strategy=str(caps.get("multi_gpu_strategy") or "accelerate_component_dispatch"),
                        reason="Single-GPU placement unavailable; using declared multi-GPU strategy.",
                    )

        # Low-VRAM / offload mode on single GPU
        low_vram_supported = (
            bool(caps.get("low_vram_supported"))
            or bool(caps.get("cpu_offload"))
            or "low_vram_requirement" in model_config
        )
        if low_vram_supported:
            low_vram_req = int(model_config.get("low_vram_requirement") or 10240)
            for gpu in snapshot:
                if gpu["available_mb"] >= low_vram_req:
                    try:
                        import psutil
                        cpu_memory = max(4096, int(psutil.virtual_memory().available / (1024 * 1024) * 0.8))
                    except Exception:
                        cpu_memory = 4096
                    max_mem = {
                        str(gpu["id"]): gpu["available_mb"],
                        "cpu": _env_int("FORMSH3D_CPU_OFFLOAD_MB", cpu_memory),
                    }
                    return ResourcePlan(
                        kind="single_gpu",
                        gpu_ids=(gpu["id"],),
                        primary_gpu=gpu["id"],
                        reservation_mb={gpu["id"]: low_vram_req},
                        max_memory_mb=max_mem,
                        cpu_threads=threads,
                        strategy="single_gpu_low_vram",
                        reason="Model fits on one GPU using low-VRAM/offload mode.",
                    )

        # Best-effort single-GPU inference is the final fallback. Keep it after
        # declared multi-GPU and low-VRAM/offload strategies so those paths are reachable.
        if not any(gpu["available_mb"] >= required for gpu in snapshot):
            gpu = snapshot[0]
            if gpu["available_mb"] > 0:
                logger.warning(
                    "Model %s estimates %dMB VRAM, but GPU %s has %dMB available; attempting inference may cause CUDA OOM",
                    model_config.get("model_id") or model_config.get("name", "unknown"),
                    required,
                    gpu["id"],
                    gpu["available_mb"],
                )
                return ResourcePlan(
                    "single_gpu",
                    (gpu["id"],),
                    gpu["id"],
                    {gpu["id"]: gpu["available_mb"]},
                    {str(gpu["id"]): gpu["available_mb"]},
                    threads,
                    "single_gpu_overcommit",
                    "VRAM estimate exceeded; attempting with available GPU memory.",
                )

        return None


    @staticmethod
    def cpu_worker_limit(requested: Optional[int] = None) -> int:
        """Resolve a safe CPU worker cap from hardware and optional override."""
        override = _env_int("FORMSH3D_CPU_WORKERS", 0)
        if override:
            return max(1, min(cpu_count(), override))
        if requested:
            return max(1, min(cpu_count(), int(requested)))
        return cpu_count()

    @staticmethod
    def choose_model(
        model_registry: Dict[str, Dict[str, Any]],
        feature_models: Sequence[str],
        inputs: Optional[Dict[str, Any]] = None,
        explicit_model: Optional[str] = None,
    ) -> Optional[str]:
        inputs = inputs or {}
        if explicit_model and explicit_model in feature_models:
            return explicit_model

        quality = str(inputs.get("quality") or inputs.get("meshQuality") or "").lower()
        multiview = (
            bool(inputs.get("multiview_input") or inputs.get("multiview"))
            or len(inputs.get("image_paths") or []) > 1
            or len(inputs.get("images") or []) > 1
        )
        texture = bool(inputs.get("texture") or inputs.get("texture_generation") or inputs.get("texture_image_path"))
        target_polycount = int(inputs.get("target_polycount", 0) or 0)

        def score(model_id: str):
            config = model_registry.get(model_id, {})
            caps = config.get("capabilities") or {}
            points = int(caps.get("quality_priority", 0) or 0)
            if multiview:
                points += 100 if caps.get("multiview_input") else -200
            if texture:
                points += 60 if caps.get("texture_generation") else -20
                points += 20 if caps.get("native_pbr") else 0
            if quality in {"high", "ultra"}:
                points += 20 if caps.get("raw_mesh") else 0
                points += 15 if caps.get("high_fidelity_geometry") else 0
                if caps.get("latency_class") == "quality":
                    points += 25
            if target_polycount > 100000 and caps.get("high_fidelity_geometry"):
                points += 30
            return (points, -int(config.get("vram_requirement", 0) or 0))

        return sorted(feature_models, key=score, reverse=True)[0] if feature_models else None


def dispatch_pipeline_across_gpus(
    pipeline: Any,
    resource_plan: ResourcePlan,
    offload_dir: Optional[str] = None,
) -> Dict[str, Any]:
    if not resource_plan.is_multi_gpu:
        return {"applied": False, "reason": "single_gpu_plan"}

    gpu_ids = list(resource_plan.gpu_ids)
    if len(gpu_ids) < 2:
        return {"applied": False, "reason": "fewer_than_two_gpu_ids"}

    max_memory: Dict[Any, int] = {}
    for key, value in resource_plan.max_memory_mb.items():
        if str(key).isdigit():
            max_memory[int(key)] = int(value)
        elif str(key) in {"cpu", "disk"}:
            max_memory[str(key)] = int(value)

    # Prefer Accelerate's layer-level map for a torch module. Pass the actual
    # reserved budgets; inferring without max_memory can ignore the scheduler's
    # decision and put the whole model on the default CUDA device.
    try:
        from accelerate import dispatch_model, infer_auto_device_map
        if callable(getattr(pipeline, "named_parameters", None)):
            device_map = infer_auto_device_map(
                pipeline,
                max_memory=max_memory or None,
            )
            assigned_gpus = sorted({
                int(device) for device in device_map.values()
                if isinstance(device, int) or (isinstance(device, str) and device.isdigit())
            })
            if len(assigned_gpus) >= 2:
                dispatch_model(pipeline, device_map=device_map, offload_dir=offload_dir)
                return {
                    "applied": True,
                    "strategy": "accelerate_auto_device_map",
                    "gpu_ids": assigned_gpus,
                    "device_map": str(device_map),
                }
            logger.warning(
                "Accelerate device map selected fewer than two GPUs (%s); trying component dispatch",
                device_map,
            )
    except ImportError:
        logger.debug("accelerate is not installed; falling back to component dispatch")
    except Exception as e:
        logger.warning("Accelerate auto-dispatch failed (%s); trying component dispatch", e)

    # Component placement is only reported successful when every component was
    # moved and at least two selected GPUs are actually used.
    models_dict = getattr(pipeline, "models", None)
    if isinstance(models_dict, dict) and models_dict:
        device_map: Dict[str, str] = {}
        failures = []
        for idx, (name, model) in enumerate(models_dict.items()):
            target_gpu = gpu_ids[idx % len(gpu_ids)]
            target_device = f"cuda:{target_gpu}"
            if model is None:
                continue
            if not callable(getattr(model, "to", None)):
                failures.append(f"{name}: no .to(device) method")
                continue
            try:
                model.to(target_device)
                device_map[name] = target_device
            except Exception as m_err:
                failures.append(f"{name}: {m_err}")
                logger.warning("Could not dispatch pipeline submodel %s to %s: %s", name, target_device, m_err)
        used_gpus = {
            int(device.split(":", 1)[1])
            for device in device_map.values()
            if device.startswith("cuda:")
        }
        if failures or len(used_gpus) < 2:
            raise RuntimeError(
                "Multi-GPU resource plan could not be applied to every pipeline component; "
                f"used_gpus={sorted(used_gpus)}, errors={failures}"
            )
        return {
            "applied": True,
            "strategy": "accelerate_component_dispatch",
            "gpu_ids": sorted(used_gpus),
            "device_map": str(device_map),
        }

    if callable(getattr(pipeline, "named_children", None)):
        try:
            children = list(pipeline.named_children())
            if children:
                device_map = {}
                failures = []
                for idx, (name, child) in enumerate(children):
                    target_gpu = gpu_ids[idx % len(gpu_ids)]
                    target_device = f"cuda:{target_gpu}"
                    if not callable(getattr(child, "to", None)):
                        failures.append(f"{name}: no .to(device) method")
                        continue
                    try:
                        child.to(target_device)
                        device_map[name] = target_device
                    except Exception as m_err:
                        failures.append(f"{name}: {m_err}")
                        logger.warning("Could not dispatch child module %s to %s: %s", name, target_device, m_err)
                used_gpus = {
                    int(device.split(":", 1)[1])
                    for device in device_map.values()
                    if device.startswith("cuda:")
                }
                if failures or len(used_gpus) < 2:
                    raise RuntimeError(
                        "Multi-GPU resource plan could not be applied to every child module; "
                        f"used_gpus={sorted(used_gpus)}, errors={failures}"
                    )
                return {
                    "applied": True,
                    "strategy": "accelerate_component_dispatch",
                    "gpu_ids": sorted(used_gpus),
                    "device_map": str(device_map),
                }
        except Exception as e:
            logger.warning("Could not dispatch children of pipeline: %s", e)

    raise RuntimeError(
        "Multi-GPU resource plan was selected, but the model exposes no dispatchable components."
    )

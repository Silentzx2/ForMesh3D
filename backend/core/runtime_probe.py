"""Runtime capability probe for system resources, GPU VRAM, and manifest adapters."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

import psutil

try:
    import torch
except ImportError:
    torch = None

logger = logging.getLogger(__name__)


def _get_models_yaml_path(custom_path: Optional[str] = None) -> Path:
    """Resolve the canonical model manifest path."""
    if custom_path:
        return Path(custom_path).expanduser().resolve()
    default_path = Path(__file__).resolve().parent.parent / "config" / "models.yaml"
    if default_path.exists():
        return default_path
    candidate = Path.cwd() / "backend" / "config" / "models.yaml"
    if candidate.exists():
        return candidate
    return default_path


def _model_value(model_config: Any, key: str, default=None):
    if isinstance(model_config, dict):
        return model_config.get(key, default)
    return getattr(model_config, key, default)


def _iter_models(models_data: Dict[str, Any]):
    if not isinstance(models_data, dict):
        return
    for feature_models in models_data.values():
        if not isinstance(feature_models, dict):
            continue
        for model_id, model_config in feature_models.items():
            yield model_id, model_config


def _has_adapter(model_config: Any) -> bool:
    adapter = _model_value(model_config, "adapter")
    return (
        isinstance(adapter, dict)
        and isinstance(adapter.get("module"), str)
        and bool(adapter["module"])
        and isinstance(adapter.get("class"), str)
        and bool(adapter["class"])
    )


def _load_manifest(models_yaml_path: Optional[str] = None) -> Dict[str, Any]:
    path = _get_models_yaml_path(models_yaml_path)
    if not path.is_file():
        return {}
    try:
        from core.config import load_models_config
    except ImportError:
        from backend.core.config import load_models_config
    models = load_models_config(str(path))
    if not models:
        logger.warning("Canonical model manifest could not be loaded from %s", path)
    return models


def _get_installed_adapters(models_data: Optional[Dict[str, Any]] = None) -> List[str]:
    """List model IDs whose adapter import target is declared in models.yaml."""
    models = models_data if models_data is not None else _load_manifest()
    return [
        model_id
        for model_id, config in _iter_models(models) or []
        if _has_adapter(config)
    ]


def _is_license_optin_satisfied(
    model_id: str,
    license_optins: Dict[str, bool],
    requires_optin: bool,
) -> bool:
    if not license_optins:
        return not requires_optin
    if model_id in license_optins:
        return bool(license_optins[model_id])
    for key, accepted in license_optins.items():
        if key == model_id or model_id.startswith(f"{key}_") or f"_{key}_" in model_id or model_id.startswith(key):
            return bool(accepted)
    return not requires_optin


def _get_enabled_adapters(
    models_data: Dict[str, Any],
    license_optins: Dict[str, bool],
) -> List[str]:
    """List enabled manifest models that satisfy their license opt-in."""
    enabled = []
    for model_id, config in _iter_models(models_data) or []:
        if not _model_value(config, "enabled", True) or not _has_adapter(config):
            continue
        requires_optin = bool(
            _model_value(config, "requires_license_optin", False)
            or _model_value(config, "license_required", False)
            or _model_value(config, "license_optin_required", False)
        )
        if _is_license_optin_satisfied(model_id, license_optins, requires_optin):
            enabled.append(model_id)
    return enabled


def probe_runtime(
    models_yaml_path: Optional[str] = None,
    license_optins: Optional[Dict[str, bool]] = None,
    loaded_models: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Probe system resources, GPU/VRAM state, and manifest-defined model availability."""
    optins = dict(license_optins or {})
    has_cuda = False
    cuda_device_name: Optional[str] = None
    total_vram_gb: Optional[float] = None
    free_vram_gb: Optional[float] = None
    aggregate_free_vram_gb: Optional[float] = None
    max_free_vram_gb: Optional[float] = None
    gpu_count = 0
    gpu_devices: List[Dict[str, Any]] = []
    peak_vram_gb_last_run: Optional[float] = None
    cuda_version: Optional[str] = None
    torch_version = "not_installed"

    if torch is not None:
        torch_version = getattr(torch, "__version__", "not_installed")
        if hasattr(torch, "cuda") and torch.cuda.is_available():
            has_cuda = True
            cuda_version = getattr(torch.version, "cuda", None)
            try:
                gpu_count = torch.cuda.device_count()
            except Exception:
                gpu_count = 1
            aggregate_free = 0
            aggregate_total = 0
            max_free = 0
            for index in range(gpu_count):
                try:
                    device_name = torch.cuda.get_device_name(index)
                    if cuda_device_name is None:
                        cuda_device_name = device_name
                    free_bytes, total_bytes = torch.cuda.mem_get_info(index)
                    free_gb = round(free_bytes / (1024 ** 3), 2)
                    total_gb = round(total_bytes / (1024 ** 3), 2)
                    gpu_devices.append({
                        "id": index,
                        "name": device_name,
                        "free_vram_gb": free_gb,
                        "total_vram_gb": total_gb,
                    })
                    aggregate_free += free_bytes
                    aggregate_total += total_bytes
                    max_free = max(max_free, free_bytes)
                except Exception:
                    continue

            if aggregate_total > 0:
                total_vram_gb = round(aggregate_total / (1024 ** 3), 2)
                aggregate_free_vram_gb = round(aggregate_free / (1024 ** 3), 2)
                max_free_vram_gb = round(max_free / (1024 ** 3), 2)
                free_vram_gb = max_free_vram_gb
            try:
                peak_bytes = torch.cuda.max_memory_allocated(0)
                peak_vram_gb_last_run = round(peak_bytes / (1024 ** 3), 2)
            except Exception:
                pass

    try:
        memory = psutil.virtual_memory()
        total_ram_gb = round(memory.total / (1024 ** 3), 2)
        free_ram_gb = round(memory.available / (1024 ** 3), 2)
    except Exception:
        total_ram_gb = 0.0
        free_ram_gb = 0.0

    models = _load_manifest(models_yaml_path)
    return {
        "has_cuda": has_cuda,
        "cuda_device_name": cuda_device_name,
        "gpu_count": gpu_count,
        "gpu_devices": gpu_devices,
        "total_vram_gb": total_vram_gb,
        "free_vram_gb": free_vram_gb,
        "aggregate_free_vram_gb": aggregate_free_vram_gb,
        "max_free_vram_gb": max_free_vram_gb,
        "total_ram_gb": total_ram_gb,
        "free_ram_gb": free_ram_gb,
        "peak_vram_gb_last_run": peak_vram_gb_last_run,
        "installed_adapters": _get_installed_adapters(models),
        "enabled_adapters": _get_enabled_adapters(models, optins),
        "loaded_models": list(loaded_models or []),
        "license_optins": optins,
        "torch_version": torch_version,
        "cuda_version": cuda_version,
    }


def reset_peak_vram(device: int = 0) -> None:
    """Reset peak memory tracking for the current job."""
    if torch is not None and hasattr(torch, "cuda") and torch.cuda.is_available():
        try:
            torch.cuda.reset_peak_memory_stats(device)
        except Exception:
            pass

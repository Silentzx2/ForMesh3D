"""System management and health check endpoints"""

import asyncio
from contextlib import closing
import hashlib
import json
import logging
import mimetypes
import os
import platform
import re
import shutil
import stat
import tarfile
import tempfile
import time
try:
    import torch
except ImportError:
    torch = None
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO, Dict, List, Optional
from pydantic import BaseModel, Field, field_validator

import psutil
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, Body
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.background import BackgroundTask

from core import __version__
from api.dependencies import get_current_settings, get_scheduler, sanitize_error_message, verify_api_key
from core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.artifact_utils import first_result_path, resolve_declared_artifact, resolve_manifest_path
from core.utils.file_utils import (
    encode_file_to_base64, get_file_size_mb, get_storage_base_dir,
    get_workspace_storage_manager, resolve_workspace_asset_path, validate_mesh_file,
)

DEFAULT_MESH_THUMBNAIL_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">'
    '<rect width="256" height="256" fill="#181a20"/>'
    '<polygon points="128,48 208,94 128,140 48,94" fill="#2d3340" stroke="#f9cf00" stroke-width="3"/>'
    '<polygon points="48,94 128,140 128,212 48,166" fill="#232832" stroke="#f9cf00" stroke-width="3"/>'
    '<polygon points="208,94 128,140 128,212 208,166" fill="#1b1f27" stroke="#f9cf00" stroke-width="3"/>'
    '<text x="128" y="238" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="12" font-weight="bold">3D ASSET</text>'
    '</svg>'
)

# Record process start time for accurate uptime reporting (MCP-21)
PROCESS_START = time.time()

router = APIRouter()
logger = logging.getLogger(__name__)

MAX_WORKSPACE_ARCHIVE_FILES = 10_000
MAX_WORKSPACE_ARCHIVE_BYTES = 10 * 1024**3


def _resolve_job_asset_root(job_id: str, job_status: Dict[str, Any], result: Dict[str, Any]) -> Path:
    """Resolve only the canonical storage directory owned by this job/workspace."""
    inputs = job_status.get("inputs") if isinstance(job_status.get("inputs"), dict) else {}
    metadata = job_status.get("metadata") if isinstance(job_status.get("metadata"), dict) else {}
    asset_root = result.get("asset_root")
    if not asset_root:
        preferred_id = (
            result.get("workspace_id")
            or job_status.get("workspace_id")
            or inputs.get("workspace_id")
            or metadata.get("workspace_id")
        )
        storage_root = get_storage_base_dir().resolve()
        legacy_ids = {
            value
            for value in (
                job_id,
                job_id.removeprefix("job-"),
                result.get("workspace_id"),
                job_status.get("workspace_id"),
                inputs.get("workspace_id"),
                metadata.get("workspace_id"),
            )
            if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value)
        }
        for possible_path in (
            first_result_path(result),
            inputs.get("image_path"),
            result.get("thumbnail_path"),
            result.get("thumbnail"),
        ):
            if not possible_path:
                continue
            try:
                legacy_relative = Path(possible_path).relative_to(storage_root / "meshes")
                if legacy_relative.parts and legacy_relative.parts[0] in legacy_ids:
                    asset_root = storage_root / "meshes" / legacy_relative.parts[0]
                    break
            except (TypeError, ValueError):
                continue

        if not asset_root:
            if isinstance(preferred_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", preferred_id):
                asset_root = get_workspace_storage_manager().get_workspace_dir(preferred_id)
            else:
                from core.utils.artifact_utils import canonical_asset_workspace
                asset_root = canonical_asset_workspace(job_id, result, inputs)

    raw_root = Path(asset_root)
    allowed_ids = {
        value
        for value in (
            job_id,
            job_id.removeprefix("job-"),
            result.get("job_id"),
            result.get("workspace_id"),
            job_status.get("workspace_id"),
            inputs.get("workspace_id"),
            metadata.get("workspace_id"),
        )
        if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value)
    }

    try:
        storage_root = get_storage_base_dir().resolve()
        relative = raw_root.relative_to(storage_root)
        if not raw_root.is_absolute() or raw_root.is_symlink():
            raise ValueError("asset_root must be an absolute, non-symlink path")

        if len(relative.parts) == 1 and relative.name in allowed_ids:
            canonical_root = get_workspace_storage_manager().get_workspace_dir(relative.name)
        elif len(relative.parts) == 2 and relative.parts[0] == "meshes" and relative.name in allowed_ids:
            legacy_parent = storage_root / "meshes"
            if legacy_parent.is_symlink() or legacy_parent.resolve() != legacy_parent:
                raise ValueError("legacy asset root parent is not canonical")
            canonical_root = raw_root
        else:
            raise ValueError("asset_root is not an owned workspace")

        current = storage_root
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                raise ValueError("asset_root contains a symlink")
        if raw_root != canonical_root or raw_root.resolve() != canonical_root:
            raise ValueError("asset_root is not canonical")
        if canonical_root.exists() and not canonical_root.is_dir():
            raise ValueError("asset_root is not a directory")
        return canonical_root
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid job asset workspace") from exc


def _resolve_job_asset_file(
    job_id: str,
    job_status: Dict[str, Any],
    result: Dict[str, Any],
    raw_path: str | Path,
    *,
    asset_id: Optional[str] = None,
    file_type: Optional[str] = None,
    strict: bool = True,
) -> Path:
    """Resolve a job artifact inside its workspace or exact uploaded-image source slot."""
    workspace = _resolve_job_asset_root(job_id, job_status, result)
    raw = Path(raw_path)
    storage_root = get_storage_base_dir().resolve()

    if file_type == "image" and raw.is_absolute():
        uploads_root = storage_root / "uploads"
        try:
            upload_relative = raw.relative_to(uploads_root)
        except ValueError:
            upload_relative = None

        if upload_relative is not None:
            if not isinstance(asset_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", asset_id):
                raise HTTPException(status_code=404, detail="Artifact not found")

            upload_dir = uploads_root / asset_id
            try:
                if (
                    uploads_root.is_symlink()
                    or upload_dir.is_symlink()
                    or upload_dir.resolve() != upload_dir
                ):
                    raise HTTPException(status_code=404, detail="Artifact not found")
            except (OSError, RuntimeError):
                raise HTTPException(status_code=404, detail="Artifact not found") from None
            try:
                upload_relative = raw.relative_to(upload_dir)
                if any(part in {"", ".", ".."} for part in upload_relative.parts):
                    raise ValueError("Invalid uploaded source path")
                current = upload_dir
                for part in upload_relative.parts:
                    current = current / part
                    if current.is_symlink():
                        raise ValueError("Uploaded source path contains a symlink")
                resolved_upload = raw.resolve(strict=strict)
                resolved_upload.relative_to(upload_dir)
                if strict and not resolved_upload.is_file():
                    raise ValueError("Uploaded source is not a file")
                return resolved_upload
            except (OSError, RuntimeError, ValueError):
                raise HTTPException(status_code=404, detail="Artifact not found") from None

    if workspace.parent == storage_root / "meshes":
        candidate = raw if raw.is_absolute() else workspace / raw
        try:
            relative = candidate.relative_to(workspace)
            if any(part in {"", ".", ".."} for part in relative.parts):
                raise ValueError("Invalid legacy artifact path")
            current = workspace
            for part in relative.parts:
                current = current / part
                if current.is_symlink():
                    raise ValueError("Artifact path contains a symlink")
            resolved = candidate.resolve(strict=strict)
            if resolved != candidate or not resolved.is_relative_to(workspace):
                raise ValueError("Artifact path escapes its workspace")
            if strict and not resolved.is_file():
                raise ValueError("Artifact is not a file")
            return resolved
        except (OSError, RuntimeError, TypeError, ValueError):
            raise HTTPException(status_code=404, detail="Artifact not found") from None

    candidate = raw if raw.is_absolute() else workspace / raw
    if candidate.is_symlink():
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        resolved = resolve_workspace_asset_path(
            workspace.name,
            raw,
            asset_id=asset_id,
            file_type=file_type,
            strict=strict,
            storage_manager=get_workspace_storage_manager(),
        )
    except (OSError, RuntimeError, TypeError, ValueError):
        raise HTTPException(status_code=404, detail="Artifact not found") from None
    if strict and not resolved.is_file():
        raise HTTPException(status_code=404, detail="Artifact not found")
    return resolved


def _authorized_job_workspace_root(
    job_id: str, job_status: Dict[str, Any], result: Dict[str, Any]
) -> Path:
    """Return the job's readable workspace root.

    Canonical workspaces require their SQLite record. Legacy jobs predate workspace
    records, so only their own storage/meshes/<id> root stays readable.
    """
    inputs = job_status.get("inputs") if isinstance(job_status.get("inputs"), dict) else {}
    metadata = job_status.get("metadata") if isinstance(job_status.get("metadata"), dict) else {}
    workspace_id = str(
        result.get("workspace_id")
        or job_status.get("workspace_id")
        or inputs.get("workspace_id")
        or metadata.get("workspace_id")
        or job_id
    )
    from core.scheduler.database_manager import DatabaseManager

    try:
        with closing(DatabaseManager()) as workspace_db:
            workspace_record = workspace_db.get_workspace(workspace_id)
        if workspace_record:
            root = get_workspace_storage_manager().get_workspace_dir(workspace_id)
            if not root.is_dir():
                raise ValueError("Workspace directory is missing")
            return root
        root = _resolve_job_asset_root(job_id, job_status, result)
        storage_root = get_storage_base_dir().resolve()
        if root.parent == storage_root / "meshes":
            return root

        # Before workspace IDs existed, legacy jobs stored their artifacts directly
        # under storage/<job_id>. Keep this exact job-owned fallback, but never treat
        # an unregistered workspace ID or another storage directory as legacy data.
        explicit_workspace_ids = (
            result.get("workspace_id"),
            job_status.get("workspace_id"),
            inputs.get("workspace_id"),
            metadata.get("workspace_id"),
        )
        has_workspace_id = any(
            isinstance(value, str) and value.strip()
            for value in explicit_workspace_ids
        )
        if (
            not has_workspace_id
            and root.parent == storage_root
            and root.name == job_id
        ):
            return root
        raise ValueError("Workspace is not registered")
    except HTTPException:
        raise
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Job workspace not found") from exc


def _versioned_job_mesh_destination(workspace_root: Path, extension: str) -> Path:
    """Choose a versioned mesh path for canonical and legacy job workspaces."""
    if not re.fullmatch(r"\.[a-zA-Z0-9]{1,10}", extension):
        raise HTTPException(status_code=400, detail="Invalid mesh file extension")

    storage_root = get_storage_base_dir().resolve()
    if workspace_root.parent == storage_root / "meshes":
        mesh_dir = workspace_root / "mesh"
        if mesh_dir.is_symlink():
            raise HTTPException(status_code=400, detail="Legacy mesh directory cannot be a symlink")
        mesh_dir.mkdir(parents=True, exist_ok=True)
        try:
            resolved_mesh_dir = mesh_dir.resolve()
        except (OSError, RuntimeError):
            raise HTTPException(status_code=400, detail="Legacy mesh directory cannot be resolved") from None
        if resolved_mesh_dir != mesh_dir or not resolved_mesh_dir.is_relative_to(workspace_root):
            raise HTTPException(status_code=400, detail="Legacy mesh directory is outside its workspace")

        base_name = workspace_root.name
        destination = mesh_dir / f"{base_name}{extension}"
        version = 2
        while destination.exists() or destination.is_symlink():
            destination = mesh_dir / f"{base_name}_v{version:03d}{extension}"
            version += 1
        return destination

    return get_workspace_storage_manager().get_version_mesh_path(
        workspace_root.name, "generate", extension, workspace_root / "mesh"
    )


def _ensure_production_result_urls(job_id: str, result: dict) -> dict:
    """Guarantee canonical production artifact URLs on a completed job result.

    Persisted SQLite results can predate production URL fields. These stable
    job endpoints resolve artifacts from the canonical workspace storage.
    """
    if not isinstance(result, dict) or not job_id:
        return result

    base = f"/api/v1/system/jobs/{job_id}"
    fmt = ""
    for candidate in (result.get("output_mesh_path"), result.get("mesh_path"), result.get("output_path")):
        if isinstance(candidate, str) and "." in candidate:
            fmt = Path(candidate).suffix.lower().lstrip(".")
            break
    if not fmt:
        gen_info = result.get("generation_info") if isinstance(result.get("generation_info"), dict) else {}
        raw_fmt = gen_info.get("output_format") or result.get("format") or ""
        fmt = str(raw_fmt).lower().lstrip(".")
    if fmt not in {"glb", "gltf", "obj", "fbx", "ply", "stl"}:
        fmt = "glb"

    result.setdefault("model_url", f"{base}/download?artifact_format={fmt}")
    result.setdefault("game_ready_url", f"{base}/download?artifact_format={fmt}")
    result.setdefault("download_url", f"{base}/download?artifact_format={fmt}")
    result.setdefault("source_model_url", f"{base}/download?artifact_format=master")
    result.setdefault("high_fidelity_url", f"{base}/download?artifact_format=master")
    result.setdefault("thumbnail_url", f"{base}/thumbnail")
    return result


@router.get("/health", summary="Health check")
async def health_check():
    """Basic health check endpoint"""
    return {
        "status": "healthy",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "uptime": time.time() - PROCESS_START,
    }


@router.get("/info", summary="System information")
async def system_info(
    settings=Depends(get_current_settings), _: bool = Depends(verify_api_key)
):
    """Get system information (sanitized)"""
    return {
        "system": {
            "platform": "Linux",  # Generic platform info
            "python_version": "3.x",  # Generic version
            "cpu_count": "available",  # Generic
            "memory_total": "available",  # Generic
            "memory_available": "available",  # Generic
        },
        "application": {
            "version": __version__,
            "environment": settings.environment,
            "debug": False,  # Always false in production
        },
    }


@router.get("/status", summary="Detailed system status")
async def system_status(
    settings=Depends(get_current_settings), _: bool = Depends(verify_api_key)
):
    """Get detailed system status including GPU information"""

    # Basic system metrics (non-blocking delta calculation with interval for accurate reading)
    cpu_percent = psutil.cpu_percent(interval=0.1)
    memory = psutil.virtual_memory()
    disk = psutil.disk_usage("/")

    status = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "system": {
            "cpu_usage": cpu_percent,
            "memory": {
                "total": memory.total,
                "available": memory.available,
                "used": memory.used,
                "percent": memory.percent,
            },
            "disk": {
                "total": disk.total,
                "free": disk.free,
                "used": disk.used,
                "percent": (disk.used / disk.total) * 100,
            },
        },
        "gpu": [],
        "models": {"loaded": 0, "available": 0, "total_vram_used": 0},
        "queue": {"pending_jobs": 0, "processing_jobs": 0, "completed_jobs": 0},
    }

    # Try to get GPU information
    try:
        import GPUtil

        gpus = GPUtil.getGPUs()
        for gpu in gpus:
            status["gpu"].append(
                {
                    "id": gpu.id,
                    "name": gpu.name,
                    "memory_total": gpu.memoryTotal,
                    "memory_used": gpu.memoryUsed,
                    "memory_free": gpu.memoryFree,
                    "memory_utilization": gpu.memoryUtil,
                    "gpu_utilization": gpu.load,
                    "temperature": gpu.temperature,
                }
            )
    except ImportError:
        status["gpu"] = "GPU monitoring not available (GPUtil not installed)"
    except Exception as e:
        status["gpu"] = f"Error getting GPU info: {str(e)}"

    return status


@router.get("/stats", summary="Lightweight system stats for resource monitor")
async def system_stats(
    settings=Depends(get_current_settings), _: bool = Depends(verify_api_key)
):
    """Get lightweight system stats optimized for header resource monitor (5s refresh)"""
    
    cpu_percent = psutil.cpu_percent(interval=0.1)
    memory = psutil.virtual_memory()
    
    # Get GPU info for all GPUs
    gpus_info = []
    try:
        import GPUtil
        gpus = GPUtil.getGPUs()
        for gpu in gpus:
            gpus_info.append({
                "id": gpu.id,
                "name": gpu.name,
                "memory_total_mb": gpu.memoryTotal,
                "memory_used_mb": gpu.memoryUsed,
                "memory_util": gpu.memoryUtil,  # 0-1
                "load": gpu.load,  # 0-1
                "temperature": gpu.temperature,
            })
    except Exception:
        pass  # GPU monitoring not available
    
    # Calculate totals for collapsed view
    total_vram_used_gb = sum(gpu["memory_used_mb"] for gpu in gpus_info) / 1024
    total_vram_total_gb = sum(gpu["memory_total_mb"] for gpu in gpus_info) / 1024
    avg_vram_percent = (total_vram_used_gb / total_vram_total_gb * 100) if total_vram_total_gb > 0 else 0.0
    
    # For backward compatibility, keep single GPU fields (first GPU or defaults)
    primary_gpu = gpus_info[0] if gpus_info else None
    gpu_percent = primary_gpu["load"] * 100 if primary_gpu else 0.0
    vram_used_gb = primary_gpu["memory_used_mb"] / 1024 if primary_gpu else 0.0
    vram_total_gb = primary_gpu["memory_total_mb"] / 1024 if primary_gpu else 0.0
    vram_percent = primary_gpu["memory_util"] * 100 if primary_gpu else 0.0
    gpu_name = primary_gpu["name"] if primary_gpu else "Unknown"
    gpu_temp_c = primary_gpu["temperature"] if primary_gpu else None
    
    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "cpu_percent": cpu_percent,
        "ram_used_gb": memory.used / (1024**3),
        "ram_total_gb": memory.total / (1024**3),
        "ram_percent": memory.percent,
        "gpu_percent": gpu_percent,
        "vram_used_gb": vram_used_gb,
        "vram_total_gb": vram_total_gb,
        "vram_percent": vram_percent,
        "gpu_name": gpu_name,
        "gpu_temp_c": gpu_temp_c,
        # New fields for multiple GPUs
        "gpus": gpus_info,
        "total_vram_used_gb": total_vram_used_gb,
        "total_vram_total_gb": total_vram_total_gb,
        "avg_vram_percent": avg_vram_percent,
    }


@router.get("/models/{model_id}/parameters", summary="Get model parameters")
async def get_model_parameters(
    model_id: str,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    _: bool = Depends(verify_api_key)
):
    """
    Get parameter schema for a specific model.
    
    Returns JSON Schema describing all model-specific parameters including:
    - Parameter types, defaults, constraints
    - Descriptions and validation rules
    
    Args:
        model_id: The canonical model identifier from models.yaml
    
    Returns:
        Parameter schema dictionary with parameter specifications
    """
    try:
        # Get model configs from scheduler
        model_configs = scheduler.model_configs
        
        if model_id not in model_configs:
            raise HTTPException(
                status_code=404,
                detail=f"Model '{model_id}' not found. Available models: {list(model_configs.keys())}"
            )
        
        model_config = model_configs[model_id]
        
        schema = {
            "schema_version": model_config.get("parameter_schema_version", 1),
            "parameters": model_config.get("parameters") or {},
        }
        return {
            "model_id": model_id,
            "feature_type": model_config.get("feature_type"),
            "vram_requirement": model_config.get("vram_requirement"),
            "schema": schema,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
    except HTTPException:
        raise
    except KeyError as e:
        # Handle missing model config specifically
        logger.error(f"Model config key error for {model_id}: {e}")
        raise HTTPException(
            status_code=404,
            detail=f"Model '{model_id}' configuration not found"
        )
    except Exception as e:
        logger.error(f"Error getting model parameters: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Internal server error: {str(e)}"
        )


def _resolve_manifest_path(model_path: Optional[str]) -> Optional[Path]:
    return resolve_manifest_path(model_path)


def _is_model_weights_available(model_config: Any) -> bool:
    """Check manifest files or a minimally complete local model directory."""
    caps = getattr(model_config, "capabilities", {}) or {}
    if caps.get("cpu_only") is True and caps.get("weights_required") is False:
        return True
    path = _resolve_manifest_path(getattr(model_config, "model_path", None))
    if path is None:
        return False
    try:
        required_paths = getattr(model_config, "required_weight_paths", []) or []
        if path.is_file():
            if path.stat().st_size <= 0:
                return False
            weight_root = path.parent
        elif path.is_dir():
            weight_root = path
        else:
            return False

        for relative_path in required_paths:
            required_path = Path(relative_path)
            if not required_path.is_absolute():
                required_path = weight_root / required_path
            if not required_path.is_file() or required_path.stat().st_size <= 0:
                return False

        if path.is_file():
            return True

        checkpoint_suffixes = {
            ".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".onnx", ".engine"
        }
        model_descriptors = {"config.json", "config.yaml", "model_index.json", "pipeline.json", "configuration.json"}

        # Known model weight file signatures for models without a config.json/yaml
        known_signatures = (
            "mp_rank", "hunyuan", "objaverse", "model.ckpt", "trellis",
            "stage", "taoflowforge", "flowforge",
        )

        has_checkpoint = False
        has_descriptor = False
        has_known_model_file = False

        for item in path.rglob("*"):
            if not item.is_file() or item.stat().st_size == 0:
                continue
            if item.name.endswith(".incomplete"):
                continue
            item_lower = item.name.lower()
            if item.suffix.lower() in checkpoint_suffixes:
                has_checkpoint = True
                if any(sig in item_lower for sig in known_signatures):
                    has_known_model_file = True
            if item_lower in model_descriptors:
                has_descriptor = True

        if has_checkpoint:
            return True
        return False
    except OSError:
        return False


@router.get("/models", summary="List available models")
async def list_models(
    feature: Optional[str] = None,
    settings=Depends(get_current_settings),
    _: bool = Depends(verify_api_key),
):
    """List available models and their runtime readiness/capabilities."""
    available_models = settings.list_available_models()
    weights_status = {}
    model_details = {}
    cuda_available = False
    try:
        import torch
        cuda_available = bool(torch.cuda.is_available())
    except Exception:
        cuda_available = False

    for feat, mlist in available_models.items():
        for mid in mlist:
            cfg = settings.models.get(feat, {}).get(mid)
            weights_ok = bool(cfg and _is_model_weights_available(cfg))
            weights_status[mid] = weights_ok
            downloadable = bool(getattr(cfg, "weights_downloadable", False))
            display_name = getattr(cfg, "name", None) or getattr(cfg, "ui_label", None) or getattr(cfg, "model_name", None) or mid
            display_label = getattr(cfg, "label", None) or getattr(cfg, "ui_tag", None) or "Ready"
            display_desc = getattr(cfg, "description", None) or getattr(cfg, "ui_note", None) or ""
            vram_req = getattr(cfg, "vram_requirement", None) or 0
            vram_badge = getattr(cfg, "ui_badge", None) or (f"{round(vram_req / 1024)}GB VRAM" if vram_req else "CPU Only")
            caps = getattr(cfg, "capabilities", {}) if cfg else {}
            is_cpu_only = bool(isinstance(caps, dict) and caps.get("cpu_only") is True)
            runtime_ready = weights_ok and (cuda_available or is_cpu_only)
            model_details[mid] = {
                "id": mid,
                "feature": feat,
                "name": display_name,
                "label": display_label,
                "description": display_desc,
                "model_name": display_name,
                "model_type": getattr(cfg, "model_type", None) or ("mesh" if "mesh" in feat and "paint" not in feat else "texture" if "paint" in feat else "other"),
                "ui_label": display_name,
                "ui_tag": display_label,
                "ui_note": display_desc,
                "ui_badge": vram_badge,
                "enabled": getattr(cfg, "enabled", True) if cfg else True,
                "default_for_feature": getattr(cfg, "default_for_feature", False) if cfg else False,
                "status": (
                    "weights_missing" if not weights_ok
                    else "gpu_unavailable" if not (cuda_available or is_cpu_only)
                    else "ready"
                ),
                "weights_available": weights_ok,
                "weights_downloadable": downloadable,
                "readiness_reason": (
                    "ready" if runtime_ready
                    else "GPU/CUDA unavailable" if weights_ok and not (cuda_available or is_cpu_only)
                    else "local checkpoint missing; download or install model weights"
                ),
                "cuda_available": cuda_available,
                "vram_requirement": getattr(cfg, "vram_requirement", None) if cfg else None,
                "max_workers": getattr(cfg, "max_workers", None) if cfg else None,
                "supported_inputs": getattr(cfg, "supported_inputs", []) if cfg else [],
                "supported_outputs": getattr(cfg, "supported_outputs", []) if cfg else [],
                "model_path": getattr(cfg, "model_path", None) if cfg else None,
                "capabilities": getattr(cfg, "capabilities", {}) if cfg else {},
                "parameters": getattr(cfg, "parameters", {}) if cfg else {},
                "default_parameters": getattr(cfg, "default_parameters", {}) if cfg else {},
            }

    if feature:
        if feature in available_models:
            return {
                "api_version": "1",
                "feature": feature,
                "models": available_models[feature],
                "weights_status": {mid: weights_status[mid] for mid in available_models[feature]},
                "model_details": {mid: model_details[mid] for mid in available_models[feature]},
            }
        raise HTTPException(status_code=404, detail=f"Feature '{feature}' not found")

    return {
        "api_version": "1",
        "available_models": available_models,
        "weights_status": weights_status,
        "model_details": model_details,
        "postprocessing": {"enabled": bool(settings.postprocessing.enabled)},
        "total_features": len(available_models),
        "total_models": sum(len(models) for models in available_models.values()),
    }

@router.get("/features", summary="List supported features")
async def list_features(settings=Depends(get_current_settings)):
    """List all supported features"""
    available_models = settings.list_available_models()

    features = []
    for feature_name, models in available_models.items():
        features.append(
            {"name": feature_name, "model_count": len(models), "models": models}
        )

    return {"features": features, "total_features": len(features)}


@router.post("/shutdown", summary="Shutdown server")
async def shutdown_server(
    confirmation: str = Body(..., description="Type 'CONFIRM' to shutdown"),
    _: bool = Depends(verify_api_key),
):
    """Shutdown the server (admin only, requires confirmation)"""
    if confirmation != "CONFIRM":
        raise HTTPException(status_code=400, detail="Invalid confirmation. Type 'CONFIRM' to shutdown.")
    import os
    import signal
    os.kill(os.getpid(), signal.SIGTERM)
    return {"message": "Server shutdown initiated"}


@router.post("/logs", summary="Log client-side activity")
async def post_client_log(request: Request, _: bool = Depends(verify_api_key)):
    """Receive and record client-side activity events"""
    try:
        data = await request.json()
        logger.info(f"Client activity: {data.get('type', 'event')} - {data.get('detail', '')}")
        return {"status": "ok"}
    except Exception:
        return {"status": "ok"}


@router.get("/logs", summary="Get recent logs")
async def get_logs(
    lines: int = Query(100, description="Number of recent lines to return"),
    level: Optional[str] = Query(
        None, description="Filter by log level (DEBUG, INFO, WARNING, ERROR, CRITICAL)"
    ),
    logger_name: Optional[str] = Query(None, description="Filter by logger name"),
    since: Optional[str] = Query(
        None, description="Filter logs since timestamp (ISO format)"
    ),
    _: bool = Depends(verify_api_key),
):
    """Get recent log entries from the canonical master.log."""

    try:
        repo_root = Path(__file__).resolve().parents[3]
        logs_dir = repo_root / "logs"
        logs_dir.mkdir(parents=True, exist_ok=True)
        master_log = logs_dir / "master.log"
        master_log.touch(exist_ok=True)
        existing_log_dirs = [logs_dir]
        log_files = [master_log]

        # Read extra lines before applying timestamp/level/logger filters.
        per_file_lines = max(lines * 2, 100)

        # Collect log entries from all files
        all_entries = []
        for log_file in log_files:
            try:
                recent_lines = _tail_file_lines(log_file, per_file_lines)
                for line in recent_lines:
                    line = line.strip()
                    if not line:
                        continue
                    # Parse log entry
                    log_entry = _parse_log_line(line)
                    # Add a parsed timestamp for sorting (if parsing fails, use far past)
                    ts_str = log_entry.get("timestamp", "")
                    try:
                        # Try to parse ISO format with optional timezone
                        if ts_str:
                            # Remove trailing Z and convert to offset-aware if needed
                            if ts_str.endswith('Z'):
                                ts_str = ts_str[:-1] + '+00:00'
                            parsed_ts = datetime.fromisoformat(ts_str)
                        else:
                            parsed_ts = datetime.min
                    except Exception:
                        parsed_ts = datetime.min
                    log_entry["_parsed_timestamp"] = parsed_ts
                    all_entries.append(log_entry)
            except Exception as e:
                # If reading a particular file fails, we skip it but continue with others
                logger.warning(f"Failed to read log file {log_file}: {str(e)}")
                continue

        if not all_entries:
            return {
                "message": "No log entries found in log files",
                "logs": [],
                "available_files": [f.name for f in log_files],
                "directories_searched": [str(d) for d in existing_log_dirs],
            }

        # Apply filters: level, logger_name, since
        filtered_entries = []
        since_dt = None
        if since:
            try:
                if since.endswith('Z'):
                    since = since[:-1] + '+00:00'
                since_dt = datetime.fromisoformat(since)
            except Exception:
                # If since cannot be parsed, ignore the filter
                pass

        for entry in all_entries:
            # Level filter
            if level and entry.get("level") != level.upper():
                continue
            # Logger name filter
            if logger_name and logger_name not in entry.get("logger", ""):
                continue
            # Since filter
            if since_dt:
                entry_ts = entry.get("_parsed_timestamp")
                if entry_ts and entry_ts < since_dt:
                    continue
            filtered_entries.append(entry)

        # Sort by parsed timestamp descending (newest first)
        filtered_entries.sort(key=lambda x: x.get("_parsed_timestamp", datetime.min), reverse=True)

        # Take the most recent 'lines' entries
        final_entries = filtered_entries[:lines]

        # Remove the temporary _parsed_timestamp field from the output
        for entry in final_entries:
            entry.pop("_parsed_timestamp", None)

        return {
            "logs": final_entries,
            "total_entries": len(filtered_entries),
            "available_files": [f.name for f in log_files],
            "directories_searched": [str(d) for d in existing_log_dirs],
            "filters_applied": {
                "lines": lines,
                "level": level,
                "logger_name": logger_name,
                "since": since,
            },
        }

    except Exception as e:
        logger.error(f"Error retrieving logs: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error retrieving logs: {str(e)}")


def _complete_utf8_prefix(data: bytes) -> tuple[bytes, bytes]:
    """Split off an incomplete UTF-8 suffix without losing bytes between reads."""
    try:
        data.decode("utf-8")
        return data, b""
    except UnicodeDecodeError as exc:
        if exc.reason == "unexpected end of data" and exc.end == len(data):
            return data[:exc.start], data[exc.start:]
        # Log files are text; replace malformed byte sequences rather than stall
        # the stream forever on a file containing invalid UTF-8.
        return data, b""


def _format_log_chunk(data: bytes, offset: int, identity: str) -> tuple[str, int]:
    """Encode a raw text chunk as one safe SSE event while preserving control chars."""
    next_offset = offset + len(data)
    payload = json.dumps(
        {
            "offset": next_offset,
            "identity": identity,
            "chunk": data.decode("utf-8", errors="replace"),
        },
        ensure_ascii=False,
    )
    return f"id: {identity}:{next_offset}\ndata: {payload}\n\n", next_offset


def _resolve_log_path(logs_dir: Path, filename: str, *, create_master: bool = False) -> Path:
    """Resolve an allowlisted log basename without permitting paths outside logs/."""
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.log", filename):
        raise HTTPException(status_code=404, detail="Log file not found")

    root = logs_dir.resolve()
    candidate = root / filename
    if create_master and filename == "master.log" and not candidate.exists() and not candidate.is_symlink():
        candidate.touch(exist_ok=True)

    try:
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(root)
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(status_code=404, detail="Log file not found") from None
    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="Log file not found")
    return candidate


def _tail_start_offset(file_handle: BinaryIO, n_lines: int, max_scan_bytes: int) -> int:
    """Return a line-boundary byte offset for the last N lines without scanning the entire file."""
    file_handle.seek(0, os.SEEK_END)
    file_size = file_handle.tell()
    if n_lines <= 0:
        return file_size
    if file_size == 0:
        return 0

    scan_start = max(0, file_size - max_scan_bytes)
    file_handle.seek(file_size - 1)
    target_newlines = n_lines + int(file_handle.read(1) == b"\n")
    cursor = file_size
    found_newlines = 0

    # A line-feed byte cannot be a UTF-8 continuation byte, so a match starts on a safe line boundary.
    while cursor > scan_start:
        block_start = max(scan_start, cursor - (64 * 1024))
        file_handle.seek(block_start)
        block = file_handle.read(cursor - block_start)
        for index in range(len(block) - 1, -1, -1):
            if block[index] == 10:
                found_newlines += 1
                if found_newlines == target_newlines:
                    return block_start + index + 1
        cursor = block_start

    # ponytail: a single line larger than max_scan_bytes can force a byte-0 fallback.
    # Upgrade path: add an explicit long-line truncation policy only if this appears in real logs.
    return 0


@router.get("/logs/stream", summary="Tail and stream a log file via SSE")
async def stream_logs(
    request: Request,
    offset: Optional[int] = Query(None, description="Byte offset used to resume a stream"),
    identity: Optional[str] = Query(None, description="Log-file identity used to resume a stream"),
    tail: Optional[int] = Query(None, description="Initial tail line count; zero starts at EOF"),
    file: str = Query("master.log", description="Allowlisted log basename"),
    settings=Depends(get_current_settings),
    _: bool = Depends(verify_api_key),
):
    """Tail recent lines on a fresh connection, then forward appended bytes in order."""
    from fastapi.responses import StreamingResponse

    project_root = Path(__file__).resolve().parents[3]
    logs_dir = project_root / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_path = _resolve_log_path(logs_dir, file, create_master=True)
    stream_config = settings.logging.stream
    last_event_id = request.headers.get("last-event-id")
    fresh_connection = not last_event_id and offset is None

    async def event_generator():
        log_file = log_path.open("rb", buffering=0)
        try:
            path_stat = log_path.stat()
            file_stat = os.fstat(log_file.fileno())
            current_identity = f"{file_stat.st_dev}:{file_stat.st_ino}"
            cursor = 0
            reset_required = False

            # IDs preserve file identity plus byte offset for exact reconnects.
            if last_event_id:
                parts = last_event_id.split(":")
                if len(parts) == 3 and all(part.isdigit() for part in parts):
                    previous_identity = f"{parts[0]}:{parts[1]}"
                    previous_offset = int(parts[2])
                    if previous_identity == current_identity:
                        cursor = previous_offset
                    else:
                        reset_required = True
                elif last_event_id.isdigit():
                    # Compatibility with a numeric ID from an older client.
                    cursor = int(last_event_id)
            elif offset is not None:
                if identity and identity != current_identity:
                    reset_required = True
                else:
                    cursor = offset

            if file == "master.log" and path_stat.st_size == 0:
                try:
                    with log_path.open("a", encoding="utf-8") as seed_file:
                        seed_file.write(
                            f"{datetime.now().strftime('%Y-%m-%d %H:%M:%S')} - "
                            "system - INFO - Master log attached. Services connected.\n"
                        )
                    path_stat = log_path.stat()
                except OSError as log_error:
                    logger.debug("Could not initialize the master log file: %s", log_error, exc_info=True)

            if fresh_connection and not reset_required:
                requested_tail = stream_config["default_tail_lines"] if tail is None else tail
                tail_lines = min(max(requested_tail, 0), stream_config["max_tail_lines"])
                cursor = _tail_start_offset(
                    log_file,
                    tail_lines,
                    stream_config["max_tail_scan_bytes"],
                )
                path_stat = log_path.stat()

            if cursor > path_stat.st_size:
                cursor = 0
                reset_required = True

            if reset_required:
                cursor = 0
                yield f"id: {current_identity}:0\nevent: reset\ndata: {{}}\n\n"

            # 2KB comment padding guarantees intermediate reverse proxies / tunnels (Cloudflare, ngrok, Kaggle)
            # flush their response buffer immediately rather than holding the first event.
            yield f": connected\n: {' ' * 2048}\n\n"

            sync_payload = json.dumps(
                {
                    "offset": cursor,
                    "identity": current_identity,
                    "empty": path_stat.st_size == 0,
                }
            )
            yield f"id: {current_identity}:{cursor}\nevent: sync\ndata: {sync_payload}\n\n"

            log_file.seek(cursor)
            emitted_offset = cursor
            pending = b""
            loop = asyncio.get_running_loop()
            last_heartbeat = loop.time()
            idle_wait_ms = stream_config["idle_poll_min_ms"]

            while not await request.is_disconnected():
                chunk = log_file.read(16 * 1024)
                if chunk:
                    idle_wait_ms = stream_config["idle_poll_min_ms"]
                    complete, pending = _complete_utf8_prefix(pending + chunk)
                    if complete:
                        frame, emitted_offset = _format_log_chunk(
                            complete, emitted_offset, current_identity
                        )
                        yield frame
                    continue

                # Follow the selected path if replaced or truncated; notify the client to reset.
                try:
                    path_stat = log_path.stat()
                    file_stat = os.fstat(log_file.fileno())
                    replaced = (
                        path_stat.st_dev != file_stat.st_dev
                        or path_stat.st_ino != file_stat.st_ino
                    )
                    truncated = path_stat.st_size < log_file.tell()
                    if replaced or truncated:
                        replacement_file = log_path.open("rb", buffering=0)
                        log_file.close()
                        log_file = replacement_file
                        file_stat = os.fstat(log_file.fileno())
                        current_identity = f"{file_stat.st_dev}:{file_stat.st_ino}"
                        pending = b""
                        emitted_offset = 0
                        idle_wait_ms = stream_config["idle_poll_min_ms"]
                        yield f"id: {current_identity}:0\nevent: reset\ndata: {{}}\n\n"
                        last_heartbeat = loop.time()
                        continue
                except FileNotFoundError:
                    await asyncio.sleep(idle_wait_ms / 1000)
                    idle_wait_ms = min(idle_wait_ms * 2, stream_config["idle_poll_max_ms"])
                    continue

                if loop.time() - last_heartbeat >= stream_config["heartbeat_seconds"]:
                    yield ": heartbeat\n\n"
                    last_heartbeat = loop.time()
                await asyncio.sleep(idle_wait_ms / 1000)
                idle_wait_ms = min(idle_wait_ms * 2, stream_config["idle_poll_max_ms"])
        finally:
            log_file.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _tail_file_lines(file_path: Path, max_lines: int) -> list:
    """Efficiently read the last N lines from a file without loading the entire file into memory."""
    if not file_path.exists():
        return []
    file_size = file_path.stat().st_size
    if file_size == 0:
        return []

    # Read from end of file based on estimated line length (~200b per log line)
    buffer_size = min(file_size, max(4096, max_lines * 512))
    try:
        with open(file_path, "rb") as f:
            f.seek(max(0, file_size - buffer_size))
            data = f.read().decode("utf-8", errors="replace")
            lines = data.splitlines()
            if len(lines) >= max_lines or buffer_size >= file_size:
                return lines[-max_lines:]
            # If log lines were unusually long and we got fewer lines than requested, read entire file
            f.seek(0)
            return f.read().decode("utf-8", errors="replace").splitlines()[-max_lines:]
    except Exception:
        return []


def _parse_log_line(line: str) -> dict:
    """Parse a log line into structured data"""
    try:
        # Default log format: "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
        # Example: "2024-01-01 12:00:00,000 - mylogger - INFO - This is a message"

        parts = line.split(" - ", 3)
        if len(parts) >= 4:
            timestamp_str = parts[0]
            logger_name = parts[1]
            level = parts[2]
            message = parts[3]

            return {
                "timestamp": timestamp_str,
                "logger": logger_name,
                "level": level,
                "message": message,
                "raw": line,
            }
        else:
            # Fallback for non-standard format
            return {
                "timestamp": "",
                "logger": "unknown",
                "level": "INFO",
                "message": line,
                "raw": line,
            }
    except Exception:
        # If parsing fails, return raw line
        return {
            "timestamp": "",
            "logger": "unknown",
            "level": "INFO",
            "message": line,
            "raw": line,
        }


@router.get("/logs/tail", summary="Get appended log bytes since an offset")
async def get_logs_tail(
    offset: Optional[int] = Query(None, description="Byte offset to read from"),
    lines: Optional[int] = Query(None, description="If offset is not provided, tail last N lines"),
    file: str = Query("master.log", description="Allowlisted log basename"),
    identity: Optional[str] = Query(None, description="Current log-file identity"),
    settings=Depends(get_current_settings),
    _: bool = Depends(verify_api_key),
):
    """High-frequency low-latency log tail endpoint for smooth real-time polling."""
    project_root = Path(__file__).resolve().parents[3]
    logs_dir = project_root / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_path = _resolve_log_path(logs_dir, file, create_master=True)

    stream_config = settings.logging.stream
    path_stat = log_path.stat()
    current_identity = f"{path_stat.st_dev}:{path_stat.st_ino}"
    truncated = False

    if identity and identity != current_identity:
        offset = None
        truncated = True

    if offset is not None and offset > path_stat.st_size:
        offset = None
        truncated = True

    with log_path.open("rb") as f:
        if offset is None:
            requested_lines = lines or stream_config.get("default_tail_lines", 1000)
            start_offset = _tail_start_offset(
                f, requested_lines, stream_config.get("max_tail_scan_bytes", 8388608)
            )
            f.seek(start_offset)
            data = f.read()
            new_offset = f.tell()
            return {
                "offset": new_offset,
                "identity": current_identity,
                "chunk": data.decode("utf-8", errors="replace"),
                "truncated": truncated,
                "total_bytes": path_stat.st_size,
            }
        else:
            f.seek(offset)
            data = f.read(512 * 1024)
            new_offset = f.tell()
            return {
                "offset": new_offset,
                "identity": current_identity,
                "chunk": data.decode("utf-8", errors="replace"),
                "truncated": truncated,
                "total_bytes": path_stat.st_size,
            }


@router.get("/logs/files", summary="List the master log")
async def list_log_files(_: bool = Depends(verify_api_key)):
    """Return the single canonical runtime log file."""
    logs_dir = Path(__file__).resolve().parents[3] / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    master_log = logs_dir / "master.log"
    master_log.touch(exist_ok=True)
    stat = master_log.stat()
    return {
        "files": [{
            "name": master_log.name,
            "path": str(master_log),
            "size_bytes": stat.st_size,
            "size_mb": round(stat.st_size / (1024 * 1024), 2),
            "modified": datetime.fromtimestamp(stat.st_mtime).isoformat(),
            "created": datetime.fromtimestamp(stat.st_ctime).isoformat(),
        }],
        "total_files": 1,
    }


@router.get("/logs/files/{filename}", summary="Get master log contents")
async def get_log_file(
    filename: str,
    lines: int = Query(100, description="Number of recent lines to return"),
    _: bool = Depends(verify_api_key),
):
    """Read recent entries from the canonical master log."""
    if filename != "master.log":
        raise HTTPException(status_code=404, detail="Only master.log is retained")

    log_file = Path(__file__).resolve().parents[3] / "logs" / "master.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log_file.touch(exist_ok=True)
    raw_lines = _tail_file_lines(log_file, lines)
    entries = [
        _parse_log_line(line.strip())
        for line in raw_lines
        if line.strip()
    ]
    stat = log_file.stat()
    return {
        "filename": log_file.name,
        "logs": entries,
        "raw_text": "\n".join(raw_lines) + ("\n" if raw_lines else ""),
        "total_entries": len(entries),
        "file_info": {
            "size_bytes": stat.st_size,
            "size_mb": round(stat.st_size / (1024 * 1024), 2),
            "modified": datetime.fromtimestamp(stat.st_mtime).isoformat(),
            "lines_requested": lines,
            "total_lines_returned": len(entries),
        },
    }


@router.delete("/logs/files/{filename}", summary="Clear master log")
async def delete_log_file(filename: str, _: bool = Depends(verify_api_key)):
    """Clear master.log in place so active process file handles remain valid."""
    if filename != "master.log":
        raise HTTPException(status_code=404, detail="Only master.log is retained")

    log_file = Path(__file__).resolve().parents[3] / "logs" / "master.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    with log_file.open("w", encoding="utf-8"):
        pass
    return {"message": "Master log cleared", "cleared_file": log_file.name}


@router.get("/scheduler-status", summary="Get scheduler status")
async def get_scheduler_status(request: Request, _: bool = Depends(verify_api_key)):
    """Get detailed scheduler and model status"""
    try:
        scheduler = await get_scheduler(request)
        status = await scheduler.get_system_status()

        return {
            "scheduler": {
                "running": True,
                "queue_status": status.get("queue", {}),
                "gpu_status": status.get("gpu", []),
                "models": status.get("models", {}),
                "features": status.get("features", {}),
            },
            "resources": status.get("resources", {}),
            "adapters_registered": len(status.get("models", {})),
            "active_jobs": status.get("queue", {}).get("processing_jobs", 0),
            "queued_jobs": status.get("queue", {}).get("queued_jobs", 0),
            "completed_jobs": status.get("queue", {}).get("completed_jobs", 0),
        }
    except Exception as e:
        return {"scheduler": {"running": False, "error": str(e)}}


@router.get("/jobs/history")
async def get_jobs_history(
    limit: int = 100,
    offset: int = 0,
    status: Optional[str] = None,
    feature: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    _: bool = Depends(verify_api_key),
):
    """
    Get historical jobs with filtering support.
    
    Users can only see their own jobs. Admins can see all jobs.

    Args:
        limit: Maximum number of jobs to return (max 500)
        offset: Number of jobs to skip for pagination
        status: Filter by job status (queued, processing, completed, failed, cancelled)
        feature: Filter by feature type (e.g., image_to_3d)
        start_date: Filter jobs after this date (ISO format: 2024-01-01T00:00:00Z)
        end_date: Filter jobs before this date (ISO format: 2024-01-01T23:59:59Z)
        scheduler: Model scheduler dependency
        request: Request object

    Returns:
        Paginated list of historical jobs
    """
    try:
        from datetime import datetime

        from core.scheduler.job_queue import JobStatus

        # Validate limit
        if limit > 500:
            limit = 500
        if limit < 1:
            limit = 1

        # Validate offset
        if offset < 0:
            offset = 0

        db_manager = getattr(scheduler.job_queue, "db_manager", None)
        if db_manager is not None:
            from datetime import datetime as _dt

            def parse_date(value: Optional[str]) -> Optional[_dt]:
                if not value:
                    return None
                try:
                    parsed = _dt.fromisoformat(value.replace("Z", "+00:00"))
                    return parsed.replace(tzinfo=None)
                except ValueError:
                    return None

            page_status = status.lower() if status else None

            page_limit = limit + offset
            # Queue/history rows must be backed by scheduler JobModel records.
            # Workspace operation IDs are internal lineage identifiers, not job IDs.
            job_feature_filter = {
                "retopology": "mesh_retopology",
                "mesh_retopology": "mesh_retopology",
                "uv_unwrapping": "mesh_uv_unwrapping",
                "mesh_uv_unwrapping": "mesh_uv_unwrapping",
                "segmentation": "mesh_segmentation",
                "mesh_segmentation": "mesh_segmentation",
            }.get(feature or "", feature)
            page_jobs, total_jobs = await asyncio.to_thread(
                db_manager.get_jobs_page,
                status=page_status,
                feature=job_feature_filter,
                start_date=parse_date(start_date),
                end_date=parse_date(end_date),
                limit=page_limit,
                offset=0,
            )
            if page_jobs or total_jobs:
                jobs = [job.to_dict() for job in page_jobs]
                for job_dict in jobs:
                    if job_dict.get("status") == "completed" and job_dict.get("result"):
                        _ensure_production_result_urls(job_dict.get("job_id") or job_dict.get("id"), job_dict["result"])

                jobs.sort(key=lambda item: item.get("created_at") or "", reverse=True)
                total = total_jobs
                page = jobs[offset:offset + limit]
                return {
                    "jobs": page,
                    "pagination": {
                        "limit": limit,
                        "offset": offset,
                        "total": total,
                        "has_more": offset + len(page) < total,
                    },
                    "filters": {
                        "status": status,
                        "feature": feature,
                        "start_date": start_date,
                        "end_date": end_date,
                    },
                    "timestamp": time.time(),
                }

        # Redis queue fallback: retain its current status-based API until a
        # dedicated history sorted-set index is introduced.
        all_jobs = []

        # Get jobs from different statuses
        job_statuses_to_fetch = []
        if status:
            # If status filter is provided, only fetch that status
            try:
                status_enum = JobStatus(status.lower())
                job_statuses_to_fetch = [status_enum]
            except ValueError:
                # Invalid status provided
                return {
                    "jobs": [],
                    "pagination": {
                        "limit": limit,
                        "offset": offset,
                        "total": 0,
                        "has_more": False,
                    },
                    "filters": {
                        "status": status,
                        "feature": feature,
                        "start_date": start_date,
                        "end_date": end_date,
                    },
                    "timestamp": time.time(),
                    "error": f"Invalid status: {status}. Valid statuses: queued, processing, completed, failed, cancelled",
                }
        else:
            # Fetch all statuses
            job_statuses_to_fetch = list(JobStatus)

        # Collect all jobs
        for job_status in job_statuses_to_fetch:
            jobs = await scheduler.job_queue.get_jobs_by_status(job_status)
            for job in jobs:
                job_dict = job.to_dict()
                if job_dict.get("status") == "completed" and job_dict.get("result"):
                    _ensure_production_result_urls(job_dict.get("job_id") or job_dict.get("id"), job_dict["result"])
                

                # Apply feature filter if provided
                if feature and job_dict.get("feature") != feature:
                    continue

                # Apply date filters if provided
                if start_date:
                    try:
                        start_dt = datetime.fromisoformat(
                            start_date.replace("Z", "+00:00")
                        )
                        job_created = datetime.fromisoformat(job_dict["created_at"])
                        if job_created < start_dt:
                            continue
                    except ValueError:
                        pass  # Skip invalid date format

                if end_date:
                    try:
                        end_dt = datetime.fromisoformat(end_date.replace("Z", "+00:00"))
                        job_created = datetime.fromisoformat(job_dict["created_at"])
                        if job_created > end_dt:
                            continue
                    except ValueError:
                        pass  # Skip invalid date format

                all_jobs.append(job_dict)

        # Sort by created_at (newest first)
        all_jobs.sort(key=lambda x: x.get("created_at", ""), reverse=True)

        # Apply pagination
        total_jobs = len(all_jobs)
        start_idx = offset
        end_idx = min(offset + limit, total_jobs)
        paginated_jobs = all_jobs[start_idx:end_idx]

        return {
            "jobs": paginated_jobs,
            "pagination": {
                "limit": limit,
                "offset": offset,
                "total": total_jobs,
                "has_more": end_idx < total_jobs,
            },
            "filters": {
                "status": status,
                "feature": feature,
                "start_date": start_date,
                "end_date": end_date,
            },
            "timestamp": time.time(),
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get jobs history: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Failed to retrieve jobs history: {str(e)}"
        )


@router.get("/jobs/{job_id}", summary="Get job status")
async def get_job_status(job_id: str, request: Request, _: bool = Depends(verify_api_key)):
    """Get status of a specific job with visitable URLs for files"""
    try:
        scheduler = await get_scheduler(request)
        job_status = await scheduler.get_job_status(job_id)

        if job_status is None:
            # Check authoritative SQLite database for workspace or operation
            from core.scheduler.database_manager import DatabaseManager
            db = DatabaseManager()
            job_row = db.get_job(job_id)
            if job_row:
                job_status = job_row.to_dict()
            else:
                op_row = db.get_operation(job_id)
                if op_row:
                    job_status = {
                        "job_id": op_row.operation_id,
                        "operation_id": op_row.operation_id,
                        "workspace_id": op_row.workspace_id,
                        "status": op_row.execution_status,
                        "execution_status": op_row.execution_status,
                        "persistence_status": op_row.persistence_status,
                        "progress": op_row.progress,
                        "stage": (op_row.to_dict().get("logs") or [{}])[-1].get("message"),
                        "logs": op_row.to_dict().get("logs") or [],
                        "operation_type": op_row.operation_type,
                        "result": json.loads(op_row.result_json) if op_row.result_json else {},
                        "error": (json.loads(op_row.error_json).get("message") if isinstance(json.loads(op_row.error_json), dict) else json.loads(op_row.error_json)) if op_row.error_json else None,
                        "created_at": op_row.created_at.isoformat() if op_row.created_at else None,
                        "completed_at": op_row.completed_at.isoformat() if op_row.completed_at else None,
                        "api_version": "1",
                    }
                else:
                    ws_row = db.get_workspace(job_id)
                    if ws_row:
                        ops = db.list_workspace_operations(ws_row.workspace_id)
                        latest_op = ops[-1] if ops else None
                        job_status = {
                            "job_id": ws_row.workspace_id,
                            "workspace_id": ws_row.workspace_id,
                            "operation_id": latest_op.operation_id if latest_op else None,
                            "operation_type": latest_op.operation_type if latest_op else None,
                            "parent_operation_id": latest_op.parent_operation_id if latest_op else None,
                            "status": latest_op.execution_status if latest_op else "completed",
                            "execution_status": latest_op.execution_status if latest_op else "completed",
                            "persistence_status": latest_op.persistence_status if latest_op else "saved",
                            "progress": latest_op.progress if latest_op else 100.0,
                            "result": (json.loads(latest_op.result_json) if latest_op and latest_op.result_json else {}) or {},
                            "created_at": ws_row.created_at.isoformat() if ws_row.created_at else None,
                            "completed_at": ws_row.updated_at.isoformat() if ws_row.updated_at else None,
                            "api_version": "1",
                        }

        if job_status is None:
            raise HTTPException(status_code=404, detail="Job not found")

        job_status.setdefault("api_version", "1")

        # If job is completed and has results, convert file paths to URLs
        if job_status.get("status") == "completed" and job_status.get("result"):
            result = job_status["result"]

            # Convert output file path to URL
            mesh_path = first_result_path(result)
            _is_mesh_artifact = bool(
                mesh_path
                and Path(str(mesh_path)).suffix.lower() in {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply"}
                and result.get("artifact_type") != "motion"
            )
            if mesh_path and _is_mesh_artifact:
                try:
                    mesh_path = str(_resolve_job_asset_file(job_id, job_status, result, mesh_path))
                except HTTPException:
                    mesh_path = None
            if result.get("artifact_type") == "motion":
                clip_ref = result.get("asset_id") or f"job-{job_id}"
                result.setdefault("motion_clip_id", str(clip_ref))
                result.setdefault("clip_url", f"/api/v1/motion/clips/{result['motion_clip_id']}")

            if mesh_path and os.path.exists(mesh_path) and _is_mesh_artifact:
                # Preserve native mesh extension (e.g. .obj for quads) instead of forcing GLB triangulation
                mesh_ext = Path(str(mesh_path)).suffix.lower().lstrip(".") or "glb"
                if mesh_ext == "gltf":
                    mesh_ext = "glb"
                mesh_url = f"{request.base_url}api/v1/system/jobs/{job_id}/download?artifact_format={mesh_ext}"
                result["mesh_url"] = mesh_url
                result["model_url"] = mesh_url

                # Add file info
                file_stats = os.stat(mesh_path)
                result["mesh_file_info"] = {
                    "filename": os.path.basename(mesh_path),
                    "file_size_bytes": file_stats.st_size,
                    "file_size_mb": round(file_stats.st_size / (1024 * 1024), 2),
                    "content_type": get_content_type_for_file(mesh_path),
                    "file_extension": Path(mesh_path).suffix,
                }

                # Register the generated mesh as a file_id so downstream operations (retopo, UV, auto-rig) can chain seamlessly
                try:
                    from api.routers.file_upload import store_file_metadata_impl
                    file_store = getattr(request.app.state, "file_store", None)
                    file_info = {
                        "original_filename": os.path.basename(mesh_path),
                        "file_path": mesh_path,
                        "file_type": "mesh",
                        "file_size_mb": round(file_stats.st_size / (1024 * 1024), 2),
                    }
                    await store_file_metadata_impl(file_store, f"job-{job_id}", file_info)
                    result["file_id"] = f"job-{job_id}"
                except Exception as ex:
                    logger.debug(f"Failed to register job result file metadata: {ex}")
                    result["file_id"] = f"job-{job_id}"

            # Resolve thumbnail candidates through the same workspace boundary as mesh outputs.
            inputs_dict = job_status.get("inputs")
            if not isinstance(inputs_dict, dict):
                inputs_dict = {}
            input_asset_id = (
                inputs_dict.get("image_file_id")
                or inputs_dict.get("input_asset_id")
                or inputs_dict.get("source_asset_id")
                or inputs_dict.get("asset_id")
            )
            thumbnail_path = result.get("thumbnail_path") or result.get("thumbnail")
            if thumbnail_path:
                try:
                    thumbnail_path = str(
                        _resolve_job_asset_file(
                            job_id,
                            job_status,
                            result,
                            thumbnail_path,
                            asset_id=str(input_asset_id) if input_asset_id else None,
                            file_type="image",
                        )
                    )
                except HTTPException:
                    thumbnail_path = None

            if not thumbnail_path and result.get("asset_root"):
                try:
                    root = _resolve_job_asset_root(job_id, job_status, result)
                except HTTPException:
                    root = None
                if root is not None:
                    for relative in [
                        "previews/thumbnail.png",
                        "previews/preview.jpg",
                        "previews/thumbnail.jpg",
                        "previews/preview.png",
                        "previews/reference.png",
                        "reference.png",
                        "input.png",
                    ]:
                        try:
                            candidate = _resolve_job_asset_file(
                                job_id, job_status, result, root / relative
                            )
                        except HTTPException:
                            continue
                        thumbnail_path = str(candidate)
                        result["thumbnail_path"] = thumbnail_path
                        break

            if not thumbnail_path:
                raw_mesh_path = (
                    result.get("mesh_path")
                    or result.get("output_path")
                    or result.get("output_mesh_path")
                )
                if raw_mesh_path:
                    try:
                        safe_mesh_path = _resolve_job_asset_file(
                            job_id, job_status, result, raw_mesh_path
                        )
                    except HTTPException:
                        safe_mesh_path = None
                    if safe_mesh_path is not None:
                        root = _resolve_job_asset_root(job_id, job_status, result)
                        for candidate_name in [
                            f"{safe_mesh_path.stem}_thumb.png",
                            f"{safe_mesh_path.stem}_preview.png",
                            "previews/thumbnail.png",
                            "input.png",
                        ]:
                            candidate_path = (
                                safe_mesh_path.parent / candidate_name
                                if "/" not in candidate_name
                                else root / candidate_name
                            )
                            try:
                                safe_candidate = _resolve_job_asset_file(
                                    job_id, job_status, result, candidate_path
                                )
                            except HTTPException:
                                continue
                            thumbnail_path = str(safe_candidate)
                            result["thumbnail_path"] = thumbnail_path
                            break

            # If thumbnail is absent, generate it only beside a validated mesh path.
            if (not thumbnail_path or not os.path.exists(thumbnail_path)) and mesh_path and _is_mesh_artifact:
                try:
                    from core.utils.thumbnail_utils import generate_mesh_thumbnail
                    m_p = Path(mesh_path)
                    auto_thumb = m_p.parent / f"{m_p.stem}_thumb.png"
                    safe_thumb = _resolve_job_asset_file(
                        job_id, job_status, result, auto_thumb, strict=False
                    )
                    if not safe_thumb.exists():
                        generate_mesh_thumbnail(str(mesh_path), str(safe_thumb))
                    if safe_thumb.is_file() and safe_thumb.stat().st_size > 0:
                        thumbnail_path = str(safe_thumb)
                        result["thumbnail_path"] = thumbnail_path
                except (HTTPException, OSError, RuntimeError, ValueError) as auto_thumb_err:
                    logger.debug("Failed to auto-render thumbnail for mesh: %s", auto_thumb_err)

            # Reference-image fallback is allowed only for a registered upload or workspace file.
            if not thumbnail_path or not os.path.exists(thumbnail_path):
                cand_input = (
                    inputs_dict.get("image_path")
                    or inputs_dict.get("image")
                    or inputs_dict.get("texture_image_path")
                )
                if cand_input:
                    try:
                        safe_input = _resolve_job_asset_file(
                            job_id,
                            job_status,
                            result,
                            cand_input,
                            asset_id=str(input_asset_id) if input_asset_id else None,
                            file_type="image",
                        )
                    except HTTPException:
                        safe_input = None
                    if safe_input is not None:
                        thumbnail_path = str(safe_input)
                        result["thumbnail_path"] = thumbnail_path

            # Always populate thumbnail_url for completed jobs
            thumbnail_url = (
                f"{request.base_url}api/v1/system/jobs/{job_id}/thumbnail"
            )
            result["thumbnail_url"] = thumbnail_url

            # Canonical production artifact URLs (game-ready GLB by default,
            # mesh/mesh.glb for the source view). Stable across restarts
            # because they only reference this job's download endpoints.
            _ensure_production_result_urls(job_id, result)

            if thumbnail_path and os.path.exists(thumbnail_path):
                # Add thumbnail file info
                thumb_stats = os.stat(thumbnail_path)
                result["thumbnail_file_info"] = {
                    "filename": os.path.basename(thumbnail_path),
                    "file_size_bytes": thumb_stats.st_size,
                    "file_size_mb": round(thumb_stats.st_size / (1024 * 1024), 2),
                    "content_type": get_content_type_for_file(thumbnail_path),
                    "file_extension": Path(thumbnail_path).suffix,
                }

            # T-06: Populate URLs for candidate variations
            if "candidates" in result and isinstance(result["candidates"], list):
                for cand in result["candidates"]:
                    cid = cand.get("candidate_id", 0)
                    cand["thumbnail_url"] = f"{request.base_url}api/v1/system/jobs/{job_id}/candidates/{cid}/thumbnail"
                    cand["model_url"] = f"{request.base_url}api/v1/system/jobs/{job_id}/candidates/{cid}/download"

        # Publish the input-image URL only when the source belongs to this job's workspace
        # or its explicitly identified uploaded-image asset directory.
        inputs = job_status.get("inputs")
        if isinstance(inputs, dict):
            input_image_path = inputs.get("image_path")
            input_asset_id = (
                inputs.get("image_file_id")
                or inputs.get("input_asset_id")
                or inputs.get("source_asset_id")
                or inputs.get("asset_id")
            )
            if input_image_path:
                try:
                    safe_input_path = _resolve_job_asset_file(
                        job_id,
                        job_status,
                        job_status.get("result") or {},
                        input_image_path,
                        asset_id=str(input_asset_id) if input_asset_id else None,
                        file_type="image",
                    )
                except HTTPException:
                    safe_input_path = None
                if safe_input_path is not None and safe_input_path.is_file():
                    job_status["input_image_url"] = (
                        f"{request.base_url}api/v1/system/jobs/{job_id}/input"
                    )
                    input_stats = safe_input_path.stat()
                    job_status["input_image_file_info"] = {
                        "filename": safe_input_path.name,
                        "file_size_bytes": input_stats.st_size,
                        "file_size_mb": round(input_stats.st_size / (1024 * 1024), 2),
                        "content_type": get_content_type_for_file(str(safe_input_path)),
                        "file_extension": safe_input_path.suffix,
                    }

        # Enrich with workspace state and output assets from SQLite
        from core.scheduler.database_manager import DatabaseManager
        db = DatabaseManager()
        ws_id = (
            job_status.get("workspace_id")
            or (job_status.get("inputs") or {}).get("workspace_id")
            or (job_status.get("metadata") or {}).get("workspace_id")
            or job_id
        )
        ws = db.get_workspace(ws_id)
        if ws:
            job_status["workspace_id"] = ws.workspace_id
            job_status["route_path"] = f"/workspace/generate/{ws.workspace_id}"
            job_status["active_mesh_asset_id"] = ws.active_mesh_asset_id
            job_status["workspace_status"] = ws.status
            assets = db.list_workspace_assets(ws.workspace_id)
            job_status["assets"] = [a.to_dict() for a in assets]
            if ws.active_mesh_asset_id:
                active_asset = db.get_asset(ws.active_mesh_asset_id)
                if active_asset:
                    job_status["active_mesh_asset"] = active_asset.to_dict()
                    try:
                        active_path = resolve_workspace_asset_path(
                            ws.workspace_id, active_asset.relative_path,
                            asset_id=active_asset.asset_id, file_type=active_asset.file_type,
                        )
                    except (OSError, RuntimeError, ValueError):
                        active_path = None
                    if active_path is not None and active_path.is_file():
                        job_status.setdefault("result", {})
                        if not job_status["result"].get("mesh_url"):
                            active_ext = active_path.suffix.lower().lstrip(".") or "glb"
                            if active_ext == "gltf":
                                active_ext = "glb"
                            mesh_url = f"{request.base_url}api/v1/system/jobs/{job_id}/download?artifact_format={active_ext}"
                            job_status["result"]["mesh_url"] = mesh_url
                            job_status["result"]["model_url"] = mesh_url
                            job_status["result"]["mesh_path"] = str(active_path)

        op_id = job_status.get("operation_id") or (job_status.get("inputs") or {}).get("operation_id") or (job_status.get("metadata") or {}).get("operation_id")
        if op_id:
            op = db.get_operation(op_id)
            if op:
                job_status["operation_id"] = op.operation_id
                job_status["execution_status"] = op.execution_status
                job_status["persistence_status"] = op.persistence_status
                existing_operation = job_status.get("operation")
                job_status["operation"] = {
                    **(existing_operation if isinstance(existing_operation, dict) else {}),
                    "operation_id": op.operation_id,
                    "input_asset_id": op.input_asset_id,
                    "parent_operation_id": op.parent_operation_id,
                    "operation_type": op.operation_type,
                    "execution_status": op.execution_status,
                    "persistence_status": op.persistence_status,
                }

        return job_status
    except HTTPException:
        raise
    except Exception as e:
        import traceback 
        traceback.print_exc()
        raise HTTPException(
            status_code=500, detail=sanitize_error_message(f"Error retrieving job status: {str(e)}")
        )


@router.get("/workspace/operations/{operation_id}", summary="Get SQLite-backed workspace operation status")
async def get_workspace_operation_status(operation_id: str, _: bool = Depends(verify_api_key)):
    """Read workspace operation progress directly from SQLite."""
    from core.scheduler.database_manager import DatabaseManager
    from core.scheduler.database_models import ExecutionStatus

    operation = DatabaseManager().get_operation(operation_id)
    if not operation:
        raise HTTPException(status_code=404, detail=f"Operation {operation_id} not found")

    result = json.loads(operation.result_json) if operation.result_json else {}
    error = json.loads(operation.error_json) if operation.error_json else None
    asset_id = result.get("asset_id")
    format_ext = result.get("format", "glb")
    model_url = f"/api/v1/system/jobs/{asset_id or operation_id}/download?artifact_format={format_ext}" if operation.execution_status == ExecutionStatus.COMPLETED else None

    return {
        "operation_id": operation.operation_id,
        "workspace_id": operation.workspace_id,
        "input_asset_id": operation.input_asset_id,
        "parent_operation_id": operation.parent_operation_id,
        "operation_type": operation.operation_type,
        "status": operation.execution_status,
        "execution_status": operation.execution_status,
        "persistence_status": operation.persistence_status,
        "progress": float(operation.progress or 0.0),
        "stage": (operation.to_dict().get("logs") or [{}])[-1].get("message"),
        "logs": operation.to_dict().get("logs") or [],
        "result": {
            "format": format_ext,
            "stats": result.get("stats") or {},
            "algorithm": result.get("algorithm"),
            "asset_id": asset_id,
            "relative_mesh_path": result.get("relative_mesh_path"),
            "model_url": model_url,
            "levels": result.get("levels"),
            "source": result.get("source"),
            "config": result.get("config"),
            "method": result.get("method"),
            "quality": result.get("quality"),
            "metrics": result.get("metrics"),
            "parts": result.get("parts"),
            "backend": result.get("backend"),
            "qa_status": result.get("qa_status"),
            "warnings": result.get("warnings"),
        },
        "error": error,
        "model_url": model_url,
        "created_at": operation.created_at.isoformat() if operation.created_at else None,
        "completed_at": operation.completed_at.isoformat() if operation.completed_at else None,
    }


@router.post("/workspace/operations/{operation_id}/cancel", summary="Cancel a workspace operation")
async def cancel_workspace_operation(operation_id: str, _: bool = Depends(verify_api_key)):
    """Cancel a queued or processing workspace operation in the authoritative SQLite state machine."""
    from core.scheduler.database_manager import DatabaseManager
    from core.scheduler.database_models import ExecutionStatus

    db = DatabaseManager()
    operation = db.get_operation(operation_id)
    if not operation:
        raise HTTPException(status_code=404, detail=f"Operation {operation_id} not found")
    if operation.execution_status == ExecutionStatus.CANCELLED:
        return {"success": True, "operation_id": operation_id, "status": ExecutionStatus.CANCELLED}
    if operation.execution_status not in {ExecutionStatus.QUEUED, ExecutionStatus.PROCESSING}:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot cancel operation in state '{operation.execution_status}'",
        )

    try:
        db.update_operation_execution_status(
            operation_id,
            ExecutionStatus.CANCELLED,
            error="Cancelled by user",
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return {"success": True, "operation_id": operation_id, "status": ExecutionStatus.CANCELLED}


@router.get("/workspace/generate/{workspace_id}", summary="Get workspace state for deep link")
@router.get("/workspace/{workspace_id}", summary="Get workspace state")
async def get_workspace_route_lookup(workspace_id: str, request: Request, _: bool = Depends(verify_api_key)):
    """
    Support route lookup /workspace/generate/{workspace_id} from authoritative SQLite DB without rerunning inference.
    """
    from core.scheduler.database_manager import DatabaseManager
    db = DatabaseManager()
    ws = db.get_workspace(workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    assets = db.list_workspace_assets(workspace_id)
    operations = db.list_workspace_operations(workspace_id)
    active_mesh = db.get_asset(ws.active_mesh_asset_id) if ws.active_mesh_asset_id else None

    mesh_url = None
    if active_mesh:
        try:
            active_path = resolve_workspace_asset_path(
                ws.workspace_id, active_mesh.relative_path,
                asset_id=active_mesh.asset_id, file_type=active_mesh.file_type,
            )
        except (OSError, RuntimeError, ValueError):
            active_path = None
        if active_path is not None and active_path.is_file():
            active_ext = active_path.suffix.lower().lstrip(".") or "glb"
            if active_ext == "gltf":
                active_ext = "glb"
            mesh_url = f"{request.base_url}api/v1/system/jobs/{workspace_id}/download?artifact_format={active_ext}"

    return {
        "workspace_id": ws.workspace_id,
        "name": ws.name,
        "status": ws.status,
        "active_mesh_asset_id": ws.active_mesh_asset_id,
        "active_mesh": active_mesh.to_dict() if active_mesh else None,
        "mesh_url": mesh_url,
        "route_path": f"/workspace/generate/{ws.workspace_id}",
        "created_at": ws.created_at.isoformat() if ws.created_at else None,
        "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
        "settings": ws.to_dict().get("settings", {}),
        "assets": [a.to_dict() for a in assets],
        "operations": [op.to_dict() for op in operations],
    }


@router.post("/workspaces", summary="Create a workspace with storage directory tree")
async def create_workspace_route(
    workspace_id: str = Body(...),
    name: str | None = Body(None),
    _: bool = Depends(verify_api_key),
):
    """Create a workspace record and its storage directory tree (MCP-13)."""
    from core.scheduler.database_manager import DatabaseManager

    safe_ws_id = os.path.basename(workspace_id)
    if safe_ws_id != workspace_id or not re.fullmatch(r"[A-Za-z0-9_-]+", safe_ws_id):
        raise HTTPException(status_code=400, detail="Invalid workspace identifier")

    try:
        # MCP-13: create storage directory tree first (idempotent), then DB row
        # If DB row creation fails, the empty storage directory is harmless.
        # If tree creation fails, no DB row is created.
        get_workspace_storage_manager().create_workspace_tree(safe_ws_id)

        db = DatabaseManager()
        ws = db.create_workspace(workspace_id=safe_ws_id, name=name or safe_ws_id)

        return {
            "workspace_id": ws.workspace_id,
            "name": ws.name,
            "status": ws.status,
            "active_mesh_asset_id": ws.active_mesh_asset_id,
            "created_at": ws.created_at.isoformat() if ws.created_at else None,
            "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
        }
    except Exception as exc:
        logger.error("Failed to create workspace %s: %s", safe_ws_id, exc)
        raise HTTPException(status_code=500, detail="Failed to create workspace")


@router.get(
    "/workspace/{workspace_id}/assets/{source_asset_id}/outputs",
    summary="List persisted operation outputs for a selected workspace source mesh",
)
def get_source_operation_outputs(
    workspace_id: str,
    source_asset_id: str,
    category: str = Query(..., min_length=1, max_length=32),
    _: bool = Depends(verify_api_key),
):
    """Return only retained, on-disk outputs descended from one source mesh."""
    from core.scheduler.database_manager import DatabaseManager

    safe_workspace_id = os.path.basename(workspace_id)
    try:
        if safe_workspace_id != workspace_id or not re.fullmatch(r"[A-Za-z0-9_-]+", safe_workspace_id):
            raise ValueError("Invalid workspace identifier")
        get_workspace_storage_manager().assert_safe_id(safe_workspace_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid workspace identifier") from exc

    category_types = {
        "retopology": {"retopology", "mesh_retopology", "remesh"},
        "refine": {"refine", "mesh_refinement"},
        "rigging": {"rigging", "rig", "auto_rig"},
        "segment": {"segmentation", "mesh_segmentation", "segment"},
        "texture": {"texture", "texture_painting", "mesh_painting", "pbr", "image_mesh_painting", "text_mesh_painting"},
        "lod": {"lod", "mesh_lod"},
        "collision": {"collision", "mesh_collision"},
        "bake": {"bake", "mesh_bake"},
    }
    operation_types = category_types.get(category.strip().lower())
    if operation_types is None:
        raise HTTPException(status_code=422, detail="Unsupported output category")

    with closing(DatabaseManager()) as db:
        workspace = db.get_workspace(safe_workspace_id)
        if not workspace:
            raise HTTPException(status_code=404, detail="Workspace not found")

        assets = db.list_workspace_assets(safe_workspace_id)
        assets_by_id = {asset.asset_id: asset for asset in assets}
        source_asset = assets_by_id.get(source_asset_id)
        if (
            not source_asset
            or source_asset.workspace_id != safe_workspace_id
            or source_asset.file_type != "mesh"
            or not source_asset.is_retained
            or source_asset.status not in (None, "available")
        ):
            raise HTTPException(status_code=404, detail="Source mesh is not available in this workspace")

        try:
            storage_manager = get_workspace_storage_manager()
            workspace_root = storage_manager.get_workspace_dir(safe_workspace_id).resolve()
        except (OSError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Invalid workspace storage identity") from exc

        def resolve_workspace_file(relative_path: Optional[str]) -> Optional[Path]:
            if not isinstance(relative_path, str) or not re.fullmatch(
                r"[A-Za-z0-9_-][A-Za-z0-9_. -]*(?:/[A-Za-z0-9_-][A-Za-z0-9_. -]*)*",
                relative_path,
            ):
                return None
            try:
                candidate = (workspace_root / relative_path).resolve()
                if candidate.is_file() and candidate.is_relative_to(workspace_root):
                    return candidate
            except (OSError, RuntimeError, ValueError):
                return None
            return None

        if not resolve_workspace_file(source_asset.relative_path):
            raise HTTPException(status_code=404, detail="Source mesh file is missing")

        operations = db.list_workspace_operations(safe_workspace_id)
        operations_by_id = {operation.operation_id: operation for operation in operations}
        assets_by_operation: Dict[str, List[Any]] = {}
        for asset in assets:
            if asset.operation_id:
                assets_by_operation.setdefault(asset.operation_id, []).append(asset)

        root_mesh_assets = [
            item.asset_id
            for item in assets
            if item.file_type == "mesh"
            and item.is_retained
            and item.status in (None, "available")
            and (
                not item.operation_id
                or str(getattr(operations_by_id.get(item.operation_id), "operation_type", "") or "").lower()
                in {"", "generate", "upload"}
            )
        ]
        single_root_workspace = len(root_mesh_assets) == 1 and root_mesh_assets[0] == source_asset_id

        def descends_from_source(operation: Any, visited: Optional[set] = None) -> bool:
            if not operation:
                return False
            seen = set(visited or ())
            if operation.operation_id in seen:
                return False
            seen.add(operation.operation_id)

            if operation.input_asset_id == source_asset_id:
                return True

            parent = operations_by_id.get(operation.parent_operation_id) if operation.parent_operation_id else None
            if parent:
                parent_asset_ids = {
                    item.asset_id for item in assets_by_operation.get(parent.operation_id, ())
                }
                if not parent_asset_ids or operation.input_asset_id in parent_asset_ids:
                    if descends_from_source(parent, seen):
                        return True

            input_asset = assets_by_id.get(operation.input_asset_id)
            if input_asset and input_asset.operation_id:
                input_operation = operations_by_id.get(input_asset.operation_id)
                if input_operation and descends_from_source(input_operation, seen):
                    return True
            if not operation.input_asset_id and not operation.parent_operation_id and single_root_workspace:
                return True
            return False

        mesh_formats = {"glb", "gltf", "obj", "fbx", "ply", "stl"}
        output_operations = []
        for operation in reversed(operations):
            if str(operation.operation_type or "").lower() not in operation_types:
                continue
            if operation.execution_status != "completed" or operation.persistence_status != "saved":
                continue
            if not descends_from_source(operation):
                continue

            output_items = []
            for asset in reversed(assets_by_operation.get(operation.operation_id, ())):
                if asset.asset_id == source_asset_id or not asset.is_retained or asset.status not in (None, "available"):
                    continue
                output_path = resolve_workspace_file(asset.relative_path)
                if not output_path:
                    continue

                extension = output_path.suffix.lower().lstrip(".")
                can_load = asset.file_type == "mesh" and extension in mesh_formats
                download_url = f"/api/v1/system/jobs/{asset.asset_id}/download"
                if extension == "gltf":
                    # A standalone GLB embeds glTF sidecar buffers and textures.
                    download_url += "?artifact_format=glb"
                thumbnail_url = None
                if asset.file_type == "mesh" or (asset.thumbnail_path and resolve_workspace_file(asset.thumbnail_path)):
                    thumbnail_url = f"/api/v1/system/jobs/{asset.asset_id}/thumbnail"
                elif asset.file_type in {"image", "texture"} and extension in {"png", "jpg", "jpeg", "webp"}:
                    thumbnail_url = download_url

                output_items.append({
                    "asset_id": asset.asset_id,
                    "filename": asset.original_filename or output_path.name,
                    "file_type": asset.file_type,
                    "asset_type": asset.asset_type,
                    "format": extension.upper() if extension else str(asset.file_type).upper(),
                    "size_bytes": int(asset.byte_size or 0),
                    "created_at": asset.created_at.isoformat() if asset.created_at else None,
                    "thumbnail_url": thumbnail_url,
                    "download_url": download_url,
                    "can_load_in_viewer": can_load,
                })

            if output_items:
                output_operations.append({
                    "operation_id": operation.operation_id,
                    "operation_type": operation.operation_type,
                    "created_at": operation.created_at.isoformat() if operation.created_at else None,
                    "outputs": output_items,
                })

        return {
            "workspace_id": workspace_id,
            "source_asset_id": source_asset_id,
            "category": category.strip().lower(),
            "operations": output_operations,
        }


@router.get("/adapters", summary="List registered adapters")
async def list_adapters(request: Request, _: bool = Depends(verify_api_key)):
    """List all registered model adapters"""
    try:
        scheduler = await get_scheduler(request)
        status = await scheduler.get_system_status()

        adapters = []
        for model_id, model_info in status.get("models", {}).items():
            adapters.append(
                {
                    "model_id": model_id,
                    "feature_type": model_info.get("feature_type"),
                    "status": model_info.get("status"),
                    "vram_requirement": model_info.get("vram_requirement"),
                    "processing_count": model_info.get("processing_count", 0),
                    "supported_formats": model_info.get("supported_formats", {}),
                }
            )

        return {
            "adapters": adapters,
            "total_count": len(adapters),
            "by_feature": status.get("features", {}),
            "by_status": {
                "loaded": len([a for a in adapters if a["status"] == "loaded"]),
                "unloaded": len([a for a in adapters if a["status"] == "unloaded"]),
                "loading": len([a for a in adapters if a["status"] == "loading"]),
                "error": len([a for a in adapters if a["status"] == "error"]),
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error listing adapters: {str(e)}")


def get_content_type_for_file(file_path: str) -> str:
    """Determine appropriate content type for a file"""
    file_ext = Path(file_path).suffix.lower()

    # Custom mappings for 3D formats
    content_type_mapping = {
        ".glb": "model/gltf-binary",
        ".gltf": "model/gltf+json",
        ".obj": "application/wavefront-obj",
        ".fbx": "model/fbx",
        ".ply": "model/ply",
        ".stl": "model/stl",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tiff": "image/tiff",
        ".json": "application/json",
        ".txt": "text/plain",
        ".log": "text/plain",
    }

    if file_ext in content_type_mapping:
        return content_type_mapping[file_ext]

    # Fallback to mimetypes guess
    mime_type, _ = mimetypes.guess_type(file_path)
    return mime_type or "application/octet-stream"


async def _serve_asset_file(
    storage_base: Path,
    asset,
    requested_format: Optional[str],
    filename: Optional[str],
) -> Optional[FileResponse]:
    """Serve an asset's stored file, converting it when another mesh format is asked for."""
    try:
        file_path = resolve_workspace_asset_path(
            asset.workspace_id, asset.relative_path,
            asset_id=asset.asset_id, file_type=asset.file_type,
        )
    except (OSError, RuntimeError, ValueError):
        return None
    if not file_path.is_file():
        return None

    mgr = get_workspace_storage_manager()
    fmt = (requested_format or "").lower().lstrip(".")
    if fmt in mgr.CONVERTIBLE_MESH_FORMATS and file_path.suffix.lower() != f".{fmt}":
        try:
            converted, temp_dir = await asyncio.to_thread(mgr.ensure_artifact_format, file_path, fmt)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return FileResponse(
            path=str(converted),
            filename=filename or f"{file_path.stem}.{fmt}",
            media_type=get_content_type_for_file(str(converted)),
            background=BackgroundTask(shutil.rmtree, str(temp_dir), ignore_errors=True) if temp_dir else None,
        )

    return FileResponse(
        path=str(file_path),
        filename=filename or asset.original_filename,
        media_type=get_content_type_for_file(str(file_path)),
    )


@router.get("/jobs/{job_id}/download", summary="Download job result")
async def download_job_result(
    job_id: str,
    request: Request,
    format: Optional[str] = Query(
        None, description="Response format: 'file' (default) or 'base64'"
    ),
    artifact_format: Optional[str] = Query(
        None,
        description="Canonical artifact format",
    ),
    filename: Optional[str] = Query(None, description="Custom filename for download"),
    _: bool = Depends(verify_api_key),
):
    """
    Download the result file of a completed job.

    Args:
        job_id: The job ID to download results for
        format: Response format ('file' for direct download, 'base64' for JSON response)
        filename: Optional custom filename for the download

    Returns:
        FileResponse for direct download or JSON with base64 data
    """
    try:
        if job_id.startswith("preview_"):
            job_id = job_id[len("preview_"):]
        requested_artifact_format = (
            artifact_format.strip().lower()
            if isinstance(artifact_format, str) and artifact_format.strip()
            else None
        )
        logger.info(
            "Export request: job_id=%s requested_format=%s filename=%s response=%s",
            job_id, requested_artifact_format or "default", filename or "auto", format or "file",
        )
        scheduler = await get_scheduler(request)
        job_status = await scheduler.get_job_status(job_id)

        if job_status is None:
            from core.scheduler.database_manager import DatabaseManager
            db = DatabaseManager()
            ws = db.get_workspace(job_id)
            storage_base = get_storage_base_dir().resolve()
            asset = None
            if ws and ws.active_mesh_asset_id:
                active_asset = db.get_asset(ws.active_mesh_asset_id)
                if active_asset and active_asset.file_type == "mesh":
                    asset = active_asset
            def _saved_parts_archive(asset_record):
                if not asset_record or not asset_record.operation_id:
                    return None
                operation = db.get_operation(asset_record.operation_id)
                if not operation or not operation.result_json:
                    return None
                try:
                    operation_result = json.loads(operation.result_json)
                except (TypeError, json.JSONDecodeError):
                    return None
                relative_archive = operation_result.get("parts_archive_relative_path")
                if not relative_archive:
                    return None
                try:
                    archive_path = get_workspace_storage_manager().resolve_workspace_path(
                        asset_record.workspace_id, relative_archive, strict=True
                    )
                except (OSError, RuntimeError, ValueError):
                    return None
                if archive_path.is_file():
                    return archive_path
                return None

            if asset and ws:
                if requested_artifact_format == "zip":
                    archive_path = _saved_parts_archive(asset)
                    if archive_path:
                        return FileResponse(
                            path=str(archive_path),
                            filename=filename or f"{Path(asset.original_filename).stem}_parts.zip",
                            media_type="application/zip",
                        )
                    raise HTTPException(status_code=404, detail="No saved individual segmentation parts are available for this asset")
                served = await _serve_asset_file(storage_base, asset, requested_artifact_format, filename)
                if served is not None:
                    return served
            elif ws and ws.source_asset_id:
                source_asset = db.get_asset(ws.source_asset_id)
                if source_asset and source_asset.file_type == "image":
                    try:
                        source_path = resolve_workspace_asset_path(
                            source_asset.workspace_id, source_asset.relative_path,
                            asset_id=source_asset.asset_id, file_type=source_asset.file_type,
                        )
                    except (OSError, RuntimeError, ValueError):
                        source_path = None
                    if source_path is not None and source_path.is_file():
                        return FileResponse(path=str(source_path), filename=filename or source_asset.original_filename, media_type=get_content_type_for_file(str(source_path)))
            asset = db.get_asset(job_id)
            if asset:
                storage_base = get_storage_base_dir().resolve()
                if requested_artifact_format == "zip":
                    archive_path = _saved_parts_archive(asset)
                    db.close()
                    if archive_path:
                        return FileResponse(
                            path=str(archive_path),
                            filename=filename or f"{Path(asset.original_filename).stem}_parts.zip",
                            media_type="application/zip",
                        )
                    raise HTTPException(status_code=404, detail="No saved individual segmentation parts are available for this asset")
                try:
                    served = await _serve_asset_file(storage_base, asset, requested_artifact_format, filename)
                except Exception:
                    db.close()
                    raise
                if served is not None:
                    db.close()
                    return served
            op = db.get_operation(job_id)
            if op:
                storage_base = get_storage_base_dir().resolve()
                if op.result_json:
                    try:
                        op_res = json.loads(op.result_json)
                        if isinstance(op_res, dict):
                            if requested_artifact_format == "zip" and op.workspace_id:
                                relative_archive = op_res.get("parts_archive_relative_path")
                                if relative_archive:
                                    try:
                                        archive_path = get_workspace_storage_manager().resolve_workspace_path(
                                            op.workspace_id, relative_archive, strict=True
                                        )
                                    except (OSError, RuntimeError, ValueError):
                                        archive_path = None
                                    if archive_path is not None and archive_path.is_file():
                                        return FileResponse(
                                            path=str(archive_path),
                                            filename=filename or f"{op.operation_id}_parts.zip",
                                            media_type="application/zip",
                                        )
                                if op.operation_type in {"segmentation", "mesh_segmentation"}:
                                    raise HTTPException(status_code=404, detail="Individual segmentation parts were not saved for this operation")
                            out_p = op_res.get("output_path")
                            if out_p and op.workspace_id:
                                try:
                                    out_p_path = resolve_workspace_asset_path(op.workspace_id, out_p)
                                except (OSError, RuntimeError, ValueError):
                                    out_p_path = None
                                if out_p_path is not None and out_p_path.is_file():
                                    return FileResponse(
                                        path=str(out_p_path),
                                        filename=filename or out_p_path.name,
                                        media_type=get_content_type_for_file(str(out_p_path)),
                                    )
                            # Serve the textured mesh when requested (artifact_format=textured).
                            if requested_artifact_format == "textured":
                                textured_p = op_res.get("textured_mesh_path")
                                if textured_p and op.workspace_id:
                                    try:
                                        textured_path = resolve_workspace_asset_path(op.workspace_id, textured_p)
                                    except (OSError, RuntimeError, ValueError):
                                        textured_path = None
                                    if textured_path is not None and textured_path.is_file():
                                        return FileResponse(
                                            path=str(textured_path),
                                            filename=filename or textured_path.name,
                                            media_type=get_content_type_for_file(str(textured_path)),
                                        )
                                # Fallback: scan workspace mesh directory for any textured mesh
                                # (no hardcoded filename).
                                if op.workspace_id:
                                    try:
                                        mesh_dir = get_workspace_storage_manager().resolve_workspace_path(
                                            op.workspace_id, "mesh", strict=True
                                        )
                                    except (OSError, RuntimeError, ValueError):
                                        mesh_dir = None
                                    if mesh_dir is not None and mesh_dir.is_dir():
                                        matches = [
                                            p for p in sorted(mesh_dir.iterdir())
                                            if p.is_file() and not p.is_symlink()
                                        ]
                                        if matches:
                                            textured_ws = matches[0]
                                            try:
                                                textured_ws = textured_ws.resolve(strict=True)
                                                textured_ws.relative_to(mesh_dir)
                                            except (OSError, RuntimeError, ValueError):
                                                textured_ws = None
                                            if textured_ws is not None:
                                                return FileResponse(
                                                    path=str(textured_ws),
                                                    filename=filename or textured_ws.name,
                                                    media_type=get_content_type_for_file(str(textured_ws)),
                                                )
                            rel_p = op_res.get("relative_mesh_path")
                            if rel_p and op.workspace_id:
                                try:
                                    rel_path = resolve_workspace_asset_path(op.workspace_id, rel_p)
                                except (OSError, RuntimeError, ValueError):
                                    rel_path = None
                                if rel_path is not None and rel_path.is_file():
                                    return FileResponse(
                                        path=str(rel_path),
                                        filename=filename or rel_path.name,
                                        media_type=get_content_type_for_file(str(rel_path)),
                                    )
                            op_asset_id = op_res.get("asset_id")
                            if op_asset_id:
                                op_ast = db.get_asset(op_asset_id)
                                if op_ast and op_ast.workspace_id and op_ast.relative_path:
                                    try:
                                        ast_file = resolve_workspace_asset_path(
                                            op_ast.workspace_id, op_ast.relative_path,
                                            asset_id=op_ast.asset_id, file_type=op_ast.file_type,
                                        )
                                    except (OSError, RuntimeError, ValueError):
                                        ast_file = None
                                    if ast_file is not None and ast_file.is_file():
                                        return FileResponse(
                                            path=str(ast_file),
                                            filename=filename or op_ast.original_filename,
                                            media_type=get_content_type_for_file(str(ast_file)),
                                        )
                    except Exception as ast_error:
                        logger.debug("Optional operation AST artifact unavailable: %s", ast_error, exc_info=True)
                if op.workspace_id:
                    op_ws = db.get_workspace(op.workspace_id)
                    if op_ws and op_ws.active_mesh_asset_id:
                        active_ast = db.get_asset(op_ws.active_mesh_asset_id)
                        if active_ast and active_ast.relative_path:
                            try:
                                ast_file = resolve_workspace_asset_path(
                                    op.workspace_id, active_ast.relative_path,
                                    asset_id=active_ast.asset_id, file_type=active_ast.file_type,
                                )
                            except (OSError, RuntimeError, ValueError):
                                ast_file = None
                            if ast_file is not None and ast_file.is_file():
                                return FileResponse(
                                    path=str(ast_file),
                                    filename=filename or active_ast.original_filename,
                                    media_type=get_content_type_for_file(str(ast_file)),
                                )
                    mgr = get_workspace_storage_manager()
                    artifact_ext = (requested_artifact_format or "glb").strip().lower()
                    artifact_ext = artifact_ext if artifact_ext.startswith(".") else f".{artifact_ext}"
                    dyn, converted_tmp = await asyncio.to_thread(
                        mgr.find_or_convert_artifact,
                        op.workspace_id, "generate", artifact_ext, [op.workspace_id],
                    )
                    if dyn and dyn.is_relative_to(storage_base):
                        return FileResponse(
                            path=str(dyn),
                            filename=filename or dyn.name,
                            media_type=get_content_type_for_file(str(dyn)),
                            background=BackgroundTask(shutil.rmtree, str(converted_tmp), ignore_errors=True) if converted_tmp else None,
                        )
                mgr = get_workspace_storage_manager()
                temp_root = mgr.temp_root.resolve()
                temp_dir = Path(getattr(op, "temp_dir", None) or (temp_root / job_id)).resolve()
                if temp_dir == temp_root or not temp_dir.is_relative_to(temp_root):
                    raise HTTPException(status_code=404, detail="Operation temporary files not found")
                if temp_dir.is_dir():
                    artifact_ext = (requested_artifact_format or "").strip().lower()
                    if artifact_ext:
                        artifact_ext = artifact_ext if artifact_ext.startswith(".") else f".{artifact_ext}"
                        candidates = sorted(temp_dir.glob(f"*{artifact_ext}"), key=lambda p: p.name)
                    else:
                        candidates = sorted(
                            [p for p in temp_dir.iterdir() if p.is_file() and not p.is_symlink() and p.suffix.lower() in {".glb", ".obj", ".gltf", ".fbx", ".stl", ".ply", ".usdz", ".npz"}],
                            key=lambda p: p.name,
                        )
                    for cand in candidates:
                        if cand.is_file() and not cand.is_symlink():
                            return FileResponse(
                                path=str(cand),
                                filename=filename or cand.name,
                                media_type=get_content_type_for_file(str(cand)),
                            )
            # Direct fallback: generated mesh is saved at <workspace_id>/mesh/
            # by the scheduler. asset_root/output_mesh_path may not be in Redis when
            # job_id is actually a workspace_id (frontend passes workspace_id as job_id).
            if ws:
                mgr = get_workspace_storage_manager()
                artifact_ext = (requested_artifact_format or "glb").strip().lower()
                artifact_ext = artifact_ext if artifact_ext.startswith(".") else f".{artifact_ext}"
                dyn, converted_tmp = await asyncio.to_thread(
                    mgr.find_or_convert_artifact,
                    ws.workspace_id, "generate", artifact_ext, [ws.workspace_id],
                )
                if dyn and dyn.is_relative_to(storage_base):
                    return FileResponse(
                        path=str(dyn),
                        filename=filename or dyn.name,
                        media_type=get_content_type_for_file(str(dyn)),
                        background=BackgroundTask(shutil.rmtree, str(converted_tmp), ignore_errors=True) if converted_tmp else None,
                    )
            raise HTTPException(status_code=404, detail="Job not found")

        if job_status.get("status") != "completed":
            raise HTTPException(
                status_code=400,
                detail=f"Job is not completed yet. Current status: {job_status.get('status')}",
            )

        result = job_status.get("result", {})
        if not result:
            raise HTTPException(
                status_code=404, detail="No result available for this job"
            )

        # Canonical postprocessed artifacts are resolved from the job workspace.
        # Client input is a whitelist key, never a filesystem path.
        output_path = None
        output_tmp_dir = None
        canonical_format = requested_artifact_format
        asset_root = result.get("asset_root")
        asset_name = result.get("asset_name")

        models_root = get_storage_base_dir().resolve()
        asset_root_path = Path(asset_root).resolve() if asset_root else None
        expected_asset_root = _authorized_job_workspace_root(job_id, job_status, result)
        if asset_root_path is not None and asset_root_path != expected_asset_root:
            raise HTTPException(status_code=400, detail="Job artifact belongs to a different workspace")
        asset_root_path = expected_asset_root
        if asset_root_path == models_root or not asset_root_path.is_relative_to(models_root):
            raise HTTPException(status_code=400, detail="Invalid asset workspace")

        if canonical_format in {"fbx", "rigged_fbx"}:
            fbx_candidate = (
                result.get("output_fbx_path")
                or (result.get("rigging", {}).get("fbx_path") if isinstance(result.get("rigging"), dict) else None)
                or (result.get("artifacts", {}).get("rigged_fbx", {}).get("path") if isinstance(result.get("artifacts"), dict) else None)
                or (result.get("artifacts", {}).get("fbx", {}).get("path") if isinstance(result.get("artifacts"), dict) else None)
            )
            if not fbx_candidate and asset_root_path:
                job_manifest = asset_root_path / "metadata" / "jobs" / f"{job_id}.json"
                if job_manifest.is_file():
                    try:
                        m_data = json.loads(job_manifest.read_text(encoding="utf-8"))
                        fbx_candidate = (
                            m_data.get("artifacts", {}).get("fbx", {}).get("path")
                            or m_data.get("artifacts", {}).get("rigged_fbx", {}).get("path")
                        )
                        if fbx_candidate and not Path(fbx_candidate).is_absolute():
                            fbx_candidate = str(asset_root_path / fbx_candidate)
                    except (OSError, json.JSONDecodeError):
                        pass
                if not fbx_candidate and (asset_root_path / "rigging").is_dir():
                    pre_exported = list((asset_root_path / "rigging").glob("*.fbx"))
                    if pre_exported:
                        fbx_candidate = str(pre_exported[0])

            if not fbx_candidate:
                preview_path = result.get("output_mesh_path")
                if preview_path and Path(preview_path).suffix.lower() == ".fbx":
                    fbx_candidate = preview_path

            if not fbx_candidate:
                raise HTTPException(
                    status_code=422,
                    detail="FBX export requires rigging (SkinTokens) or a pre-exported FBX; this asset has no FBX artifact. Use GLB/OBJ, or rig this model first.",
                )
            resolved_fbx = Path(fbx_candidate).resolve()
            if resolved_fbx.suffix.lower() != ".fbx" or not resolved_fbx.is_file():
                raise HTTPException(status_code=422, detail="The job has no native FBX artifact.")
            try:
                resolved_fbx.relative_to(models_root)
                if asset_root_path:
                    resolved_fbx.relative_to(asset_root_path)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid rigged FBX artifact path")
            output_path = resolved_fbx

        elif canonical_format == "rigged":
            rigged_candidate = (
                (result.get("artifacts", {}).get("rigged", {}).get("path") if isinstance(result.get("artifacts"), dict) else None)
                or (result.get("rigging", {}).get("artifact_path") if isinstance(result.get("rigging"), dict) else None)
                or result.get("output_mesh_path")
            )
            if not rigged_candidate and asset_root_path:
                job_manifest = asset_root_path / "metadata" / "jobs" / f"{job_id}.json"
                if job_manifest.is_file():
                    try:
                        m_data = json.loads(job_manifest.read_text(encoding="utf-8"))
                        rigged_candidate = m_data.get("artifacts", {}).get("rigged", {}).get("path")
                        if rigged_candidate and not Path(rigged_candidate).is_absolute():
                            rigged_candidate = str(asset_root_path / rigged_candidate)
                    except (OSError, json.JSONDecodeError):
                        pass
                if not rigged_candidate:
                    try:
                        mgr = get_workspace_storage_manager()
                        rigged_candidate = str(
                            mgr.find_artifact_in_workspace(
                                job_id, "rigging", ".glb", stems=[job_id]
                            )
                        )
                    except Exception as artifact_error:
                        logger.debug("Rigging artifact fallback lookup failed: %s", artifact_error, exc_info=True)
                    if not rigged_candidate:
                        rig_dir = asset_root_path / "rigging"
                        if rig_dir.is_dir():
                            matches = sorted(
                                p for p in rig_dir.rglob("*")
                                if p.is_file() and not p.is_symlink()
                                and p.suffix.lower() in {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz"}
                            )
                            if matches:
                                rigged_candidate = str(matches[0])
            if not rigged_candidate:
                raise HTTPException(status_code=404, detail="Rigged model artifact not found")
            resolved_rigged = Path(rigged_candidate).resolve()
            if resolved_rigged.suffix.lower() != ".glb" or not resolved_rigged.is_file():
                raise HTTPException(status_code=404, detail="Rigged model artifact not found")
            try:
                resolved_rigged.relative_to(models_root)
                if asset_root_path:
                    resolved_rigged.relative_to(asset_root_path)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid rigged artifact path")
            output_path = resolved_rigged

        elif canonical_format == "master":
            master_candidate = (
                (result.get("artifacts", {}).get("master", {}).get("path") if isinstance(result.get("artifacts"), dict) else None)
                or result.get("source_model_path")
            )
            if not master_candidate and asset_root_path:
                job_manifest = asset_root_path / "metadata" / "jobs" / f"{job_id}.json"
                if job_manifest.is_file():
                    try:
                        m_data = json.loads(job_manifest.read_text(encoding="utf-8"))
                        master_rel = m_data.get("mesh_path") or m_data.get("master_path")
                        if master_rel:
                            master_candidate = str(asset_root_path / master_rel)
                    except (OSError, json.JSONDecodeError):
                        pass
                if not master_candidate:
                    try:
                        mgr = get_workspace_storage_manager()
                        found_master = mgr.find_artifact_in_workspace(
                            job_id, "generate", ".glb", stems=[job_id]
                        )
                        if found_master:
                            master_candidate = str(found_master)
                    except Exception as artifact_error:
                        logger.debug("Master mesh artifact fallback lookup failed: %s", artifact_error, exc_info=True)
                    if not master_candidate:
                        if (asset_root_path / "mesh").is_dir():
                            matches = list((asset_root_path / "mesh").glob("*.glb"))
                            if matches:
                                master_candidate = str(matches[0])
            if not master_candidate:
                raise HTTPException(status_code=404, detail="Master source artifact not found")
            resolved_master = Path(master_candidate).resolve()
            if not resolved_master.is_file():
                raise HTTPException(status_code=404, detail="Master source artifact not found")
            try:
                resolved_master.relative_to(models_root)
                if asset_root_path:
                    resolved_master.relative_to(asset_root_path)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid master artifact path")
            output_path = resolved_master

        elif canonical_format == "derived":
            derived_candidate = (
                (result.get("artifacts", {}).get("derived", {}).get("path") if isinstance(result.get("artifacts"), dict) else None)
            )
            if not derived_candidate and asset_root_path:
                job_manifest = asset_root_path / "metadata" / "jobs" / f"{job_id}.json"
                if job_manifest.is_file():
                    try:
                        m_data = json.loads(job_manifest.read_text(encoding="utf-8"))
                        derived_rel = m_data.get("artifacts", {}).get("derived", {}).get("path")
                        if derived_rel:
                            derived_candidate = str(asset_root_path / derived_rel)
                    except (OSError, json.JSONDecodeError):
                        pass
            if not derived_candidate:
                raise HTTPException(status_code=404, detail="Derived artifact not found")
            resolved_derived = Path(derived_candidate).resolve()
            if not resolved_derived.is_file():
                raise HTTPException(status_code=404, detail="Derived artifact not found")
            try:
                resolved_derived.relative_to(models_root)
                if asset_root_path:
                    resolved_derived.relative_to(asset_root_path)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid derived artifact path")
            output_path = resolved_derived

        elif asset_root_path:
            feature_name = job_status.get("feature")
            is_tool_job = (
                feature_name in {"auto_rig", "uv_unwrapping", "mesh_retopology", "mesh_segmentation"}
                or (isinstance(result.get("artifacts"), dict) and "rigged" in result["artifacts"])
            )
            if not is_tool_job and canonical_format in {"glb", "gltf", "obj", "stl", "ply", "quad_obj"}:
                target_ext = "obj" if canonical_format == "quad_obj" else canonical_format
                # First preference for generation jobs: versioned workspace output
                # (e.g. <workspace_id>.glb, <workspace_id>_v002.glb). No hardcoded
                # "mesh.glb" filename.
                mgr = get_workspace_storage_manager()
                ws_id = (
                    result.get("workspace_id")
                    or (isinstance(job_status, dict) and job_status.get("workspace_id"))
                    or ""
                )
                if ws_id:
                    try:
                        candidate, output_tmp_dir = await asyncio.to_thread(
                            mgr.find_or_convert_artifact,
                            ws_id, "generate", target_ext, [ws_id],
                        )
                    except Exception:
                        candidate, output_tmp_dir = None, None
                else:
                    candidate = None
                if candidate:
                    output_path = candidate
                if output_path is None and (
                    not ws_id
                    or (asset_root_path is not None and asset_root_path.parent == models_root / "meshes")
                ):
                    # Legacy results carry absolute paths, not a versioned workspace mesh.
                    for cand in (
                        result.get("output_mesh_path"),
                        result.get("mesh_path"),
                        first_result_path(result),
                    ):
                        if cand:
                            p = Path(cand).resolve()
                            if p.is_file() and p.suffix.lower() == f".{target_ext}":
                                output_path = p
                                break
            elif canonical_format in {"glb", "gltf", "obj", "stl", "ply", "quad_obj"}:
                target_ext = "obj" if canonical_format == "quad_obj" else canonical_format
                candidates = [
                    result.get("output_mesh_path"),
                    result.get("mesh_path"),
                    (result.get("artifacts", {}).get("rigged", {}).get("path") if isinstance(result.get("artifacts"), dict) else None),
                    (result.get("artifacts", {}).get("derived", {}).get("path") if isinstance(result.get("artifacts"), dict) else None),
                    first_result_path(result),
                ]
                for cand in candidates:
                    if cand:
                        p = Path(cand).resolve()
                        if p.is_file() and p.suffix.lower() == f".{target_ext}":
                            output_path = p
                            break
                if output_path is None and (
                    not ws_id
                    or (asset_root_path is not None and asset_root_path.parent == models_root / "meshes")
                ):
                    # Legacy results carry absolute paths, not a versioned workspace mesh.
                    for cand in (
                        result.get("output_mesh_path"),
                        result.get("mesh_path"),
                        first_result_path(result),
                    ):
                        if cand:
                            p = Path(cand).resolve()
                            if p.is_file() and p.suffix.lower() == f".{target_ext}":
                                output_path = p
                                break
                if output_path is None and canonical_format == "glb":
                    fallback = first_result_path(result)
                    if fallback and Path(fallback).is_file():
                        output_path = Path(fallback).resolve()
            elif canonical_format in {"npz", "json", "bvh", "motion"}:
                motion_candidate = (
                    result.get("output_motion_path")
                    or result.get("output_path")
                    or first_result_path(result)
                )
                if motion_candidate:
                    p = Path(motion_candidate).resolve()
                    if p.is_file() and (canonical_format == "motion" or p.suffix.lower() == f".{canonical_format}"):
                        output_path = p
            elif canonical_format == "textured":
                # Prefer the durable textured path recorded by the scheduler in the
                # job result (no hardcoded filename). Fall back to scanning the
                # texture directory for any exported mesh.
                textured_from_result = result.get("textured_mesh_path")
                if textured_from_result:
                    p = Path(textured_from_result).resolve()
                    if p.is_file() and p.is_relative_to(asset_root_path):
                        output_path = p
                if output_path is None:
                    texture_dir = asset_root_path / "texture"
                    if texture_dir.is_dir():
                        matches = [
                            p for p in sorted(texture_dir.iterdir())
                            if p.is_file() and not p.is_symlink()
                        ]
                        if matches:
                            output_path = matches[0]
            elif canonical_format == "thumbnail":
                output_path = asset_root_path / "previews" / "thumbnail.png"
            elif canonical_format == "qa_report":
                output_path = asset_root_path / "metadata" / "quality_report.json"
            elif canonical_format == "job_json":
                output_path = asset_root_path / "metadata" / "job.json"
            elif canonical_format == "asset_json":
                output_path = asset_root_path / "metadata" / "asset.json"
            elif canonical_format == "physics_json":
                output_path = asset_root_path / "metadata" / "physics.json"
            elif canonical_format.startswith("texture_"):
                texture_name = canonical_format.removeprefix("texture_")
                if texture_name not in {"base_color", "normal", "ao", "roughness", "metallic", "orm"}:
                    raise HTTPException(status_code=400, detail="Unsupported texture artifact")
                output_path = asset_root_path / "texture" / f"{texture_name}.png"
            elif canonical_format == "zip":
                parts_archive_candidate = result.get("parts_archive_path")
                if parts_archive_candidate:
                    archive_path = Path(parts_archive_candidate).resolve()
                    try:
                        archive_path.relative_to(models_root)
                        if asset_root_path:
                            archive_path.relative_to(asset_root_path)
                    except ValueError:
                        raise HTTPException(status_code=400, detail="Invalid segmentation parts archive path")
                    if not archive_path.is_file():
                        raise HTTPException(status_code=404, detail="Saved segmentation parts archive not found")
                    output_path = archive_path
                else:
                    if job_status.get("feature") in {"mesh_segmentation", "segmentation"}:
                        raise HTTPException(status_code=404, detail="Individual segmentation parts were not saved for this operation")
                    temp_dir = Path(tempfile.mkdtemp(prefix=f"formash3d-{job_id}-"))
                    archive_path = temp_dir / f"{asset_root_path.name}.zip"
                    try:
                        with zipfile.ZipFile(
                            archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6
                        ) as archive:
                            for file_path in sorted(asset_root_path.rglob("*")):
                                if file_path.is_file():
                                    archive.write(file_path, file_path.relative_to(asset_root_path.parent))
                        return FileResponse(
                            path=str(archive_path),
                            filename=archive_path.name,
                            media_type="application/zip",
                            background=BackgroundTask(shutil.rmtree, str(temp_dir), ignore_errors=True),
                            headers={"X-Job-ID": job_id, "Cache-Control": "no-store"},
                        )
                    except Exception:
                        shutil.rmtree(temp_dir, ignore_errors=True)
                        raise
            else:
                raise HTTPException(status_code=400, detail=f"Unsupported artifact format: {canonical_format}")
        else:
            output_path = first_result_path(result)
            if not output_path:
                # Robust fallback: build path from workspace_id when result lacks
                # asset_root/output_mesh_path (e.g. older job records or raw-mesh
                # jobs where result fields were not persisted). Mesh is saved at
                # <workspace_id>/mesh/mesh.glb by the scheduler.
                workspace_id = (
                    result.get("workspace_id")
                    or (isinstance(job_status, dict) and job_status.get("workspace_id"))
                )
                if not workspace_id and isinstance(job_status, dict):
                    inputs = job_status.get("inputs") or {}
                    workspace_id = inputs.get("workspace_id")
                if workspace_id:
                    fmt = (requested_artifact_format or "glb").lower().lstrip(".")
                    try:
                        mgr = get_workspace_storage_manager()
                        fallback, fallback_tmp = await asyncio.to_thread(
                            mgr.find_or_convert_artifact,
                            workspace_id, "generate", fmt, [workspace_id],
                        )
                        if fallback:
                            output_path = fallback
                            output_tmp_dir = fallback_tmp
                    except Exception as artifact_error:
                        logger.debug("Fallback output artifact lookup failed: %s", artifact_error, exc_info=True)
        if not output_path:
            raise HTTPException(status_code=404, detail="No output file path found in job result")

        storage_root = get_storage_base_dir().resolve()
        resolved_output_path = Path(output_path).resolve()
        try:
            resolved_output_path.relative_to(storage_root)
            # A converted artifact lives in the shared temp dir, which is inside
            # storage_root but not inside the workspace; it is ours, not client input.
            if asset_root_path and output_tmp_dir is None:
                resolved_output_path.relative_to(asset_root_path)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid artifact path")
        output_path = str(resolved_output_path)
        if not os.path.exists(output_path):
            raise HTTPException(status_code=404, detail=f"Output file not found: {output_path}")

        # Determine the response format
        response_format = format.strip().lower() if isinstance(format, str) else "file"

        if response_format == "base64":
            # Return base64 encoded data
            try:
                # Note: encode_file_to_base64 may have type issues, but implementation works
                base64_data = encode_file_to_base64(output_path)  # type: ignore
                file_size_mb = get_file_size_mb(output_path)

                return JSONResponse(
                    {
                        "job_id": job_id,
                        "filename": filename if isinstance(filename, str) and filename.strip() else os.path.basename(output_path),
                        "content_type": get_content_type_for_file(output_path),
                        "file_size_mb": file_size_mb,
                        "base64_data": base64_data,
                        "generation_info": result.get("generation_info", {}),
                        "download_time": datetime.now(timezone.utc).isoformat(),
                    }
                )
            except Exception as e:
                raise HTTPException(
                    status_code=500, detail=f"Failed to encode file as base64: {str(e)}"
                )
            finally:
                if output_tmp_dir is not None:
                    shutil.rmtree(output_tmp_dir, ignore_errors=True)

        else:
            # Return file download
            download_filename = (
                filename
                if isinstance(filename, str) and filename.strip()
                else f"result_{job_id}_{os.path.basename(output_path)}"
            )
            content_type = get_content_type_for_file(output_path)
            logger.info(
                "Export served: job_id=%s file=%s bytes=%d converted=%s",
                job_id, os.path.basename(output_path), os.path.getsize(output_path),
                "yes" if output_tmp_dir else "no",
            )

            return FileResponse(
                path=output_path,
                filename=download_filename,
                media_type=content_type,
                headers={
                    "X-Job-ID": job_id,
                    "X-Generation-Time": result.get("generation_info", {}).get(
                        "generation_time", "unknown"
                    ),
                    "X-File-Size": str(os.path.getsize(output_path)),
                    "X-Converted": "1" if output_tmp_dir else "0",
                    "Cache-Control": "public, max-age=86400, immutable",
                },
                background=BackgroundTask(shutil.rmtree, str(output_tmp_dir), ignore_errors=True) if output_tmp_dir else None,
            )

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error downloading file: {str(e)}")


@router.get("/workspaces/{workspace_id}/archive", summary="Download workspace archive as tar.gz")
def download_workspace_archive(
    workspace_id: str,
    include: Optional[str] = Query(
        None,
        description="Comma-separated list of what to include: mesh, texture, segmentation, retopology, refine, uv, rigging, animation, thumbnails, metadata",
    ),
    filename: Optional[str] = Query(None, description="Custom archive filename"),
    _: bool = Depends(verify_api_key),
):
    """Build a bounded archive from regular, non-linked files in a registered workspace."""
    if not workspace_id or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=400, detail="Invalid workspace ID")

    from core.scheduler.database_manager import DatabaseManager

    db = DatabaseManager()
    try:
        workspace_record = db.get_workspace(workspace_id)
    finally:
        db.close()
    if not workspace_record:
        raise HTTPException(status_code=404, detail="Workspace not found")

    try:
        workspace_dir = get_workspace_storage_manager().get_workspace_dir(workspace_id)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Workspace not found") from exc
    if not workspace_dir.is_dir():
        raise HTTPException(status_code=404, detail="Workspace not found")

    include_set = (
        {item.strip().lower() for item in include.split(",") if item.strip()}
        if include
        else {"mesh", "texture"}
    )
    started_at = time.time()
    logger.info(
        "Workspace archive request: workspace=%s include=%s",
        workspace_id, ",".join(sorted(include_set)),
    )
    category_dirs = {
        "mesh": "mesh",
        "texture": "texture/pbr",
        "segmentation": "segmentation",
        "retopology": "retopology",
        "refine": "refine",
        "uv": "uv",
        "rigging": "rigging",
        "animation": "animation",
        "lod": "lod",
        "collision": "collision",
        "bake": "bake",
    }
    valid_categories = set(category_dirs) | {"thumbnails", "metadata"}
    invalid = include_set - valid_categories
    if invalid:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid include categories: {', '.join(sorted(invalid))}. Valid: {', '.join(sorted(valid_categories))}",
        )

    files_to_archive: list[str] = []
    seen_paths: set[str] = set()
    total_bytes = 0

    def _add_file(abs_path: Path) -> None:
        nonlocal total_bytes
        if abs_path.is_symlink():
            return
        try:
            resolved = abs_path.resolve(strict=True)
            relative = resolved.relative_to(workspace_dir)
            relative_name = relative.as_posix()
            posix_name = PurePosixPath(relative_name)
            if posix_name.is_absolute() or not posix_name.parts or any(
                part in {"", ".", ".."} or part.startswith(".") for part in posix_name.parts
            ):
                return
            file_stat = resolved.stat()
        except (OSError, RuntimeError, ValueError):
            return
        if not stat.S_ISREG(file_stat.st_mode):
            return
        if file_stat.st_nlink > 1:
            raise HTTPException(
                status_code=400,
                detail="Workspace archive cannot include hard-linked files",
            )
        if relative_name in seen_paths:
            return
        if len(files_to_archive) >= MAX_WORKSPACE_ARCHIVE_FILES:
            raise HTTPException(
                status_code=413,
                detail=f"Workspace archive exceeds the {MAX_WORKSPACE_ARCHIVE_FILES}-file limit",
            )
        if total_bytes + file_stat.st_size > MAX_WORKSPACE_ARCHIVE_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Workspace archive exceeds the 10 GiB uncompressed-size limit",
            )
        seen_paths.add(relative_name)
        files_to_archive.append(relative_name)
        total_bytes += file_stat.st_size
        logger.debug("Archive include: %s (%d bytes)", relative_name, file_stat.st_size)

    def _iter_files(abs_dir: Path) -> list[Path]:
        if abs_dir.is_symlink():
            return []
        try:
            resolved_dir = abs_dir.resolve(strict=True)
            resolved_dir.relative_to(workspace_dir)
        except (OSError, RuntimeError, ValueError):
            return []
        if not resolved_dir.is_dir():
            return []
        return sorted(resolved_dir.rglob("*"))

    for category, subdir in category_dirs.items():
        if category in include_set:
            for file_path in _iter_files(workspace_dir / subdir):
                if not file_path.stem.endswith("_thumbnail"):
                    _add_file(file_path)

    if "thumbnails" in include_set:
        for subdir in category_dirs.values():
            for file_path in _iter_files(workspace_dir / subdir):
                if file_path.stem.endswith("_thumbnail"):
                    _add_file(file_path)

    if "metadata" in include_set:
        _add_file(workspace_dir / "metadata.json")

    if not files_to_archive:
        logger.info(
            "Workspace archive empty: workspace=%s include=%s",
            workspace_id, ",".join(sorted(include_set)),
        )
        raise HTTPException(status_code=404, detail="No files found to archive for the selected categories")
    logger.info(
        "Workspace archive scan: workspace=%s files=%d bytes=%d categories=%s",
        workspace_id, len(files_to_archive), total_bytes, ",".join(sorted(include_set)),
    )

    tmp_dir = tempfile.mkdtemp(prefix="formesh3d_archive_")
    archive_path = Path(tmp_dir) / f"{workspace_id}_archive.tar.gz"

    def _add_open_file(tar: tarfile.TarFile, relative_name: str) -> int:
        parts = PurePosixPath(relative_name).parts
        if not parts or PurePosixPath(relative_name).is_absolute() or any(
            part in {"", ".", ".."} for part in parts
        ):
            raise HTTPException(status_code=400, detail="Invalid archive member path")

        directory_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
        file_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        root_fd = os.open(workspace_dir, directory_flags)
        opened_dirs = []
        file_fd = None
        try:
            current_fd = root_fd
            for part in parts[:-1]:
                next_fd = os.open(part, directory_flags, dir_fd=current_fd)
                opened_dirs.append(next_fd)
                current_fd = next_fd
            file_fd = os.open(parts[-1], file_flags, dir_fd=current_fd)
            file_stat = os.fstat(file_fd)
            if not stat.S_ISREG(file_stat.st_mode) or file_stat.st_nlink > 1:
                raise HTTPException(
                    status_code=400,
                    detail="Workspace archive accepts only regular, non-hard-linked files",
                )
            if file_stat.st_size > MAX_WORKSPACE_ARCHIVE_BYTES:
                raise HTTPException(status_code=413, detail="Workspace archive exceeds the 10 GiB uncompressed-size limit")

            info = tarfile.TarInfo(relative_name)
            info.size = file_stat.st_size
            info.mode = stat.S_IMODE(file_stat.st_mode) & 0o777
            info.mtime = file_stat.st_mtime
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            with os.fdopen(file_fd, "rb") as handle:
                file_fd = None
                tar.addfile(info, handle)
            return file_stat.st_size
        except OSError as exc:
            raise HTTPException(
                status_code=400,
                detail="Workspace changed or contains a linked path during archive creation",
            ) from exc
        finally:
            if file_fd is not None:
                os.close(file_fd)
            for directory_fd in reversed(opened_dirs):
                os.close(directory_fd)
            os.close(root_fd)

    try:
        with tarfile.open(archive_path, "w:gz", compresslevel=1) as tar:
            written_bytes = 0
            for index, relative_name in enumerate(files_to_archive, start=1):
                written_bytes += _add_open_file(tar, relative_name)
                if index % 50 == 0:
                    logger.info(
                        "Workspace archive progress: workspace=%s %d/%d files, %d bytes",
                        workspace_id, index, len(files_to_archive), written_bytes,
                    )
                if written_bytes > MAX_WORKSPACE_ARCHIVE_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="Workspace archive exceeds the 10 GiB uncompressed-size limit",
                    )

        filename_value = filename if isinstance(filename, str) else None
        safe_name = re.sub(
            r"[^A-Za-z0-9._-]+", "_",
            (filename_value or "").strip() or f"{workspace_id}_archive.tar.gz",
        ).strip("._") or f"{workspace_id}_archive"
        if not safe_name.endswith(".tar.gz"):
            safe_name += ".tar.gz"
        logger.info(
            "Workspace archive ready: workspace=%s files=%d bytes=%d archive=%s in %.2fs",
            workspace_id, len(files_to_archive), archive_path.stat().st_size,
            safe_name, time.time() - started_at,
        )
        return FileResponse(
            path=str(archive_path),
            filename=safe_name,
            media_type="application/gzip",
            headers={
                "X-Archive-Type": "tar.gz",
                "X-File-Count": str(len(files_to_archive)),
                "Cache-Control": "no-store",
            },
            background=BackgroundTask(shutil.rmtree, tmp_dir, ignore_errors=True),
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Error creating archive: {exc}") from exc


class EngineExportPackageRequest(BaseModel):
    source_asset_id: str = Field(..., min_length=1, max_length=128)
    engine_profile: str = Field("unreal_5")
    container_format: str = Field("auto")
    include_lods: bool = Field(True)
    include_collision: bool = Field(True)
    include_baked_maps: bool = Field(True)
    pivot_mode: str = Field("keep")
    target_height_m: Optional[float] = Field(None)
    texture_resolution: str = Field("original")
    pack_orm: bool = Field(True)
    normal_convention: str = Field("auto")
    asset_name: Optional[str] = Field(None, max_length=64)

    @field_validator("source_asset_id")
    @classmethod
    def _validate_src_id(cls, value: str) -> str:
        clean = str(value or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", clean):
            raise ValueError("Invalid source_asset_id")
        return clean


@router.get("/export/profiles", summary="Get supported game engine export profiles and conventions")
async def get_engine_export_profiles(_: bool = Depends(verify_api_key)):
    from services.engine_export_service import get_export_profiles_metadata

    return get_export_profiles_metadata()


@router.get(
    "/workspaces/{workspace_id}/export-inventory",
    summary="Inspect persisted visual, baked, LOD, and collision availability for a workspace asset",
)
async def get_workspace_export_inventory(
    workspace_id: str,
    source_asset_id: str = Query(..., min_length=1, max_length=128),
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", workspace_id) or not re.fullmatch(
        r"[a-zA-Z0-9_-]{1,128}", source_asset_id
    ):
        raise HTTPException(status_code=422, detail="Invalid identifier")

    from core.scheduler.database_manager import DatabaseManager
    from services.engine_export_service import EngineExportError, discover_workspace_export_inventory

    with closing(DatabaseManager()) as db:
        try:
            inv = discover_workspace_export_inventory(db, workspace_id, source_asset_id)
        except EngineExportError as exc:
            status = 404 if "NOT_FOUND" in exc.error_code or "MISSING" in exc.error_code else 422
            raise HTTPException(status_code=status, detail=str(exc))

    has_baked = bool(inv["baked_glb"])
    return {
        "workspace_id": workspace_id,
        "source_asset_id": source_asset_id,
        "source_filename": inv["source_asset"].original_filename or inv["source_path"].name,
        "has_baked": has_baked,
        "baked_filename": inv["baked_glb"].name if has_baked else None,
        "baked_maps": sorted(inv["baked_maps"].keys()),
        "lod_count": len(inv["lods"]),
        "lod_labels": [l["label"] for l in inv["lods"]],
        "has_collision": bool(inv["collision_glb"]),
        "collision_part_count": len(inv["collision_parts"]),
    }


@router.post(
    "/workspaces/{workspace_id}/export-package",
    summary="Build and stream an engine-ready .zip package (UE5, Unity, Godot 4, Generic glTF)",
)
def export_workspace_engine_package(
    workspace_id: str,
    request: EngineExportPackageRequest,
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=422, detail="Invalid workspace_id")

    from core.scheduler.database_manager import DatabaseManager
    from services.engine_export_service import EngineExportError, build_engine_export_package

    with closing(DatabaseManager()) as db:
        try:
            zip_path, cleanup_dir, zip_filename = build_engine_export_package(
                db,
                workspace_id=workspace_id,
                source_asset_id=request.source_asset_id,
                engine_profile=request.engine_profile,
                container_format=request.container_format,
                include_lods=request.include_lods,
                include_collision=request.include_collision,
                include_baked_maps=request.include_baked_maps,
                pivot_mode=request.pivot_mode,
                target_height_m=request.target_height_m,
                texture_resolution=request.texture_resolution,
                pack_orm=request.pack_orm,
                normal_convention=request.normal_convention,
                asset_name=request.asset_name,
            )
        except EngineExportError as exc:
            status = 404 if "NOT_FOUND" in exc.error_code or "MISSING" in exc.error_code else 422
            raise HTTPException(status_code=status, detail=str(exc))

    return FileResponse(
        path=str(zip_path),
        filename=zip_filename,
        media_type="application/zip",
        headers={"Cache-Control": "no-store"},
        background=BackgroundTask(shutil.rmtree, str(cleanup_dir), ignore_errors=True),
    )


@router.get("/jobs/{job_id}/thumbnail", summary="Download job thumbnail")
async def download_job_thumbnail(
    job_id: str,
    format: Optional[str] = Query(
        None, description="Response format: 'file' (default) or 'base64'"
    ),
    filename: Optional[str] = Query(None, description="Custom filename for download"),
    scheduler=Depends(get_scheduler),
    _: bool = Depends(verify_api_key),
):
    """
    Download the thumbnail image of a completed job.

    Args:
        job_id: The job ID to download thumbnail for
        format: Response format ('file' for direct download, 'base64' for JSON response)
        filename: Optional custom filename for the download

    Returns:
        FileResponse for direct download or JSON with base64 data
    """
    try:
        if job_id.startswith("preview_"):
            job_id = job_id[len("preview_"):]
        raw_status = scheduler.get_job_status(job_id)
        if asyncio.iscoroutine(raw_status):
            job_status = await raw_status
        else:
            job_status = raw_status

        if job_status is None:
            from core.scheduler.database_manager import DatabaseManager
            with closing(DatabaseManager()) as db:
                storage_base = get_storage_base_dir().resolve()
                asset = None
                ws = db.get_workspace(job_id)
                if not ws:
                    op = db.get_operation(job_id)
                    if op and op.workspace_id:
                        ws = db.get_workspace(op.workspace_id)
                if not asset and ws:
                    if ws.active_mesh_asset_id:
                        asset = db.get_asset(ws.active_mesh_asset_id)
                    elif ws.source_asset_id:
                        asset = db.get_asset(ws.source_asset_id)
                if not asset:
                    asset = db.get_asset(job_id)
                if asset:
                    asset_workspace = db.get_workspace(asset.workspace_id)
                    try:
                        workspace_root = get_workspace_storage_manager().get_workspace_dir(
                            asset.workspace_id
                        )
                        asset_path = resolve_workspace_asset_path(
                            asset.workspace_id, asset.relative_path,
                            asset_id=asset.asset_id, file_type=asset.file_type,
                        )
                    except (OSError, RuntimeError, ValueError):
                        raise HTTPException(status_code=404, detail="Asset workspace not found") from None
                    if not asset_workspace:
                        raise HTTPException(status_code=404, detail="Asset workspace not found")
                    candidates = []
                    if asset.thumbnail_path:
                        candidates.append(workspace_root / asset.thumbnail_path)

                    try:
                        if asset_path.is_file():
                            candidates.extend([
                                asset_path.with_name(f"{asset_path.stem}_thumb.png"),
                                asset_path.with_name(f"{asset_path.stem}_preview.png"),
                                asset_path.parent / "previews" / "thumbnail.png",
                                asset_path.parent / "previews" / "preview.png",
                            ])
                    except (OSError, RuntimeError, ValueError):
                        pass

                    # Workspace-level thumbnails describe the primary mesh only.
                    operation_type = str(asset.operation_type or "").lower()
                    is_primary_mesh = (
                        asset.asset_id == asset_workspace.source_asset_id
                        or (
                            asset.asset_id == asset_workspace.active_mesh_asset_id
                            and operation_type in {"", "generate", "image_to_3d"}
                        )
                    )
                    if is_primary_mesh:
                        candidates.extend([
                            workspace_root / "mesh" / "mesh_thumb.png",
                            workspace_root / "mesh" / "thumbnail.png",
                        ])

                    for candidate in candidates:
                        try:
                            thumb_path = Path(candidate).resolve()
                            if thumb_path.is_file() and thumb_path.is_relative_to(workspace_root):
                                return FileResponse(
                                    path=str(thumb_path),
                                    filename=filename or f"{job_id}_thumb.png",
                                    media_type=mimetypes.guess_type(str(thumb_path))[0] or "image/png",
                                )
                        except (OSError, RuntimeError, ValueError):
                            continue
                    # Never reuse the primary mesh thumbnail for a derived operation output.
                    svg_bytes = DEFAULT_MESH_THUMBNAIL_SVG.encode("utf-8")
                    return Response(
                        content=svg_bytes,
                        media_type="image/svg+xml",
                        headers={
                            "X-Job-ID": job_id,
                            "X-Thumbnail-Generated": "placeholder",
                            "Cache-Control": "public, max-age=3600",
                        },
                    )
                raise HTTPException(status_code=404, detail="Job not found")

        if job_status.get("status") != "completed":
            raise HTTPException(
                status_code=400,
                detail=f"Job is not completed yet. Current status: {job_status.get('status')}",
            )

        result = job_status.get("result", {})
        if not result:
            raise HTTPException(
                status_code=404, detail="No result available for this job"
            )

        workspace_root = _authorized_job_workspace_root(job_id, job_status, result)

        def resolve_candidate(raw: str | Path) -> Path:
            """Resolve inside the authorized job root (canonical or legacy) or raise ValueError."""
            try:
                resolved = _resolve_job_asset_file(job_id, job_status, result, raw)
            except HTTPException as exc:
                raise ValueError(str(exc.detail)) from None
            if not resolved.is_relative_to(workspace_root):
                raise ValueError("Candidate is outside the job workspace")
            return resolved

        reported_asset_root = result.get("asset_root")
        if reported_asset_root:
            raw_asset_root = Path(reported_asset_root)
            if raw_asset_root.is_symlink() or raw_asset_root.resolve() != workspace_root:
                raise HTTPException(status_code=400, detail="Job thumbnail belongs to a different workspace")

        # Resolve every candidate through the workspace boundary before reading it.
        thumbnail_path = None
        raw_thumbnail_path = result.get("thumbnail_path") or result.get("thumbnail")
        if raw_thumbnail_path:
            try:
                thumbnail_path = str(resolve_candidate(raw_thumbnail_path))
            except (OSError, RuntimeError, ValueError):
                thumbnail_path = None

        if not thumbnail_path:
            for relative in [
                "previews/thumbnail.png",
                "previews/preview.jpg",
                "previews/thumbnail.jpg",
                "previews/preview.png",
                "previews/reference.png",
                "reference.png",
                "input.png",
                "input_image.png",
            ]:
                try:
                    candidate = resolve_candidate(relative)
                except (OSError, RuntimeError, ValueError):
                    continue
                if candidate.is_file():
                    thumbnail_path = str(candidate)
                    break

        raw_mesh_path = result.get("mesh_path") or result.get("output_path") or result.get("output_mesh_path")
        if not thumbnail_path and raw_mesh_path:
            try:
                m_path = resolve_candidate(raw_mesh_path)
            except (OSError, RuntimeError, ValueError):
                m_path = None
            if m_path is not None:
                for candidate in [
                    m_path.parent / f"{m_path.stem}_thumb.png",
                    m_path.parent / f"{m_path.stem}_preview.png",
                    m_path.parent / "previews" / "thumbnail.png",
                    m_path.parent / "input.png",
                ]:
                    try:
                        candidate = candidate.resolve(strict=True)
                        candidate.relative_to(workspace_root)
                    except (OSError, RuntimeError, ValueError):
                        continue
                    if candidate.is_file():
                        thumbnail_path = str(candidate)
                        break

        # Prioritize auto-generating 3D thumbnail from the mesh
        if not thumbnail_path or not os.path.exists(thumbnail_path):
            cand_mesh = result.get("mesh_path") or result.get("output_path") or result.get("output_mesh_path")
            if cand_mesh:
                try:
                    from core.utils.thumbnail_utils import generate_mesh_thumbnail
                    m_p = resolve_candidate(cand_mesh)
                    auto_thumb = m_p.parent / f"{m_p.stem}_thumb.png"
                    if auto_thumb.is_symlink():
                        raise ValueError("Thumbnail destination must not be a symlink")
                    resolved_thumb = auto_thumb.resolve(strict=False)
                    resolved_thumb.relative_to(workspace_root)
                    if not resolved_thumb.exists():
                        generate_mesh_thumbnail(str(m_p), str(resolved_thumb))
                    if auto_thumb.exists() and auto_thumb.stat().st_size > 0:
                        thumbnail_path = str(auto_thumb)
                except Exception as auto_err:
                    logger.debug("Failed to auto-render thumbnail: %s", auto_err)

        # Fallback to reference input image only if mesh thumbnail is unavailable
        if not thumbnail_path or not os.path.exists(thumbnail_path):
            inputs_dict = job_status.get("inputs") or {}
            cand_input = inputs_dict.get("image_path") or inputs_dict.get("image") or inputs_dict.get("texture_image_path")
            input_asset_id = (
                inputs_dict.get("image_file_id")
                or inputs_dict.get("input_asset_id")
                or inputs_dict.get("source_asset_id")
                or inputs_dict.get("asset_id")
            )
            input_path = None
            if input_asset_id:
                with closing(DatabaseManager()) as input_db:
                    input_asset = input_db.get_asset(input_asset_id)
                if input_asset:
                    try:
                        input_path = resolve_workspace_asset_path(
                            input_asset.workspace_id, input_asset.relative_path,
                            asset_id=input_asset.asset_id, file_type=input_asset.file_type,
                        )
                    except (OSError, RuntimeError, ValueError):
                        input_path = None
            elif cand_input:
                try:
                    input_path = resolve_candidate(cand_input)
                except (OSError, RuntimeError, ValueError):
                    input_path = None
            if input_path is not None and input_path.is_file():
                thumbnail_path = str(input_path)

        # Determine the response format
        response_format = format or "file"

        if not thumbnail_path or not os.path.exists(thumbnail_path):
            import base64
            svg_bytes = DEFAULT_MESH_THUMBNAIL_SVG.encode("utf-8")
            if response_format == "base64":
                b64_str = base64.b64encode(svg_bytes).decode("utf-8")
                return JSONResponse(
                    {
                        "job_id": job_id,
                        "filename": filename or f"thumbnail_{job_id}.svg",
                        "content_type": "image/svg+xml",
                        "file_size_mb": round(len(svg_bytes) / (1024 * 1024), 4),
                        "base64_data": f"data:image/svg+xml;base64,{b64_str}",
                        "generation_info": result.get("generation_info", {}),
                        "download_time": datetime.now(timezone.utc).isoformat(),
                    }
                )
            return Response(
                content=svg_bytes,
                media_type="image/svg+xml",
                headers={
                    "X-Job-ID": job_id,
                    "X-Thumbnail-Generated": "placeholder",
                    "Cache-Control": "public, max-age=3600",
                },
            )

        if response_format == "base64":
            # Return base64 encoded data
            try:
                base64_data = encode_file_to_base64(thumbnail_path)  # type: ignore
                file_size_mb = get_file_size_mb(thumbnail_path)

                return JSONResponse(
                    {
                        "job_id": job_id,
                        "filename": filename or os.path.basename(thumbnail_path),
                        "content_type": get_content_type_for_file(thumbnail_path),
                        "file_size_mb": file_size_mb,
                        "base64_data": base64_data,
                        "generation_info": result.get("generation_info", {}),
                        "download_time": datetime.now(timezone.utc).isoformat(),
                    }
                )
            except Exception as e:
                raise HTTPException(
                    status_code=500,
                    detail=f"Failed to encode thumbnail as base64: {str(e)}",
                )

        else:
            # Return file download
            download_filename = (
                filename or f"thumbnail_{job_id}_{os.path.basename(thumbnail_path)}"
            )
            content_type = get_content_type_for_file(thumbnail_path)

            return FileResponse(
                path=thumbnail_path,
                filename=download_filename,
                media_type=content_type,
                headers={
                    "X-Job-ID": job_id,
                    "X-Thumbnail-Generated": str(
                        result.get("generation_info", {}).get(
                            "thumbnail_generated", "unknown"
                        )
                    ),
                    "X-File-Size": str(os.path.getsize(thumbnail_path)),
                    "Cache-Control": "public, max-age=604800, immutable",
                },
            )

    except HTTPException:
        raise
    except Exception as e:
        import traceback

        traceback.print_exc()
        raise HTTPException(
            status_code=500, detail=f"Error downloading thumbnail: {str(e)}"
        )


@router.get("/jobs/{job_id}/input", summary="Download job input image")
async def download_job_input(
    job_id: str,
    request: Request,
    format: Optional[str] = Query(
        None, description="Response format: 'file' (default) or 'base64'"
    ),
    filename: Optional[str] = Query(None, description="Custom filename for download"),
    _: bool = Depends(verify_api_key),
):
    """
    Download the input image of a job.

    Args:
        job_id: The job ID to download input image for
        format: Response format ('file' for direct download, 'base64' for JSON response)
        filename: Optional custom filename for the download

    Returns:
        FileResponse for direct download or JSON with base64 data
    """
    try:
        scheduler = await get_scheduler(request)
        job_status = await scheduler.get_job_status(job_id)

        if job_status is None:
            raise HTTPException(status_code=404, detail="Job not found")

        # Resolve the input only inside the job workspace or its exact registered upload slot.
        inputs = job_status.get("inputs")
        if not isinstance(inputs, dict):
            inputs = {}
        input_image_path = inputs.get("image_path")
        if not input_image_path:
            raise HTTPException(
                status_code=404, detail="No input image available for this job"
            )

        input_asset_id = (
            inputs.get("image_file_id")
            or inputs.get("input_asset_id")
            or inputs.get("source_asset_id")
            or inputs.get("asset_id")
        )
        try:
            safe_input_path = _resolve_job_asset_file(
                job_id,
                job_status,
                job_status.get("result") or {},
                input_image_path,
                asset_id=str(input_asset_id) if input_asset_id else None,
                file_type="image",
            )
        except HTTPException:
            raise HTTPException(status_code=404, detail="Input image not found") from None
        if not safe_input_path.is_file():
            raise HTTPException(status_code=404, detail="Input image not found")
        input_image_path = str(safe_input_path)

        # Determine the response format
        response_format = format or "file"

        if response_format == "base64":
            # Return base64 encoded data
            try:
                base64_data = encode_file_to_base64(input_image_path)  # type: ignore
                file_size_mb = get_file_size_mb(input_image_path)

                return JSONResponse(
                    {
                        "job_id": job_id,
                        "filename": filename or os.path.basename(input_image_path),
                        "content_type": get_content_type_for_file(input_image_path),
                        "file_size_mb": file_size_mb,
                        "base64_data": base64_data,
                        "download_time": datetime.now(timezone.utc).isoformat(),
                    }
                )
            except Exception as e:
                raise HTTPException(
                    status_code=500,
                    detail=f"Failed to encode input image as base64: {str(e)}",
                )

        else:
            # Return file download
            download_filename = (
                filename or f"input_{job_id}_{os.path.basename(input_image_path)}"
            )
            content_type = get_content_type_for_file(input_image_path)

            return FileResponse(
                path=input_image_path,
                filename=download_filename,
                media_type=content_type,
                headers={
                    "X-Job-ID": job_id,
                    "X-File-Size": str(os.path.getsize(input_image_path)),
                    "Cache-Control": "public, max-age=604800, immutable",
                },
            )

    except HTTPException:
        raise
    except Exception as e:
        import traceback

        traceback.print_exc()
        raise HTTPException(
            status_code=500, detail=f"Error downloading input image: {str(e)}"
        )


def _count_glb_triangles(glb_path: str | Path) -> int | None:
    """Count triangles in a GLB file without a mesh library.

    Walks the GLB chunks, parses the JSON chunk, and sums
    ``accessor.count // 3`` over every primitive's indices accessor, falling
    back to ``POSITION`` vertex count / 3 for non-indexed primitives.

    shortcut: assumes all primitives use TRIANGLES mode; upgrade if
    non-triangle primitive modes appear in generated assets.
    """
    try:
        data = Path(glb_path).read_bytes()
    except OSError:
        return None
    if len(data) < 20 or data[:4] != b'glTF':
        return None
    offset = 12
    while offset + 8 <= len(data):
        chunk_len = int.from_bytes(data[offset:offset + 4], 'little')
        chunk_type = data[offset + 4:offset + 8]
        offset += 8
        if offset + chunk_len > len(data):
            return None
        if chunk_type != b'JSON\x00':
            offset += chunk_len
            continue
        try:
            doc = json.loads(data[offset:offset + chunk_len].decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None
        accessors = doc.get('accessors') or []
        total = 0
        for mesh in doc.get('meshes') or []:
            for prim in mesh.get('primitives') or []:
                indices = prim.get('indices')
                if indices is not None:
                    total += int((accessors[indices] or {}).get('count', 0)) // 3
                else:
                    pos_attr = (prim.get('attributes') or {}).get('POSITION')
                    if pos_attr is not None:
                        total += int((accessors[pos_attr] or {}).get('count', 0)) // 3
        return total
    return None


@router.get("/jobs/{job_id}/info", summary="Get job result information")
async def get_job_result_info(
    job_id: str,
    request: Request,
    _: bool = Depends(verify_api_key),
):
    """
    Get detailed information about a job's result without downloading the file.

    Args:
        job_id: The job ID to get information for

    Returns:
        Detailed job result information including file metadata
    """
    try:
        scheduler = await get_scheduler(request)
        job_status = await scheduler.get_job_status(job_id)

        if job_status is None:
            raise HTTPException(status_code=404, detail="Job not found")

        result = job_status.get("result", {})
        if not result:
            return {
                "job_id": job_id,
                "status": job_status.get("status"),
                "has_result": False,
                "message": "No result available",
            }

        # Get file information
        output_path = first_result_path(result)
        file_exists = bool(output_path and os.path.exists(output_path))

        # Requested target (from the job's generation parameters) and raw
        # actual (parsed from the generated GLB on disk) are measured
        # independently; actual is never derived from requested.
        requested_triangles = None
        generation_info = result.get("generation_info")
        if not isinstance(generation_info, dict):
            generation_info = {}
        for source in (result, generation_info, job_status.get("inputs") or {}, job_status.get("parameters") or {}):
            if not isinstance(source, dict):
                continue
            for key in ("target_polycount", "native_target_polycount", "targetPolycount"):
                value = source.get(key)
                if isinstance(value, (int, float)) and value > 0:
                    requested_triangles = int(value)
                    break
            if requested_triangles is not None:
                break

        actual_triangles = _count_glb_triangles(output_path) if file_exists else None

        file_info = {}
        if file_exists:
            file_stats = os.stat(output_path)
            file_info = {
                "filename": os.path.basename(output_path),
                "file_size_bytes": file_stats.st_size,
                "file_size_mb": file_stats.st_size / (1024 * 1024),
                "content_type": get_content_type_for_file(output_path),
                "file_extension": Path(output_path).suffix[1:],
                "created_time": datetime.fromtimestamp(file_stats.st_ctime).isoformat(),
                "modified_time": datetime.fromtimestamp(
                    file_stats.st_mtime
                ).isoformat(),
                "file_exists": True,
            }
        else:
            file_info = {"file_exists": False, "error": "Output file not found"}
        if requested_triangles is not None:
            file_info["requested_triangles"] = requested_triangles
        if actual_triangles is not None:
            file_info["actual_triangles"] = actual_triangles

        return {
            "job_id": job_id,
            "status": job_status.get("status"),
            "has_result": bool(result),
            "created_at": job_status.get("created_at"),
            "completed_at": job_status.get("completed_at"),
            "processing_time": job_status.get("processing_time"),
            "file_info": file_info,
            "generation_info": result.get("generation_info", {}),
            "result_metadata": {
                k: v
                for k, v in result.items()
                if k
                not in ["output_mesh_path", "mesh_path", "output_path", "file_path"]
            },
            "mesh_download_urls": {
                "direct_download": f"/api/v1/system/jobs/{job_id}/download",
                "base64_download": f"/api/v1/system/jobs/{job_id}/download?format=base64",
            },
            "thumbnail_download_urls": {
                "direct_download": f"/api/v1/system/jobs/{job_id}/thumbnail",
                "base64_download": f"/api/v1/system/jobs/{job_id}/thumbnail?format=base64",
            }
            if file_info.get("file_exists")
            else {},
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Error getting job result info: {str(e)}"
        )


@router.get("/jobs/{job_id}/candidates/{candidate_id}/download", summary="Download specific candidate mesh")
async def download_candidate_mesh(
    job_id: str,
    candidate_id: int,
    request: Request,
    _: bool = Depends(verify_api_key),
):
    scheduler = await get_scheduler(request)
    job_status = await scheduler.get_job_status(job_id)
    if not job_status:
        raise HTTPException(status_code=404, detail="Job not found")
    result = job_status.get("result") or {}
    match = next(
        (item for item in result.get("candidates") or [] if item.get("candidate_id") == candidate_id),
        None,
    )
    if not match:
        raise HTTPException(status_code=404, detail=f"Candidate {candidate_id} not found")
    mesh_path = _resolve_job_asset_file(job_id, job_status, result, match.get("mesh_path") or "")
    return FileResponse(
        path=str(mesh_path),
        media_type="model/gltf-binary",
        filename=f"{job_id}_candidate_{candidate_id}.glb",
    )


@router.get("/jobs/{job_id}/candidates/{candidate_id}/thumbnail", summary="Download candidate thumbnail")
async def download_candidate_thumbnail(
    job_id: str,
    candidate_id: int,
    request: Request,
    _: bool = Depends(verify_api_key),
):
    scheduler = await get_scheduler(request)
    job_status = await scheduler.get_job_status(job_id)
    if not job_status:
        raise HTTPException(status_code=404, detail="Job not found")
    result = job_status.get("result") or {}
    match = next(
        (item for item in result.get("candidates") or [] if item.get("candidate_id") == candidate_id),
        None,
    )
    if not match:
        raise HTTPException(status_code=404, detail=f"Candidate {candidate_id} not found")

    inputs = job_status.get("inputs") if isinstance(job_status.get("inputs"), dict) else {}
    input_asset_id = (
        inputs.get("image_file_id")
        or inputs.get("input_asset_id")
        or inputs.get("source_asset_id")
        or inputs.get("asset_id")
    )
    thumbnail_path = match.get("thumbnail_path") or result.get("thumbnail_path")
    resolved = None
    if thumbnail_path:
        try:
            resolved = _resolve_job_asset_file(
                job_id, job_status, result, thumbnail_path,
                asset_id=str(input_asset_id) if input_asset_id else None,
                file_type="image",
            )
        except HTTPException:
            resolved = None

    if resolved is None:
        input_path = inputs.get("image_path")
        if input_path:
            try:
                resolved = _resolve_job_asset_file(
                    job_id,
                    job_status,
                    result,
                    input_path,
                    asset_id=str(input_asset_id) if input_asset_id else None,
                    file_type="image",
                )
            except HTTPException:
                resolved = None

    if resolved is None:
        raise HTTPException(status_code=404, detail="Thumbnail not available")
    return FileResponse(
        path=str(resolved),
        media_type="image/png",
        filename=f"{job_id}_candidate_{candidate_id}_thumb.png",
    )


@router.post("/jobs/{job_id}/candidates/{candidate_id}/select", summary="Promote candidate to master and cleanup unselected")
async def select_candidate_mesh(
    job_id: str,
    candidate_id: int,
    request: Request,
    _: bool = Depends(verify_api_key),
):
    """Promote a contained candidate and remove only contained unselected candidates."""
    scheduler = await get_scheduler(request)
    job_status = await scheduler.get_job_status(job_id)
    if not job_status:
        raise HTTPException(status_code=404, detail="Job not found")
    result = job_status.get("result") or {}
    candidates = result.get("candidates") or []
    chosen = next((item for item in candidates if item.get("candidate_id") == candidate_id), None)
    if not chosen:
        raise HTTPException(status_code=404, detail=f"Candidate {candidate_id} not found")

    chosen_mesh = _resolve_job_asset_file(
        job_id, job_status, result, chosen.get("mesh_path") or ""
    )
    asset_root = _resolve_job_asset_root(job_id, job_status, result)
    master_source_path = None
    master_source = first_result_path(result)
    if master_source:
        try:
            master_source_path = _resolve_job_asset_file(
                job_id, job_status, result, master_source
            )
        except HTTPException:
            pass

    mesh_dst = _versioned_job_mesh_destination(
        asset_root, chosen_mesh.suffix or ".glb"
    )
    mesh_dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(chosen_mesh, mesh_dst)

    cleaned = 0
    for item in candidates:
        if item.get("candidate_id") == candidate_id:
            item["selected"] = True
            continue
        item["selected"] = False
        candidate_path = item.get("mesh_path")
        if not candidate_path:
            continue
        try:
            resolved_candidate = _resolve_job_asset_file(
                job_id, job_status, result, candidate_path
            )
            if resolved_candidate in {chosen_mesh, master_source_path}:
                continue
            # TOCTOU-safe unlink using O_NOFOLLOW (if available)
            try:
                parent_fd = os.open(resolved_candidate.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))
                try:
                    os.unlink(resolved_candidate.name, dir_fd=parent_fd)
                finally:
                    os.close(parent_fd)
            except (OSError, AttributeError):
                # Fallback for platforms without O_NOFOLLOW support
                resolved_candidate.unlink(missing_ok=True)
            cleaned += 1
        except HTTPException:
            logger.warning("Skipping unselected candidate outside workspace for job %s", job_id)

    result["output_mesh_path"] = str(mesh_dst)
    result["selected_candidate_id"] = candidate_id
    result["candidates"] = candidates
    await scheduler.job_queue.update_job_result(job_id, result)
    logger.info(
        "[T-06 CANDIDATE PROMOTED] job_id=%s promoted candidate #%s to %s, cleaned %s files",
        job_id,
        candidate_id,
        mesh_dst,
        cleaned,
    )
    return {
        "success": True,
        "job_id": job_id,
        "selected_candidate_id": candidate_id,
        "output_mesh_path": str(mesh_dst),
        "cleaned_candidates": cleaned,
    }


@router.post("/jobs/{job_id}/postprocess/retry", summary="Retry canonical production post-processing")
async def retry_job_postprocess(
    job_id: str, request: Request, _: bool = Depends(verify_api_key)
):
    """Rebuild derived production artifacts from the immutable canonical master."""
    return {
        "job_id": job_id,
        "status": "unavailable",
        "message": "Post-processing pipeline is disabled / under reconstruction.",
    }


def _dir_size_bytes(path: Path) -> int:
    total = 0
    if not path.is_dir() or path.is_symlink():
        return 0
    try:
        for entry in path.rglob("*"):
            try:
                info = entry.lstat()
                if stat.S_ISREG(info.st_mode):
                    total += info.st_size
            except OSError:
                continue
    except OSError:
        pass
    return total


@router.get("/storage-breakdown", summary="Get storage usage breakdown by category")
async def get_storage_breakdown(_: bool = Depends(verify_api_key)):
    """Calculate real disk usage by category: master, game_ready, textures, lods, rigging, temp."""
    storage_base_dir = get_storage_base_dir()

    categories: Dict[str, Dict[str, Any]] = {
        "mesh": {"bytes": 0, "count": 0},
        "texture": {"bytes": 0, "count": 0},
        "rigging": {"bytes": 0, "count": 0},
        "lod": {"bytes": 0, "count": 0},
        "collision": {"bytes": 0, "count": 0},
        "temp": {"bytes": 0, "count": 0},
    }

    total_bytes = 0

    if storage_base_dir.is_dir():
        for entry in storage_base_dir.rglob("*"):
            if entry.is_symlink() or not entry.is_file():
                continue
            try:
                size = entry.stat().st_size
                total_bytes += size
                rel = str(entry.relative_to(storage_base_dir)).lower()
                fname = entry.name.lower()
                ext = entry.suffix.lower()

                if "/temp" in rel or rel.startswith("temp") or "/exports" in rel or rel.startswith("exports") or ext in (".tmp", ".scratch") or fname.startswith("tmp_"):
                    cat = "temp"
                elif "rigging" in rel or "skintokens" in rel or "unirig" in rel or "rigged" in fname or "skeleton" in fname:
                    cat = "rigging"
                elif "/collision/" in f"/{rel}":
                    cat = "collision"
                elif "/bake/" in f"/{rel}":
                    cat = "texture"
                elif "lod" in rel or any(f"lod{i}" in fname for i in range(4)):
                    cat = "lod"
                elif "texture" in rel or ext in (".png", ".jpg", ".jpeg", ".webp", ".tga", ".exr", ".hdr"):
                    cat = "texture"
                elif "mesh" in rel or ext in (".glb", ".gltf", ".fbx", ".obj", ".stl", ".ply"):
                    cat = "mesh"
                else:
                    cat = "temp"

                categories[cat]["bytes"] += size
                categories[cat]["count"] += 1
            except OSError:
                continue

    for cat_data in categories.values():
        cat_data["percent"] = round((cat_data["bytes"] / total_bytes) * 100, 1) if total_bytes > 0 else 0.0
        cat_data["size_mb"] = round(cat_data["bytes"] / (1024 * 1024), 2)
        cat_data["size_gb"] = round(cat_data["bytes"] / (1024 ** 3), 3)

    return {
        "success": True,
        "data": {
            "root_path": str(storage_base_dir),
            "total_bytes": total_bytes,
            "total_mb": round(total_bytes / (1024 * 1024), 2),
            "total_gb": round(total_bytes / (1024 ** 3), 3),
            "categories": categories,
        },
    }


@router.post("/storage-cleanup", summary="Clean up obsolete intermediate and temp files")
async def cleanup_intermediate_storage(
    days_old: int = Query(default=7, ge=0),
    dry_run: bool = Query(default=False),
    _: bool = Depends(verify_api_key),
):
    """Clean old scratch outputs only from canonical temp/export directories."""
    # Serialize with delete/operation submission to prevent races with active uploads
    from core.scheduler.database_manager import ProcessFileLock
    with ProcessFileLock():
        cutoff_time = time.time() - (days_old * 86400)
        storage_root = get_storage_base_dir().resolve()
        freed_bytes = 0
        files_affected = 0

        for folder_name in ("temp", "exports"):
            root = storage_root / folder_name
            if root.is_symlink():
                raise HTTPException(status_code=400, detail=f"Refusing cleanup through symlink: {folder_name}")
            try:
                if root.resolve(strict=False) != root:
                    raise HTTPException(status_code=400, detail=f"Refusing non-canonical cleanup root: {folder_name}")
            except (OSError, RuntimeError) as exc:
                raise HTTPException(status_code=400, detail=f"Unsafe cleanup root: {folder_name}") from exc
            if not root.is_dir():
                continue

            for path in list(root.iterdir()):
                try:
                    if "source." in path.name.lower() or "mesh" in path.name.lower():
                        continue
                    info = path.lstat()
                    if info.st_mtime > cutoff_time:
                        continue

                    if stat.S_ISLNK(info.st_mode):
                        size = info.st_size
                        if not dry_run:
                            path.unlink()
                    elif stat.S_ISREG(info.st_mode):
                        size = info.st_size
                        if not dry_run:
                            path.unlink()
                    elif stat.S_ISDIR(info.st_mode):
                        size = _dir_size_bytes(path)
                        if not dry_run:
                            shutil.rmtree(path)
                    else:
                        continue

                    freed_bytes += size
                    files_affected += 1
                except OSError as exc:
                    logger.debug("Could not process cleanup for %s: %s", path, exc)

    freed_mb = round(freed_bytes / (1024 * 1024), 2)
    return {
        "success": True,
        "dry_run": dry_run,
        "days_old": days_old,
        "files_affected": files_affected,
        "freed_bytes": freed_bytes,
        "freed_mb": freed_mb,
        "message": (
            f"Dry run complete: {files_affected} obsolete temp files ({freed_mb} MB) eligible for cleanup."
            if dry_run
            else f"Cleaned up {files_affected} obsolete intermediate files ({freed_mb} MB freed). Master lineage preserved."
        ),
    }


@router.post("/jobs/{job_id}/cancel", summary="Cancel a queued or active job")
async def cancel_job_endpoint(
    job_id: str,
    request: Request,
    _: bool = Depends(verify_api_key),
):
    """Cancel a queued job or active processing job."""
    scheduler = await get_scheduler(request)
    cancelled = await scheduler.cancel_job(job_id)
    return {
        "success": cancelled,
        "cancelled": cancelled,
        "job_id": job_id,
        "status": "cancelled" if cancelled else "unchanged",
        "message": "Job cancellation requested" if cancelled else "Job state was unchanged",
    }


@router.delete("/jobs/{job_id}/result", summary="Delete job result file")
async def delete_job_result(
    job_id: str, request: Request, _: bool = Depends(verify_api_key)
):
    """Delete only a regular result file contained by this job's canonical workspace."""
    scheduler = await get_scheduler(request)
    job_status = await scheduler.get_job_status(job_id)
    if job_status is None:
        raise HTTPException(status_code=404, detail="Job not found")

    result = job_status.get("result") or {}
    output_path = first_result_path(result)
    if not output_path:
        return {"job_id": job_id, "message": "No output file path found", "deleted": False}

    resolved = _resolve_job_asset_file(
        job_id, job_status, result, output_path, strict=False
    )
    if not resolved.exists():
        return {"job_id": job_id, "message": "Result file does not exist", "deleted": False}
    if not resolved.is_file():
        raise HTTPException(status_code=400, detail="Result path is not a regular file")

    file_size_mb = get_file_size_mb(resolved)
    # TOCTOU-safe unlink using O_NOFOLLOW (if available)
    try:
        parent_fd = os.open(resolved.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0))
        try:
            os.unlink(resolved.name, dir_fd=parent_fd)
        finally:
            os.close(parent_fd)
    except (OSError, AttributeError) as exc:
        # Fallback for platforms without O_NOFOLLOW support
        try:
            resolved.unlink(missing_ok=True)
        except OSError as exc2:
            raise HTTPException(status_code=500, detail="Failed to delete job result file") from exc2

    return {
        "job_id": job_id,
        "message": "Result file deleted successfully",
        "deleted": True,
        "freed_space_mb": file_size_mb,
        "deleted_file": resolved.name,
    }


@router.delete("/jobs/{job_id}", summary="Delete job from database")
async def delete_job(
    job_id: str, request: Request, _: bool = Depends(verify_api_key)
):
    """Delete a job and only its exact canonical workspace."""
    try:
        scheduler = await get_scheduler(request)
        job_status = await scheduler.get_job_status(job_id)
        if job_status is None:
            raise HTTPException(status_code=404, detail="Job not found")

        result = job_status.get("result") or {}
        asset_root_path = (
            _resolve_job_asset_root(job_id, job_status, result)
            if result.get("asset_root")
            else None
        )

        # Determine workspace_id for idle check
        inputs = job_status.get("inputs") if isinstance(job_status.get("inputs"), dict) else {}
        metadata = job_status.get("metadata") if isinstance(job_status.get("metadata"), dict) else {}
        workspace_id = (
            result.get("workspace_id")
            or job_status.get("workspace_id")
            or inputs.get("workspace_id")
            or metadata.get("workspace_id")
        )

        # If job has a workspace, ensure no active jobs/operations on it before deleting
        if workspace_id:
            # First check: if the job being deleted is still active, reject
            job_status_val = job_status.get("status")
            if job_status_val in ("queued", "processing", "running"):
                raise HTTPException(
                    status_code=409,
                    detail=f"Cannot delete job while it is {job_status_val}; wait for completion or cancel first"
                )
            
            # Second check: ask scheduler if there are other active jobs for this workspace
            try:
                active_jobs = await scheduler.job_queue.get_jobs_by_status("processing")
                workspace_active = any(
                    (job.inputs or {}).get("workspace_id") == workspace_id
                    or (job.metadata or {}).get("workspace_id") == workspace_id
                    for job in active_jobs
                )
                if workspace_active:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Workspace {workspace_id} has other active jobs; wait for them to finish before deleting"
                    )
            except Exception:
                # If scheduler check fails, fall back to database check
                from services.workspace_delete import _assert_workspace_idle, WorkspaceBusyError
                from core.scheduler.database_manager import DatabaseManager
                from core.scheduler.database_models import (
                    JobModel,
                    OperationModel,
                    WorkflowRunModel,
                    WorkflowNodeAttemptModel,
                )
                db = DatabaseManager()
                try:
                    with db.get_session() as session:
                        operations = session.query(OperationModel).filter(
                            OperationModel.workspace_id == workspace_id
                        ).all()
                        jobs = session.query(JobModel).filter(
                            JobModel.job_metadata.op('->>')('workspace_id') == workspace_id
                        ).all()
                        workflow_runs = session.query(WorkflowRunModel).filter(
                            WorkflowRunModel.workspace_id == workspace_id
                        ).all()
                        workflow_run_ids = [row.run_id for row in workflow_runs]
                        workflow_attempts = (
                            session.query(WorkflowNodeAttemptModel)
                            .filter(WorkflowNodeAttemptModel.run_id.in_(workflow_run_ids))
                            .all()
                            if workflow_run_ids else []
                        )
                        _assert_workspace_idle(operations, jobs, workflow_runs, workflow_attempts)
                except WorkspaceBusyError as exc:
                    raise HTTPException(status_code=409, detail=str(exc))
                finally:
                    db.close()

        job_info = {
            "status": job_status.get("status"),
            "feature": job_status.get("feature"),
            "created_at": job_status.get("created_at"),
        }

        success = await scheduler.job_queue.delete_job(job_id)
        if not success:
            raise HTTPException(status_code=500, detail="Failed to delete job from database")

        cleanup_error = None
        workspace_deleted = False
        workspace_status = "not_recorded"
        if asset_root_path:
            if not asset_root_path.exists():
                workspace_status = "missing"
            else:
                try:
                    shutil.rmtree(asset_root_path)
                    workspace_status = "deleted"
                    workspace_deleted = True
                except OSError as exc:
                    cleanup_error = str(exc)
                    workspace_status = "failed"
                    logger.warning(
                        "Deleted job %s but failed to remove canonical workspace: %s",
                        job_id,
                        exc,
                    )

        return {
            "job_id": job_id,
            "message": "Job deleted successfully",
            "deleted": True,
            "asset_workspace_deleted": workspace_deleted,
            "asset_workspace_status": workspace_status,
            "cleanup_error": cleanup_error,
            "job_info": job_info,
        }
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Error deleting job %s: %s", job_id, exc)
        raise HTTPException(status_code=500, detail=f"Error deleting job: {exc}") from exc


@router.get("/supported-formats", summary="Get supported formats")
async def get_supported_formats():
    """Get list of supported input and output formats"""
    return {
        "input_formats": {
            "text": ["string"],
            "image": ["png", "jpg", "jpeg", "bmp", "tiff", "webp"],
            "mesh": ["obj", "glb", "gltf", "ply", "stl", "fbx"],
            "base64": ["image/png", "image/jpeg", "model/gltf-binary"],
        },
        "output_formats": {
            "mesh": ["obj", "glb", "ply", "fbx"],
            "texture": ["png", "jpg"],
            "download": ["file", "base64"],
        },
        "content_types": {
            "mesh": {
                "glb": "model/gltf-binary",
                "gltf": "model/gltf+json",
                "obj": "application/wavefront-obj",
                "fbx": "model/fbx",
                "ply": "model/ply",
                "stl": "model/stl",
            },
            "image": {
                "png": "image/png",
                "jpg": "image/jpeg",
                "jpeg": "image/jpeg",
                "webp": "image/webp",
                "bmp": "image/bmp",
                "tiff": "image/tiff",
            },
        },
    }


@router.get("/available-adapters", summary="List available adapters from registry")
async def list_available_adapters(request: Request):
    """
    List all available adapters from the adapter registry.
    This provides more accurate information than the /models endpoint
    which only uses the models.yaml configuration.
    """
    try:
        scheduler = await get_scheduler(request)

        # Get adapter information from scheduler
        status = await scheduler.get_system_status()

        # Group adapters by feature type
        features = {}
        for model_id, model_info in status.get("models", {}).items():
            feature_type = model_info.get("feature_type")
            if feature_type:
                if feature_type not in features:
                    features[feature_type] = []
                features[feature_type].append(
                    {
                        "model_id": model_id,
                        "status": model_info.get("status"),
                        "vram_requirement": model_info.get("vram_requirement"),
                        "supported_formats": model_info.get("supported_formats", {}),
                    }
                )

        return {
            "features": features,
            "total_adapters": len(status.get("models", {})),
            "total_features": len(features),
        }
    except Exception as e:
        logger.error(f"Error retrieving adapter information: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Error retrieving adapter information: {str(e)}"
        )


@router.get("/logs/config", summary="Get logging configuration")
async def get_logging_config(_: bool = Depends(verify_api_key)):
    """Get current logging configuration and levels"""
    try:
        # Get all loggers and their levels
        loggers_info = {}

        # Root logger
        root_logger = logging.getLogger()
        loggers_info["root"] = {
            "level": logging.getLevelName(root_logger.level),
            "handlers": [type(h).__name__ for h in root_logger.handlers],
            "effective_level": logging.getLevelName(root_logger.getEffectiveLevel()),
        }

        # Get all named loggers
        for name in logging.Logger.manager.loggerDict:
            logger_obj = logging.getLogger(name)
            if logger_obj.handlers or logger_obj.level != logging.NOTSET:
                loggers_info[name] = {
                    "level": logging.getLevelName(logger_obj.level),
                    "handlers": [type(h).__name__ for h in logger_obj.handlers],
                    "effective_level": logging.getLevelName(
                        logger_obj.getEffectiveLevel()
                    ),
                    "propagate": logger_obj.propagate,
                }

        return {
            "loggers": loggers_info,
            "available_levels": ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"],
            "logs_directory": "logs",
            "logs_file": str(Path(__file__).resolve().parents[3] / "logs" / "master.log"),
            "config_source": "YAML configuration"
            if (Path(__file__).resolve().parents[2] / "config" / "logging.yaml").exists()
            else "Simple configuration",
        }

    except Exception as e:
        logger.error(f"Error retrieving logging config: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Error retrieving logging config: {str(e)}"
        )


@router.put("/logs/level", summary="Update logging level")
async def update_logging_level(
    logger_name: str = Query(
        ..., description="Logger name (use 'root' for root logger)"
    ),
    level: str = Query(..., description="New log level"),
    _: bool = Depends(verify_api_key),
):
    """Update logging level for a specific logger"""

    valid_levels = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
    if level.upper() not in valid_levels:
        raise HTTPException(
            status_code=400, detail=f"Invalid log level. Must be one of: {valid_levels}"
        )

    try:
        if logger_name.lower() == "root":
            target_logger = logging.getLogger()
        else:
            target_logger = logging.getLogger(logger_name)

        old_level = logging.getLevelName(target_logger.level)
        new_level = getattr(logging, level.upper())
        target_logger.setLevel(new_level)

        return {
            "message": f"Updated logging level for '{logger_name}' from {old_level} to {level.upper()}",
            "logger_name": logger_name,
            "old_level": old_level,
            "new_level": level.upper(),
        }

    except Exception as e:
        logger.error(f"Error updating logging level: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Error updating logging level: {str(e)}"
        )


@router.delete("/workspace/{workspace_id}", summary="Permanently delete an entire workspace")
async def delete_workspace(
    workspace_id: str,
    _: bool = Depends(verify_api_key),
):
    from services.workspace_delete import WorkspaceBusyError, delete_workspace
    from core.scheduler.database_manager import DatabaseManager

    db_manager = DatabaseManager()
    try:
        return delete_workspace(db_manager, workspace_id)
    except WorkspaceBusyError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Error deleting workspace {workspace_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/workspace/{workspace_id}/assets/{asset_id}", summary="Permanently delete a specific derived workspace asset")
async def delete_workspace_asset(
    workspace_id: str,
    asset_id: str,
    _: bool = Depends(verify_api_key),
):
    from services.workspace_delete import WorkspaceBusyError, delete_workspace_asset
    from core.scheduler.database_manager import DatabaseManager

    db_manager = DatabaseManager()
    try:
        return delete_workspace_asset(db_manager, workspace_id, asset_id)
    except WorkspaceBusyError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Error deleting asset {asset_id} in {workspace_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

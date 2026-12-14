"""Static mesh LOD generation API router (/api/v1/lod)."""

from __future__ import annotations

import json
import logging
import re
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.dependencies import (
    get_file_store,
    get_scheduler,
    sanitize_error_message,
    validate_router_model_parameters,
    verify_api_key,
)
from api.routers.file_upload import resolve_file_id_async
from core.file_store import FileStore
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import ExecutionStatus, generate_operation_id
from core.scheduler.job_queue import JobRequest
from core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.file_utils import (
    get_storage_base_dir,
    get_workspace_storage_manager,
    resolve_workspace_asset_path,
)
from services.lod_service import (
    DEFAULT_LOD_COUNT,
    LODPreflightError,
    MAX_LOD_COUNT,
    MIN_LOD_COUNT,
    SUPPORTED_LOD_EXTS,
    get_lod_profiles_metadata,
    inspect_source_mesh,
    resolve_lod_config,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/lod", tags=["lod"])


class MeshLODRequest(BaseModel):
    """Request payload for static-mesh LOD chain generation."""

    workspace_id: str = Field(..., min_length=1, max_length=128, description="Authoritative workspace ID")
    asset_id: Optional[str] = Field(None, description="Persisted workspace mesh asset ID (LOD0 source)")
    mesh_file_id: Optional[str] = Field(None, description="Persisted asset or upload file ID")
    lod_preset: str = Field("high", description="Backend-owned LOD preset: cinematic, high, medium, low, mobile, or custom")
    lod_count: int = Field(DEFAULT_LOD_COUNT, ge=MIN_LOD_COUNT, le=MAX_LOD_COUNT, description="Number of lower LOD levels to generate (1-3, excluding LOD0)")
    level_ratios: Optional[List[float]] = Field(None, description="Optional per-level target triangle ratios (LOD1..LODN)")
    max_error: Optional[float] = Field(None, description="Maximum allowed geometric error as fraction of bounding radius")
    preserve_boundary: Optional[bool] = Field(None, description="Lock open mesh boundaries")
    protect_sharp_features: Optional[bool] = Field(None, description="Protect sharp normals and folds")
    preserve_uv_seams: Optional[bool] = Field(None, description="Weight UV coordinates to reduce texture seam drift")
    model_preference: Optional[str] = Field(None, description="Registered LOD model ID")
    model_parameters: Optional[Dict[str, Any]] = Field(None, description="Optional model-parameter overrides")
    parent_operation_id: Optional[str] = Field(None, description="Optional parent operation for retries")

    @field_validator("workspace_id")
    @classmethod
    def _validate_ws_id(cls, value: str) -> str:
        clean = str(value or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", clean):
            raise ValueError("Invalid workspace_id")
        return clean

    model_config = ConfigDict(protected_namespaces=("settings_",))


class MeshLODResponse(BaseModel):
    job_id: str
    operation_id: str
    workspace_id: str
    source_asset_id: str
    status: str
    message: str
    reused: bool = False


def _resolve_persisted_source_mesh(
    db: DatabaseManager,
    workspace_id: str,
    requested_asset_id: Optional[str],
    file_store_path: Optional[str] = None,
) -> tuple[Any, Path]:
    """Resolve and validate the authoritative persisted workspace mesh asset."""
    ws = db.get_workspace(workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    assets = db.list_workspace_assets(workspace_id)
    assets_by_id = {a.asset_id: a for a in assets}

    source_asset = None
    if requested_asset_id:
        source_asset = assets_by_id.get(requested_asset_id) or db.get_asset(requested_asset_id)
        if not source_asset or source_asset.workspace_id != workspace_id:
            raise HTTPException(status_code=404, detail="Selected source asset was not found in this workspace")
    elif ws.active_mesh_asset_id:
        source_asset = assets_by_id.get(ws.active_mesh_asset_id)

    if not source_asset:
        raise HTTPException(status_code=400, detail="Select a persisted workspace mesh before generating LODs")
    if source_asset.file_type != "mesh" or not source_asset.is_retained or source_asset.status not in (None, "available"):
        raise HTTPException(status_code=400, detail="Selected asset is not an available persisted mesh")

    ws_mgr = get_workspace_storage_manager()
    ws_dir = ws_mgr.get_workspace_dir(workspace_id)
    mesh_path: Optional[Path] = None
    if source_asset.relative_path:
        try:
            mesh_path = resolve_workspace_asset_path(workspace_id, source_asset.relative_path, strict=True)
        except Exception:
            try:
                cand = ws_mgr.resolve_workspace_path(workspace_id, source_asset.relative_path, strict=True)
                if cand.is_file() and cand.is_relative_to(ws_dir):
                    mesh_path = cand
            except Exception:
                mesh_path = None
    if mesh_path is None and file_store_path:
        storage_root = get_storage_base_dir().resolve()
        cand = Path(file_store_path).resolve()
        if cand.is_file() and cand.is_relative_to(storage_root):
            mesh_path = cand

    if mesh_path is None or not mesh_path.is_file():
        raise HTTPException(status_code=404, detail="Persisted source mesh file is missing on disk")
    return source_asset, mesh_path


@router.get("/profiles", summary="Get backend-owned LOD profiles and parameter bounds")
async def get_lod_profiles(_: bool = Depends(verify_api_key)):
    return get_lod_profiles_metadata()


@router.get("/supported-formats", summary="Get supported static LOD formats")
async def get_lod_supported_formats(_: bool = Depends(verify_api_key)):
    meta = get_lod_profiles_metadata()
    return {
        "supported_formats": meta["supported_formats"],
        "unsupported_formats": meta["unsupported_formats"],
        "lod0_semantics": meta["lod0_semantics"],
    }


@router.get("/capability", summary="Inspect persisted mesh eligibility for static LOD generation")
async def check_lod_capability(
    workspace_id: str = Query(..., min_length=1, max_length=128),
    asset_id: Optional[str] = Query(None),
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=422, detail="Invalid workspace_id")

    with closing(DatabaseManager()) as db:
        source_asset, mesh_path = _resolve_persisted_source_mesh(db, workspace_id, asset_id)

    try:
        info = inspect_source_mesh(mesh_path)
        info.pop("_trimesh", None)
        return {
            "supported": True,
            "workspace_id": workspace_id,
            "source_asset_id": source_asset.asset_id,
            "source": {
                **info,
                "filename": source_asset.original_filename or mesh_path.name,
            },
            "reason": None,
            "error_code": None,
        }
    except LODPreflightError as exc:
        return {
            "supported": False,
            "workspace_id": workspace_id,
            "source_asset_id": source_asset.asset_id,
            "source": {
                "filename": source_asset.original_filename or mesh_path.name,
                "format": mesh_path.suffix.lower().lstrip("."),
                "byte_size": mesh_path.stat().st_size if mesh_path.is_file() else 0,
            },
            "reason": str(exc),
            "error_code": exc.error_code,
        }


@router.get("/workspace/{workspace_id}/assets/{source_asset_id}", summary="Get persisted LOD operations and levels for a source mesh")
async def get_workspace_asset_lods(
    workspace_id: str,
    source_asset_id: str,
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=422, detail="Invalid workspace_id")

    with closing(DatabaseManager()) as db:
        ws = db.get_workspace(workspace_id)
        if not ws:
            raise HTTPException(status_code=404, detail="Workspace not found")
        assets = db.list_workspace_assets(workspace_id)
        assets_by_id = {a.asset_id: a for a in assets}
        source_asset = assets_by_id.get(source_asset_id)
        if not source_asset or source_asset.workspace_id != workspace_id:
            raise HTTPException(status_code=404, detail="Source mesh not found in workspace")

        ws_mgr = get_workspace_storage_manager()
        operations = db.list_workspace_operations(workspace_id)
        lod_ops: List[Dict[str, Any]] = []
        for op in reversed(operations):
            if str(op.operation_type or "").lower() != "lod":
                continue
            if op.input_asset_id != source_asset_id:
                continue

            result_data: Dict[str, Any] = {}
            if op.result_json:
                try:
                    result_data = json.loads(op.result_json)
                except Exception:
                    result_data = {}

            error_data: Optional[Dict[str, Any]] = None
            if op.error_json:
                try:
                    parsed_err = json.loads(op.error_json)
                    error_data = parsed_err if isinstance(parsed_err, dict) else {"message": str(parsed_err)}
                except Exception:
                    error_data = {"message": str(op.error_json)}

            settings_data: Dict[str, Any] = {}
            if op.settings_snapshot:
                try:
                    settings_data = json.loads(op.settings_snapshot)
                except Exception:
                    settings_data = {}

            verified_levels: List[Dict[str, Any]] = []
            for lv in result_data.get("levels") or []:
                lv_asset_id = lv.get("asset_id")
                lv_asset = assets_by_id.get(lv_asset_id) if lv_asset_id else None
                if not lv_asset or not lv_asset.is_retained or lv_asset.status not in (None, "available"):
                    continue
                try:
                    disk_path = ws_mgr.resolve_workspace_path(workspace_id, lv_asset.relative_path, strict=True)
                except Exception:
                    continue
                if not disk_path.is_file() or disk_path.stat().st_size <= 0:
                    continue
                verified_levels.append({
                    **lv,
                    "download_url": f"/api/v1/system/jobs/{lv_asset.asset_id}/download",
                })

            lod_ops.append({
                "operation_id": op.operation_id,
                "job_id": settings_data.get("job_id"),
                "workspace_id": op.workspace_id,
                "source_asset_id": op.input_asset_id,
                "execution_status": op.execution_status,
                "persistence_status": op.persistence_status,
                "progress": float(op.progress or 0.0),
                "config": result_data.get("config") or settings_data,
                "source": result_data.get("source"),
                "levels": verified_levels,
                "qa_status": result_data.get("qa_status"),
                "warnings": result_data.get("warnings") or [],
                "error": error_data,
                "created_at": op.created_at.isoformat() if op.created_at else None,
                "completed_at": op.completed_at.isoformat() if op.completed_at else None,
            })

    return {
        "workspace_id": workspace_id,
        "source_asset_id": source_asset_id,
        "operations": lod_ops,
    }


@router.post("", response_model=MeshLODResponse)
async def generate_mesh_lods(
    request: MeshLODRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """Validate and queue static-mesh LOD generation through the scheduler."""
    try:
        available = scheduler.get_available_models("mesh_lod").get("mesh_lod", [])
        model_pref = request.model_preference or (available[0] if available else "meshoptimizer_lod")
        if not scheduler.validate_model_preference(model_pref, "mesh_lod"):
            raise HTTPException(
                status_code=400,
                detail=f"Model '{model_pref}' is not available for feature 'mesh_lod'. Available: {available}",
            )

        extra = validate_router_model_parameters("mesh_lod", model_pref, request.model_parameters or {}, scheduler)
        try:
            config = resolve_lod_config(
                lod_preset=str(extra.get("lod_preset", request.lod_preset)),
                lod_count=int(extra.get("lod_count", request.lod_count)),
                level_ratios=request.level_ratios,
                max_error=extra.get("max_error", request.max_error),
                preserve_boundary=extra.get("preserve_boundary", request.preserve_boundary),
                protect_sharp_features=extra.get("protect_sharp_features", request.protect_sharp_features),
                preserve_uv_seams=extra.get("preserve_uv_seams", request.preserve_uv_seams),
            )
        except LODPreflightError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc), "error_code": exc.error_code})

        file_store_path = None
        if request.mesh_file_id and not request.asset_id:
            file_store_path = await resolve_file_id_async(request.mesh_file_id, file_store)

        with closing(DatabaseManager()) as db:
            source_asset, mesh_path = _resolve_persisted_source_mesh(
                db,
                request.workspace_id,
                request.asset_id or request.mesh_file_id,
                file_store_path=file_store_path,
            )

            # Preflight inspection before creating operation/job
            try:
                src_info = inspect_source_mesh(mesh_path)
                src_info.pop("_trimesh", None)
            except LODPreflightError as exc:
                raise HTTPException(status_code=422, detail={"message": str(exc), "error_code": exc.error_code})

            op_settings = {
                **config,
                "level_ratios": config["ratios"],
                "model_preference": model_pref,
                "source_sha256": src_info["sha256"],
            }
            try:
                op_row, is_new = db.enqueue_operation(
                    operation_id=generate_operation_id(),
                    workspace_id=request.workspace_id,
                    operation_type="lod",
                    input_asset_id=source_asset.asset_id,
                    parent_operation_id=request.parent_operation_id or source_asset.operation_id,
                    settings=op_settings,
                    regenerate=bool(request.parent_operation_id),
                )
            except RuntimeError as queue_err:
                raise HTTPException(status_code=429, detail=str(queue_err))

            if not is_new:
                existing_settings = json.loads(op_row.settings_snapshot or "{}")
                existing_job_id = existing_settings.get("job_id")
                if existing_job_id:
                    return MeshLODResponse(
                        job_id=existing_job_id,
                        operation_id=op_row.operation_id,
                        workspace_id=request.workspace_id,
                        source_asset_id=source_asset.asset_id,
                        status=str(op_row.execution_status or "queued"),
                        message="Reusing matching active LOD operation",
                        reused=True,
                    )

        job_inputs = {
            "mesh_path": str(mesh_path),
            "workspace_id": request.workspace_id,
            "source_asset_id": source_asset.asset_id,
            "operation_id": op_row.operation_id,
            "parent_operation_id": request.parent_operation_id,
            "lod_preset": config["lod_preset"],
            "lod_count": config["lod_count"],
            "level_ratios": config["ratios"],
            "max_error": config["max_error"],
            "preserve_boundary": config["preserve_boundary"],
            "protect_sharp_features": config["protect_sharp_features"],
            "preserve_uv_seams": config["preserve_uv_seams"],
        }
        job_id = await scheduler.schedule_job(
            JobRequest(
                feature="mesh_lod",
                inputs=job_inputs,
                model_preference=model_pref,
                priority=1,
                timeout_seconds=300,
                metadata={
                    "postprocess_mode": "none",
                    "enable_postprocess": False,
                    "feature_type": "mesh_lod",
                    "workspace_id": request.workspace_id,
                    "source_asset_id": source_asset.asset_id,
                    "source_sha256": src_info["sha256"],
                    "operation_id": op_row.operation_id,
                    "route_path": f"/workspace/lod/{request.workspace_id}",
                },
            )
        )

        # Persist job_id on operation settings_snapshot so reload/dedupe can resolve it
        with closing(DatabaseManager()) as db:
            from core.scheduler.database_models import OperationModel

            with db.get_session() as session:
                row = session.query(OperationModel).filter_by(operation_id=op_row.operation_id).first()
                if row:
                    snap = json.loads(row.settings_snapshot or "{}")
                    snap["job_id"] = job_id
                    row.settings_snapshot = json.dumps(snap)
                    session.commit()

        return MeshLODResponse(
            job_id=job_id,
            operation_id=op_row.operation_id,
            workspace_id=request.workspace_id,
            source_asset_id=source_asset.asset_id,
            status="queued",
            message="Static LOD generation queued",
            reused=False,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to submit LOD generation request")
        raise HTTPException(status_code=500, detail=sanitize_error_message(str(exc)))

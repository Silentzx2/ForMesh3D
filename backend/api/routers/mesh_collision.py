"""Static-mesh Collision Generation API router (/api/v1/collision)."""

from __future__ import annotations

import json
import logging
import re
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.dependencies import (
    get_file_store,
    get_scheduler,
    sanitize_error_message,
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
from services.collision_service import (
    CollisionPreflightError,
    get_collision_profiles_metadata,
    inspect_source_mesh,
    resolve_collision_config,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/collision", tags=["collision"])


class MeshCollisionRequest(BaseModel):
    """Request payload for static-mesh Collision Generation."""

    workspace_id: str = Field(..., min_length=1, max_length=128, description="Authoritative workspace ID")
    asset_id: Optional[str] = Field(None, description="Persisted workspace mesh asset ID")
    mesh_file_id: Optional[str] = Field(None, description="Persisted asset or upload file ID")
    method: str = Field("convex_decomposition", description="Collision method: convex_decomposition, convex_hull, or primitive_proxy")
    quality: Optional[str] = Field(None, description="Quality preset for methods that support presets: fast, balanced, precise, custom")
    parameters: Optional[Dict[str, Any]] = Field(None, description="Method-specific effective parameters")
    parent_operation_id: Optional[str] = Field(None, description="Optional parent operation for regeneration lineage")

    @field_validator("workspace_id")
    @classmethod
    def _validate_ws_id(cls, value: str) -> str:
        clean = str(value or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", clean):
            raise ValueError("Invalid workspace_id")
        return clean

    model_config = ConfigDict(protected_namespaces=("settings_",))


class MeshCollisionResponse(BaseModel):
    job_id: str
    operation_id: str
    workspace_id: str
    source_asset_id: str
    method: str
    quality: Optional[str] = None
    status: str
    message: str
    reused: bool = False


def _resolve_persisted_source_mesh(
    db: DatabaseManager,
    workspace_id: str,
    requested_asset_id: Optional[str],
    file_store_path: Optional[str] = None,
) -> tuple[Any, Path]:
    """Resolve and validate an authoritative visual persisted workspace mesh asset."""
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
        raise HTTPException(status_code=400, detail="Select a persisted workspace mesh before generating collision geometry")
    if source_asset.file_type != "mesh" or not source_asset.is_retained or source_asset.status not in (None, "available"):
        raise HTTPException(status_code=400, detail="Selected asset is not an available persisted mesh")
    if (source_asset.operation_type or "").strip().lower() == "collision" or source_asset.asset_type == "collision_glb":
        raise HTTPException(status_code=400, detail="Collision geometry cannot be used as a source mesh")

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


@router.get("/profiles", summary="Get backend-owned collision methods, schemas, and quality presets")
async def get_collision_profiles(_: bool = Depends(verify_api_key)):
    return get_collision_profiles_metadata()


@router.get("/supported-formats", summary="Get supported collision input and output formats")
async def get_collision_supported_formats(_: bool = Depends(verify_api_key)):
    meta = get_collision_profiles_metadata()
    return {
        "supported_formats": meta["supported_formats"],
        "unsupported_formats": meta["unsupported_formats"],
        "output_format": "glb",
    }


@router.get("/capability", summary="Inspect persisted mesh eligibility for collision generation")
async def check_collision_capability(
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
        info["filename"] = source_asset.original_filename or mesh_path.name
        return {
            "supported": True,
            "workspace_id": workspace_id,
            "source_asset_id": source_asset.asset_id,
            "source": info,
            "reason": None,
            "error_code": None,
        }
    except CollisionPreflightError as exc:
        return {
            "supported": False,
            "workspace_id": workspace_id,
            "source_asset_id": source_asset.asset_id,
            "source": {
                "filename": source_asset.original_filename or mesh_path.name,
                "format": mesh_path.suffix.lower().lstrip("."),
                "byte_size": int(source_asset.byte_size or 0),
            },
            "reason": str(exc),
            "error_code": exc.error_code,
        }


@router.get(
    "/workspace/{workspace_id}/assets/{source_asset_id}",
    summary="Discover persisted collision operations and artifacts for a workspace source mesh",
)
async def get_workspace_asset_collision(
    workspace_id: str,
    source_asset_id: str,
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=422, detail="Invalid workspace_id")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", source_asset_id):
        raise HTTPException(status_code=422, detail="Invalid source_asset_id")

    with closing(DatabaseManager()) as db:
        ws = db.get_workspace(workspace_id)
        if not ws:
            raise HTTPException(status_code=404, detail="Workspace not found")

        assets = db.list_workspace_assets(workspace_id)
        assets_by_id = {a.asset_id: a for a in assets}
        source_asset = assets_by_id.get(source_asset_id)
        if not source_asset or source_asset.workspace_id != workspace_id:
            raise HTTPException(status_code=404, detail="Source asset not found in workspace")

        ws_mgr = get_workspace_storage_manager()
        ws_dir = ws_mgr.get_workspace_dir(workspace_id)

        ops = db.list_workspace_operations(workspace_id)
        col_ops = []
        for op in sorted(ops, key=lambda o: o.created_at or 0, reverse=True):
            if op.operation_type not in {"collision", "mesh_collision"}:
                continue
            if op.input_asset_id != source_asset_id:
                continue

            snap = json.loads(op.settings_snapshot or "{}")
            res = json.loads(op.result_json or "{}")
            err = json.loads(op.error_json or "{}") if op.error_json else None

            artifact = None
            cand_asset_id = res.get("asset_id")
            if cand_asset_id and cand_asset_id in assets_by_id:
                c_asset = assets_by_id[cand_asset_id]
                if (
                    c_asset.is_retained
                    and c_asset.status in (None, "available")
                    and c_asset.relative_path
                ):
                    try:
                        resolved_path = ws_mgr.resolve_workspace_path(workspace_id, c_asset.relative_path, strict=True)
                        if resolved_path.is_file() and resolved_path.is_relative_to(ws_dir):
                            artifact = {
                                "asset_id": c_asset.asset_id,
                                "filename": c_asset.original_filename or Path(c_asset.relative_path).name,
                                "version": res.get("version"),
                                "relative_path": c_asset.relative_path,
                                "format": "glb",
                                "byte_size": int(c_asset.byte_size or 0),
                                "sha256": c_asset.sha256,
                                "download_url": f"/api/v1/system/jobs/{c_asset.asset_id}/download",
                            }
                    except Exception:
                        artifact = None

            col_ops.append({
                "operation_id": op.operation_id,
                "job_id": snap.get("job_id"),
                "workspace_id": op.workspace_id,
                "source_asset_id": op.input_asset_id,
                "execution_status": str(op.execution_status.value if hasattr(op.execution_status, "value") else op.execution_status),
                "persistence_status": str(op.persistence_status.value if hasattr(op.persistence_status, "value") else op.persistence_status),
                "progress": float(op.progress or 0.0),
                "method": res.get("method") or snap.get("method"),
                "quality": res.get("quality") if "quality" in res else snap.get("quality"),
                "effective_parameters": res.get("effective_parameters") or snap.get("parameters") or {},
                "backend": res.get("backend") or {},
                "source": res.get("source") or {},
                "metrics": res.get("metrics") or {},
                "parts": res.get("parts") or [],
                "artifact": artifact,
                "qa_status": res.get("qa_status"),
                "warnings": res.get("warnings") or [],
                "error": err,
                "created_at": op.created_at.isoformat() if op.created_at else None,
                "completed_at": op.completed_at.isoformat() if op.completed_at else None,
            })

        return {
            "workspace_id": workspace_id,
            "source_asset_id": source_asset_id,
            "operations": col_ops,
        }


@router.post("", response_model=MeshCollisionResponse, summary="Submit static-mesh collision generation")
async def generate_mesh_collision(
    request: MeshCollisionRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: FileStore = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    try:
        try:
            config = resolve_collision_config(
                method=request.method,
                quality=request.quality,
                parameters=request.parameters,
            )
        except CollisionPreflightError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        requested_ref = request.asset_id or request.mesh_file_id
        resolved_upload = None
        if request.mesh_file_id and not request.asset_id:
            resolved_upload = await resolve_file_id_async(
                request.mesh_file_id, file_store=file_store, scheduler=scheduler
            )

        with closing(DatabaseManager()) as db:
            source_asset, mesh_path = _resolve_persisted_source_mesh(
                db,
                request.workspace_id,
                requested_ref,
                file_store_path=str(resolved_upload.file_path) if resolved_upload else None,
            )

            try:
                src_info = inspect_source_mesh(mesh_path)
            except CollisionPreflightError as exc:
                raise HTTPException(status_code=422, detail=str(exc))

            if (
                config["method"] == "convex_decomposition"
                and config["parameters"].get("preprocess_mode") == "off"
                and (src_info["open_boundary_edges"] > 0 or src_info["non_manifold_edges"] > 0)
            ):
                raise HTTPException(
                    status_code=422,
                    detail="Preprocess mode 'off' cannot be used on open or non-manifold geometry.",
                )

            available_models = scheduler.get_available_models("mesh_collision").get("mesh_collision", [])
            model_pref = "coacd_collision"
            if not scheduler.validate_model_preference(model_pref, "mesh_collision"):
                raise HTTPException(
                    status_code=503,
                    detail=f"Collision model '{model_pref}' is not available. Registered: {available_models}",
                )

            op_settings = {
                "method": config["method"],
                "quality": config["quality"],
                "parameters": config["parameters"],
                "source_sha256": src_info["sha256"],
                "model_id": "coacd_collision",
            }
            try:
                op_row, is_new = db.enqueue_operation(
                    operation_id=generate_operation_id(),
                    workspace_id=request.workspace_id,
                    operation_type="collision",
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
                    return MeshCollisionResponse(
                        job_id=existing_job_id,
                        operation_id=op_row.operation_id,
                        workspace_id=request.workspace_id,
                        source_asset_id=source_asset.asset_id,
                        method=config["method"],
                        quality=config["quality"],
                        status=str(op_row.execution_status.value if hasattr(op_row.execution_status, "value") else op_row.execution_status or "queued"),
                        message="Reusing matching active collision operation",
                        reused=True,
                    )

        job_inputs = {
            "mesh_path": str(mesh_path),
            "workspace_id": request.workspace_id,
            "source_asset_id": source_asset.asset_id,
            "operation_id": op_row.operation_id,
            "parent_operation_id": request.parent_operation_id,
            "collision_method": config["method"],
            "collision_quality": config["quality"],
            "collision_parameters": config["parameters"],
        }
        try:
            job_id = await scheduler.schedule_job(
                JobRequest(
                    feature="mesh_collision",
                    inputs=job_inputs,
                    model_preference="coacd_collision",
                    priority=1,
                    timeout_seconds=300,
                    metadata={
                        "postprocess_mode": "none",
                        "enable_postprocess": False,
                        "feature_type": "mesh_collision",
                        "workspace_id": request.workspace_id,
                        "source_asset_id": source_asset.asset_id,
                        "source_sha256": src_info["sha256"],
                        "operation_id": op_row.operation_id,
                        "route_path": f"/workspace/collision/{request.workspace_id}",
                    },
                )
            )
        except Exception as sched_exc:
            with closing(DatabaseManager()) as db:
                db.update_operation_execution_status(
                    op_row.operation_id, ExecutionStatus.FAILED, error=str(sched_exc)
                )
            raise

        with closing(DatabaseManager()) as db:
            from core.scheduler.database_models import OperationModel

            with db.get_session() as session:
                row = session.query(OperationModel).filter_by(operation_id=op_row.operation_id).first()
                if row:
                    snap = json.loads(row.settings_snapshot or "{}")
                    snap["job_id"] = job_id
                    row.settings_snapshot = json.dumps(snap)
                    session.commit()

        return MeshCollisionResponse(
            job_id=job_id,
            operation_id=op_row.operation_id,
            workspace_id=request.workspace_id,
            source_asset_id=source_asset.asset_id,
            method=config["method"],
            quality=config["quality"],
            status="queued",
            message="Static collision generation queued",
            reused=False,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to submit collision generation request")
        raise HTTPException(status_code=500, detail=sanitize_error_message(str(exc)))

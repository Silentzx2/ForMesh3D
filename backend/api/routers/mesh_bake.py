"""High-to-low Texture Baking & ORM Packing API router (/api/v1/bake)."""

from __future__ import annotations

import json
import logging
import re
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.dependencies import (
    get_scheduler,
    sanitize_error_message,
    verify_api_key,
)
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import ExecutionStatus, generate_operation_id
from core.scheduler.job_queue import JobRequest
from core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.file_utils import (
    get_workspace_storage_manager,
    resolve_workspace_asset_path,
)
from services.bake_service import (
    BAKE_QUALITY_PRESETS,
    BAKE_TIMEOUT_SECONDS,
    VALID_BIT_DEPTHS,
    VALID_NORMAL_CONVENTIONS,
    VALID_RESOLUTIONS,
    BakePreflightError,
    compute_file_sha256,
    inspect_bake_capability,
    is_blender_bake_available,
    normalize_bake_params,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/bake", tags=["bake"])

_VALID_MAP_NAMES = frozenset({"normal", "ao", "curvature", "orm", "base_color", "thumb"})


class BakeMapsRequest(BaseModel):
    normal: bool = True
    ao: bool = True
    curvature: bool = True
    base_color: bool = False
    orm_pack: bool = True


class MeshBakeRequest(BaseModel):
    """Request payload for high-to-low Cycles Texture Baking."""

    workspace_id: str = Field(..., min_length=1, max_length=128)
    high_asset_id: str = Field(..., min_length=1, max_length=128)
    low_asset_id: str = Field(..., min_length=1, max_length=128)
    quality: str = Field("balanced")
    resolution: int = Field(2048)
    normal_convention: str = Field("opengl")
    bit_depth_normal: int = Field(8)
    cage_extrusion: float = Field(0.02)
    max_ray_distance: float = Field(0.08)
    ao_samples: int = Field(32)
    normal_samples: int = Field(4)
    ao_distance: float = Field(0.25)
    curvature_contrast: float = Field(1.5)
    margin_px: int = Field(16)
    maps: BakeMapsRequest = Field(default_factory=BakeMapsRequest)
    parent_operation_id: Optional[str] = Field(None)
    regenerate: bool = Field(False)

    @field_validator("workspace_id", "high_asset_id", "low_asset_id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        clean = str(value or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", clean):
            raise ValueError("Invalid identifier")
        return clean

    model_config = ConfigDict(protected_namespaces=("settings_",))


class MeshBakeResponse(BaseModel):
    job_id: str
    operation_id: str
    workspace_id: str
    high_asset_id: str
    low_asset_id: str
    status: str
    message: str
    reused: bool = False


def _resolve_workspace_mesh(
    db: DatabaseManager,
    workspace_id: str,
    asset_id: str,
    role_label: str,
) -> tuple[Any, Path]:
    ws = db.get_workspace(workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    assets = {a.asset_id: a for a in db.list_workspace_assets(workspace_id)}
    asset = assets.get(asset_id) or db.get_asset(asset_id)
    if not asset or asset.workspace_id != workspace_id:
        raise HTTPException(status_code=404, detail=f"{role_label} asset not found in workspace")
    if asset.file_type != "mesh" or not asset.is_retained or asset.status not in (None, "available"):
        raise HTTPException(status_code=400, detail=f"{role_label} asset is not an available persisted mesh")
    if (asset.asset_type or "") == "collision_glb" or (asset.operation_type or "").lower() == "collision":
        raise HTTPException(status_code=400, detail="Collision hulls cannot be used for texture baking")

    ws_mgr = get_workspace_storage_manager()
    ws_dir = ws_mgr.get_workspace_dir(workspace_id)
    mesh_path: Optional[Path] = None
    if asset.relative_path:
        try:
            cand = resolve_workspace_asset_path(workspace_id, asset.relative_path, strict=True)
            if cand.is_file() and cand.is_relative_to(ws_dir):
                mesh_path = cand
        except Exception:
            try:
                cand = ws_mgr.resolve_workspace_path(workspace_id, asset.relative_path, strict=True)
                if cand.is_file() and cand.is_relative_to(ws_dir):
                    mesh_path = cand
            except Exception:
                mesh_path = None
    if mesh_path is None or not mesh_path.is_file():
        raise HTTPException(status_code=404, detail=f"{role_label} mesh file is missing on disk")
    return asset, mesh_path


@router.get("/profiles", summary="Get texture bake presets, parameter bounds, and Blender readiness")
async def get_bake_profiles(_: bool = Depends(verify_api_key)):
    blender_ok, runtime = is_blender_bake_available()
    return {
        "model_id": "blender_bake",
        "blender_available": blender_ok,
        "blender_runtime": runtime,
        "supported_formats": ["glb", "gltf", "obj", "ply"],
        "presets": list(BAKE_QUALITY_PRESETS.values()),
        "resolutions": list(VALID_RESOLUTIONS),
        "normal_conventions": [
            {"id": "opengl", "label": "OpenGL (+Y)", "engines": "glTF / Godot / Unity / Blender"},
            {"id": "directx", "label": "DirectX (-Y)", "engines": "Unreal Engine 5"},
        ],
        "bit_depths": list(VALID_BIT_DEPTHS),
        "schema": {
            "cage_extrusion": {"min": 0.001, "max": 0.25, "step": 0.005, "default": 0.02, "unit": "bbox_ratio"},
            "max_ray_distance": {"min": 0.005, "max": 0.5, "step": 0.005, "default": 0.08, "unit": "bbox_ratio"},
            "ao_samples": {"min": 8, "max": 128, "step": 8, "default": 32},
            "normal_samples": {"min": 1, "max": 16, "step": 1, "default": 4},
            "ao_distance": {"min": 0.02, "max": 2.0, "step": 0.05, "default": 0.25, "unit": "bbox_ratio"},
            "curvature_contrast": {"min": 0.5, "max": 4.0, "step": 0.1, "default": 1.5},
            "margin_px": {"min": 2, "max": 64, "step": 2, "default": 16, "unit": "px"},
        },
    }


@router.get(
    "/workspace/{workspace_id}/candidates",
    summary="List persisted visual workspace meshes eligible as high-poly source or low-poly bake targets",
)
async def list_bake_candidates(
    workspace_id: str,
    _: bool = Depends(verify_api_key),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", workspace_id):
        raise HTTPException(status_code=422, detail="Invalid workspace_id")

    with closing(DatabaseManager()) as db:
        ws = db.get_workspace(workspace_id)
        if not ws:
            raise HTTPException(status_code=404, detail="Workspace not found")
        assets = db.list_workspace_assets(workspace_id)

    ws_mgr = get_workspace_storage_manager()
    ws_dir = ws_mgr.get_workspace_dir(workspace_id)
    items = []
    for asset in assets:
        if asset.file_type != "mesh" or not asset.is_retained or asset.status not in (None, "available"):
            continue
        atype = (asset.asset_type or "").lower()
        optype = (asset.operation_type or "").lower()
        if atype in ("collision_glb", "baked_glb") or optype in ("collision", "bake", "mesh_bake"):
            continue
        if not asset.relative_path:
            continue
        try:
            p = ws_mgr.resolve_workspace_path(workspace_id, asset.relative_path, strict=True)
            if not p.is_file() or not p.is_relative_to(ws_dir):
                continue
        except Exception:
            continue

        tri_count = None
        has_uv = None
        try:
            from services.bake_service import _inspect_mesh_summary

            summary = _inspect_mesh_summary(p)
            tri_count = summary["faces"]
            has_uv = summary["has_uv"]
        except Exception:
            pass

        items.append({
            "asset_id": asset.asset_id,
            "filename": asset.original_filename or p.name,
            "relative_path": asset.relative_path,
            "operation_type": asset.operation_type,
            "asset_type": asset.asset_type,
            "source_asset_id": asset.source_asset_id,
            "byte_size": int(asset.byte_size or 0),
            "faces": tri_count,
            "has_uv": has_uv,
            "thumbnail_url": f"/api/v1/system/jobs/{asset.asset_id}/thumbnail",
        })

    return {
        "workspace_id": workspace_id,
        "active_mesh_asset_id": ws.active_mesh_asset_id,
        "candidates": items,
    }


@router.get("/capability", summary="Inspect high/low mesh pair UV0 readiness and spatial overlap")
async def check_bake_capability(
    workspace_id: str = Query(..., min_length=1, max_length=128),
    low_asset_id: str = Query(..., min_length=1, max_length=128),
    high_asset_id: Optional[str] = Query(None),
    _: bool = Depends(verify_api_key),
):
    for val in (workspace_id, low_asset_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", val):
            raise HTTPException(status_code=422, detail="Invalid identifier")
    if high_asset_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", high_asset_id):
        raise HTTPException(status_code=422, detail="Invalid high_asset_id")

    with closing(DatabaseManager()) as db:
        _, low_path = _resolve_workspace_mesh(db, workspace_id, low_asset_id, "Low-poly target")
        high_path = None
        if high_asset_id:
            _, high_path = _resolve_workspace_mesh(db, workspace_id, high_asset_id, "High-poly source")

    try:
        cap = inspect_bake_capability(low_path, high_path)
        return {
            "workspace_id": workspace_id,
            "low_asset_id": low_asset_id,
            "high_asset_id": high_asset_id,
            **cap,
        }
    except BakePreflightError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get(
    "/workspace/{workspace_id}/assets/{low_asset_id}",
    summary="List persisted bake operations, QA metrics, baked GLB and PNG maps for a low-poly target mesh",
)
async def get_workspace_asset_bakes(
    workspace_id: str,
    low_asset_id: str,
    _: bool = Depends(verify_api_key),
):
    for val in (workspace_id, low_asset_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", val):
            raise HTTPException(status_code=422, detail="Invalid identifier")

    with closing(DatabaseManager()) as db:
        ws = db.get_workspace(workspace_id)
        if not ws:
            raise HTTPException(status_code=404, detail="Workspace not found")

        assets_by_id = {a.asset_id: a for a in db.list_workspace_assets(workspace_id)}
        if low_asset_id not in assets_by_id:
            raise HTTPException(status_code=404, detail="Target asset not found in workspace")

        ws_mgr = get_workspace_storage_manager()
        ws_dir = ws_mgr.get_workspace_dir(workspace_id)

        bake_ops = []
        for op in sorted(db.list_workspace_operations(workspace_id), key=lambda o: o.created_at or 0, reverse=True):
            if op.operation_type not in {"bake", "mesh_bake"}:
                continue
            snap = json.loads(op.settings_snapshot or "{}")
            if op.input_asset_id != low_asset_id and snap.get("low_asset_id") != low_asset_id:
                continue

            res = json.loads(op.result_json or "{}")
            err = json.loads(op.error_json or "{}") if op.error_json else None

            artifact = None
            map_urls: Dict[str, str] = {}
            cand_asset_id = res.get("asset_id")
            if cand_asset_id and cand_asset_id in assets_by_id:
                c_asset = assets_by_id[cand_asset_id]
                if c_asset.is_retained and c_asset.status in (None, "available") and c_asset.relative_path:
                    try:
                        resolved_path = ws_mgr.resolve_workspace_path(workspace_id, c_asset.relative_path, strict=True)
                        if resolved_path.is_file() and resolved_path.is_relative_to(ws_dir):
                            for map_key in (res.get("maps") or {}):
                                if map_key in _VALID_MAP_NAMES:
                                    map_urls[map_key] = f"/api/v1/bake/workspace/{workspace_id}/operations/{op.operation_id}/map/{map_key}"
                            thumb_url = (
                                f"/api/v1/bake/workspace/{workspace_id}/operations/{op.operation_id}/map/thumb"
                                if res.get("relative_thumb_path")
                                else None
                            )
                            artifact = {
                                "asset_id": c_asset.asset_id,
                                "filename": c_asset.original_filename or Path(c_asset.relative_path).name,
                                "version": res.get("version"),
                                "relative_path": c_asset.relative_path,
                                "format": "glb",
                                "byte_size": int(c_asset.byte_size or 0),
                                "sha256": c_asset.sha256,
                                "download_url": f"/api/v1/system/jobs/{c_asset.asset_id}/download",
                                "thumbnail_url": thumb_url,
                                "map_urls": map_urls,
                            }
                    except Exception:
                        artifact = None

            bake_ops.append({
                "operation_id": op.operation_id,
                "job_id": snap.get("job_id"),
                "workspace_id": op.workspace_id,
                "high_asset_id": res.get("high_asset_id") or snap.get("high_asset_id"),
                "low_asset_id": res.get("low_asset_id") or op.input_asset_id,
                "execution_status": str(op.execution_status.value if hasattr(op.execution_status, "value") else op.execution_status),
                "persistence_status": str(op.persistence_status.value if hasattr(op.persistence_status, "value") else op.persistence_status),
                "progress": float(op.progress or 0.0),
                "settings": res.get("settings") or snap.get("parameters") or {},
                "qa": res.get("qa") or {},
                "qa_status": res.get("qa_status"),
                "warnings": res.get("warnings") or [],
                "artifact": artifact,
                "error": err,
                "created_at": op.created_at.isoformat() if op.created_at else None,
                "completed_at": op.completed_at.isoformat() if op.completed_at else None,
            })

        return {
            "workspace_id": workspace_id,
            "low_asset_id": low_asset_id,
            "operations": bake_ops,
        }


@router.get(
    "/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}",
    summary="Serve an individual baked PNG texture map or thumbnail from bake/vNNN/",
)
async def download_baked_map_png(
    workspace_id: str,
    operation_id: str,
    map_name: str,
    _: bool = Depends(verify_api_key),
):
    for val in (workspace_id, operation_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", val):
            raise HTTPException(status_code=422, detail="Invalid identifier")
    clean_map = map_name.strip().lower()
    if clean_map not in _VALID_MAP_NAMES:
        raise HTTPException(status_code=404, detail="Unknown baked map channel")

    with closing(DatabaseManager()) as db:
        op = db.get_operation(operation_id)
        if not op or op.workspace_id != workspace_id or op.operation_type not in {"bake", "mesh_bake"}:
            raise HTTPException(status_code=404, detail="Bake operation not found")
        res = json.loads(op.result_json or "{}")

    rel_path = res.get("relative_thumb_path") if clean_map == "thumb" else (res.get("maps") or {}).get(clean_map)
    if not rel_path:
        raise HTTPException(status_code=404, detail=f"Baked map '{clean_map}' was not generated for this operation")

    ws_mgr = get_workspace_storage_manager()
    ws_dir = ws_mgr.get_workspace_dir(workspace_id)
    try:
        target = ws_mgr.resolve_workspace_path(workspace_id, str(rel_path), strict=True)
        if not target.is_file() or not target.is_relative_to(ws_dir):
            raise HTTPException(status_code=404, detail="Baked texture file missing")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid texture path") from exc

    return FileResponse(
        path=str(target),
        filename=f"{workspace_id}_{clean_map}.png",
        media_type="image/png",
    )


@router.post("", response_model=MeshBakeResponse, summary="Submit high-to-low Cycles texture baking job")
async def submit_mesh_bake(
    request: MeshBakeRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    _: bool = Depends(verify_api_key),
):
    try:
        blender_ok, runtime_msg = is_blender_bake_available()
        if not blender_ok:
            raise HTTPException(status_code=503, detail=runtime_msg)

        try:
            params = normalize_bake_params(request.model_dump())
        except BakePreflightError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        with closing(DatabaseManager()) as db:
            high_asset, high_path = _resolve_workspace_mesh(
                db, request.workspace_id, request.high_asset_id, "High-poly source"
            )
            low_asset, low_path = _resolve_workspace_mesh(
                db, request.workspace_id, request.low_asset_id, "Low-poly target"
            )

            cap = inspect_bake_capability(low_path, high_path)
            if not cap["ready"]:
                raise HTTPException(
                    status_code=422,
                    detail=cap.get("blocking_reason") or "Mesh pair failed bake capability preflight",
                )

            if not scheduler.validate_model_preference("blender_bake", "mesh_bake"):
                raise HTTPException(
                    status_code=503,
                    detail="Bake worker 'blender_bake' is not registered in scheduler.",
                )

            high_sha = compute_file_sha256(high_path)
            low_sha = compute_file_sha256(low_path)
            op_settings = {
                "method": "blender_bake",
                "high_asset_id": high_asset.asset_id,
                "low_asset_id": low_asset.asset_id,
                "high_sha256": high_sha,
                "low_sha256": low_sha,
                "parameters": params,
            }
            try:
                op_row, is_new = db.enqueue_operation(
                    operation_id=generate_operation_id(),
                    workspace_id=request.workspace_id,
                    operation_type="bake",
                    input_asset_id=low_asset.asset_id,
                    parent_operation_id=request.parent_operation_id or low_asset.operation_id,
                    settings=op_settings,
                    regenerate=bool(request.regenerate or request.parent_operation_id),
                )
            except RuntimeError as queue_err:
                raise HTTPException(status_code=429, detail=str(queue_err))

            if not is_new:
                existing_settings = json.loads(op_row.settings_snapshot or "{}")
                existing_job_id = existing_settings.get("job_id")
                if existing_job_id:
                    return MeshBakeResponse(
                        job_id=existing_job_id,
                        operation_id=op_row.operation_id,
                        workspace_id=request.workspace_id,
                        high_asset_id=high_asset.asset_id,
                        low_asset_id=low_asset.asset_id,
                        status=str(
                            op_row.execution_status.value
                            if hasattr(op_row.execution_status, "value")
                            else op_row.execution_status or "queued"
                        ),
                        message="Reusing matching active texture bake operation",
                        reused=True,
                    )

        job_inputs = {
            "high_mesh_path": str(high_path),
            "low_mesh_path": str(low_path),
            "mesh_path": str(low_path),
            "workspace_id": request.workspace_id,
            "high_asset_id": high_asset.asset_id,
            "low_asset_id": low_asset.asset_id,
            "operation_id": op_row.operation_id,
            "bake_parameters": params,
        }
        try:
            job_id = await scheduler.schedule_job(
                JobRequest(
                    feature="mesh_bake",
                    inputs=job_inputs,
                    model_preference="blender_bake",
                    priority=1,
                    timeout_seconds=BAKE_TIMEOUT_SECONDS + 60,
                    metadata={
                        "postprocess_mode": "none",
                        "enable_postprocess": False,
                        "feature_type": "mesh_bake",
                        "workspace_id": request.workspace_id,
                        "high_asset_id": high_asset.asset_id,
                        "low_asset_id": low_asset.asset_id,
                        "high_sha256": high_sha,
                        "low_sha256": low_sha,
                        "operation_id": op_row.operation_id,
                        "route_path": f"/workspace/bake/{request.workspace_id}",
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

        return MeshBakeResponse(
            job_id=job_id,
            operation_id=op_row.operation_id,
            workspace_id=request.workspace_id,
            high_asset_id=high_asset.asset_id,
            low_asset_id=low_asset.asset_id,
            status="queued",
            message="High-to-low Cycles texture bake queued",
            reused=False,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to submit bake request")
        raise HTTPException(status_code=500, detail=sanitize_error_message(str(exc)))

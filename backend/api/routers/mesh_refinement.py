"""Mesh refinement API endpoints (/api/v1/refine)."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from api.dependencies import (
    get_file_store,
    get_scheduler,
    sanitize_error_message,
    validate_router_model_parameters,
    verify_api_key,
)
from api.routers.mesh_generation import process_file_input
from core.file_store import FileStore
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import ExecutionStatus, generate_operation_id
from core.scheduler.job_queue import JobRequest
from core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.file_utils import get_storage_base_dir

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/refine", tags=["refinement"])

_ALLOWED_MESH_EXTS = {".glb", ".gltf", ".obj", ".ply", ".stl", ".fbx"}
_ALLOWED_OUTPUT_FORMATS = {"glb", "obj"}
_ALLOWED_RESOLUTIONS = {512, 1024, 1536}
_RESERVED_KEYS = frozenset({"mesh_path", "image_path", "workspace_id", "operation_id", "operation_type", "model_preference"})


class MeshRefinementRequest(BaseModel):
    """Request payload for image-conditioned 3D mesh refinement."""

    mesh_path: Optional[str] = None
    mesh_base64: Optional[str] = None
    mesh_file_id: Optional[str] = None
    image_path: Optional[str] = None
    image_base64: Optional[str] = None
    image_file_id: Optional[str] = None

    resolution: Optional[int] = 1024
    num_inference_steps: Optional[int] = Field(25, ge=1, le=100)
    seed: Optional[int] = Field(None, ge=0)
    remove_background: Optional[bool] = None
    sequential_cpu_offload: Optional[bool] = None
    preserve_transform: Optional[bool] = None
    output_format: str = "glb"
    model_preference: Optional[str] = None
    model_parameters: Optional[Dict[str, Any]] = None
    workspace_id: Optional[str] = None
    parent_operation_id: Optional[str] = None

    @field_validator("output_format")
    @classmethod
    def _val_fmt(cls, v: str) -> str:
        norm = v.strip().lower().lstrip(".")
        if norm not in _ALLOWED_OUTPUT_FORMATS:
            raise ValueError(f"Output format must be one of: {sorted(_ALLOWED_OUTPUT_FORMATS)}")
        return norm

    @field_validator("resolution")
    @classmethod
    def _val_res(cls, v: Optional[int]) -> Optional[int]:
        if v is not None and v not in _ALLOWED_RESOLUTIONS:
            raise ValueError(f"Resolution must be one of: {sorted(_ALLOWED_RESOLUTIONS)}")
        return v

    @model_validator(mode="after")
    def _val_inputs(self) -> "MeshRefinementRequest":
        meshes = sum(bool(x) for x in (self.mesh_path, self.mesh_base64, self.mesh_file_id))
        images = sum(bool(x) for x in (self.image_path, self.image_base64, self.image_file_id))
        if (meshes == 0 and not self.workspace_id) or meshes > 1:
            raise ValueError("Provide exactly one of mesh_path, mesh_base64, mesh_file_id, or a workspace_id.")
        if images != 1:
            raise ValueError("Provide exactly one of image_path, image_base64, or image_file_id.")
        return self

    model_config = ConfigDict(protected_namespaces=("settings_",))


class MeshRefinementResponse(BaseModel):
    job_id: str
    status: str
    message: str
    workspace_id: Optional[str] = None
    operation_id: Optional[str] = None
    route_path: Optional[str] = None


@router.get("/supported-formats")
async def get_supported_formats():
    return {
        "input_formats": {"mesh": ["glb", "obj", "ply", "stl", "fbx", "gltf"], "image": ["png", "jpg", "jpeg", "webp"]},
        "output_formats": ["glb", "obj"],
        "resolutions": [512, 1024, 1536],
    }


@router.get("/available-models")
async def get_available_models(scheduler: MultiprocessModelScheduler = Depends(get_scheduler)):
    available = scheduler.get_available_models("mesh_refinement").get("mesh_refinement", [])
    return {
        "available_models": available,
        "models_details": {m: {"description": "Image-conditioned 3D mesh refinement model"} for m in available},
    }


@router.post("", response_model=MeshRefinementResponse)
async def refine_mesh(
    request: MeshRefinementRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """Schedule an image-conditioned geometry refinement job."""
    tracked_temp_dirs: List[str] = []
    try:
        available = scheduler.get_available_models("mesh_refinement").get("mesh_refinement", [])
        model_pref = request.model_preference or (available[0] if available else None)
        if not model_pref:
            raise HTTPException(status_code=422, detail="No mesh-refinement model is enabled in models.yaml.")
        if not scheduler.validate_model_preference(model_pref, "mesh_refinement"):
            raise HTTPException(status_code=400, detail=f"Model '{model_pref}' is not available for 'mesh_refinement'. Available: {available}")

        db = DatabaseManager()
        try:
            ws_id, input_asset = request.workspace_id, None
            if request.mesh_file_id and (input_asset := db.get_asset(request.mesh_file_id)):
                if ws_id and input_asset.workspace_id != ws_id:
                    raise HTTPException(status_code=400, detail="Input mesh belongs to a different workspace")
                if input_asset.file_type != "mesh":
                    raise HTTPException(status_code=400, detail="Prerequisite failed: Input asset must be a mesh file")
                ws_id = ws_id or input_asset.workspace_id
            if request.image_file_id and (img := db.get_asset(request.image_file_id)) and img.file_type not in {"image", "texture"}:
                raise HTTPException(status_code=400, detail="Prerequisite failed: Input image asset must be an image")
            if ws_id and db.get_workspace(ws_id) is None:
                raise HTTPException(status_code=404, detail="Workspace not found")

            image_path = await process_file_input(
                file_path=request.image_path, base64_data=request.image_base64, file_id=request.image_file_id,
                input_type="image", file_store=file_store, tracked_temp_dirs=tracked_temp_dirs,
            )
            mesh_path: Optional[str] = None
            if request.mesh_path or request.mesh_base64 or request.mesh_file_id:
                mesh_path = await process_file_input(
                    file_path=request.mesh_path, base64_data=request.mesh_base64, file_id=request.mesh_file_id,
                    input_type="mesh", file_store=file_store, tracked_temp_dirs=tracked_temp_dirs,
                )
            elif ws_id and (ws := db.get_workspace(ws_id)) and ws.active_mesh_asset_id:
                if (active := db.get_asset(ws.active_mesh_asset_id)) and active.relative_path:
                    input_asset = active
                    base = get_storage_base_dir().resolve()
                    cand = (base / ws.workspace_id / active.relative_path).resolve()
                    if cand.is_file() and cand.is_relative_to(base):
                        mesh_path = str(cand)

            if not mesh_path or not Path(mesh_path).is_file():
                raise HTTPException(status_code=400, detail="Mesh path, mesh_file_id, or active workspace mesh is required")
            if Path(mesh_path).suffix.lower() not in _ALLOWED_MESH_EXTS:
                raise HTTPException(status_code=400, detail=f"Unsupported mesh format {Path(mesh_path).suffix.lower()}")

            extra = {k: v for k, v in (request.model_parameters or {}).items() if k not in _RESERVED_KEYS}
            extra = validate_router_model_parameters("mesh_refinement", model_pref, extra, scheduler)
            settings: Dict[str, Any] = {"model_preference": model_pref, "output_format": request.output_format, **extra}
            for k in ("resolution", "num_inference_steps", "seed", "remove_background", "sequential_cpu_offload", "preserve_transform"):
                if getattr(request, k) is not None:
                    settings.setdefault(k, getattr(request, k))
            try:
                settings["output_format"] = MeshRefinementRequest._val_fmt(str(settings["output_format"]))
                if settings.get("resolution") is not None:
                    settings["resolution"] = MeshRefinementRequest._val_res(int(settings["resolution"]))
                if settings.get("num_inference_steps") is not None and not (1 <= int(settings["num_inference_steps"]) <= 100):
                    raise ValueError("num_inference_steps must be between 1 and 100")
                if settings.get("seed") is not None and int(settings["seed"]) < 0:
                    raise ValueError("seed must be >= 0")
            except (TypeError, ValueError) as val_exc:
                raise HTTPException(status_code=422, detail=str(val_exc))

            op_id: Optional[str] = None
            if ws_id:
                input_asset = input_asset or db.resolve_workspace_input_asset(ws_id, request.mesh_file_id)
                op_row, _ = db.enqueue_operation(
                    operation_id=generate_operation_id(), workspace_id=ws_id, operation_type="refine",
                    input_asset_id=input_asset.asset_id if input_asset else None,
                    parent_operation_id=request.parent_operation_id or (input_asset.operation_id if input_asset else None),
                    settings=settings,
                )
                op_id = op_row.operation_id
        finally:
            db.close()

        job_inputs = {**settings, "mesh_path": mesh_path, "image_path": image_path, "workspace_id": ws_id, "operation_id": op_id, "parent_operation_id": request.parent_operation_id}
        try:
            job_id = await scheduler.schedule_job(JobRequest(
                feature="mesh_refinement", inputs=job_inputs, model_preference=model_pref, priority=1,
                metadata={"feature_type": "mesh_refinement", "workspace_id": ws_id, "operation_id": op_id, "temp_input_dirs": list(tracked_temp_dirs)},
                user_id=None,
            ))
        except Exception as sched_exc:
            if op_id:
                fail_db = DatabaseManager()
                try:
                    fail_db.update_operation_execution_status(op_id, ExecutionStatus.FAILED.value, error=sanitize_error_message(str(sched_exc)))
                finally:
                    fail_db.close()
            raise

        return MeshRefinementResponse(
            job_id=job_id, status="queued", message="Mesh refinement job queued successfully",
            workspace_id=ws_id, operation_id=op_id, route_path=f"/workspace/refine/{ws_id}" if ws_id else None,
        )
    except Exception as exc:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        if isinstance(exc, HTTPException):
            raise
        logger.error("Error scheduling mesh refinement job: %s", exc)
        raise HTTPException(status_code=500, detail=sanitize_error_message(f"Failed to schedule refinement job: {exc}"))

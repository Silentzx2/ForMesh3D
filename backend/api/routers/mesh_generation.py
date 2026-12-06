"""
Mesh generation API endpoints.

Provides endpoints for Image → 3D generation plus text-guided mesh painting. Enhanced to support file uploads, base64 encoding, and proper
result downloading.
"""

import asyncio
import json
import logging
import shutil
import tempfile
import time
from pathlib import Path
from uuid import uuid4
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from api.dependencies import get_current_settings, get_file_store, get_scheduler, sanitize_error_message, verify_api_key
from api.routers.file_upload import resolve_file_id_async
from api.utils.asset_name import resolve_asset_name
from core.file_store import FileStore
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import generate_operation_id, ExecutionStatus
from core.scheduler.job_queue import JobRequest
from core.config import validate_quality_tier
from core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.file_utils import (
    get_workspace_storage_manager,
    save_base64_file,
    save_upload_file,
    SUPPORTED_MESH_FORMATS,
)

logger = logging.getLogger(__name__)

# Mesh format extensions (without leading dot) derived from the manifest-supported
# list in core.utils.file_utils.SUPPORTED_MESH_FORMATS. Used by request validators
# instead of hardcoding a single format like "glb".
MESH_FORMAT_EXTS = {ext.lstrip(".") for ext in SUPPORTED_MESH_FORMATS}

router = APIRouter(tags=["generation", "texture"])


def _validate_regeneration_parent(
    db,
    parent_operation_id: Optional[str],
    workspace_id: str,
    operation_type: str,
    input_asset_id: Optional[str],
    settings: Dict[str, Any],
) -> None:
    """Require regeneration to preserve the completed parent's workspace, input, and settings."""
    if not parent_operation_id:
        return
    parent = db.get_operation(parent_operation_id)
    if not parent:
        raise HTTPException(status_code=404, detail="Parent operation not found")
    if parent.workspace_id != workspace_id:
        raise HTTPException(status_code=409, detail="Parent operation belongs to a different workspace")
    parent_status = getattr(parent.execution_status, "value", parent.execution_status)
    if parent_status != "completed":
        raise HTTPException(status_code=409, detail="Only completed operations can be regenerated")
    if parent.operation_type != operation_type:
        raise HTTPException(status_code=409, detail="Parent operation type does not match the regeneration request")
    if parent.input_asset_id != input_asset_id:
        raise HTTPException(status_code=409, detail="Regeneration must use the parent's original input asset")
    try:
        parent_settings = json.loads(parent.settings_snapshot) if parent.settings_snapshot else {}
    except (TypeError, ValueError):
        raise HTTPException(status_code=409, detail="Parent operation settings snapshot is invalid")
    if parent_settings != settings:
        raise HTTPException(status_code=409, detail="Regeneration settings must match the parent's original snapshot")

_TEXTURE_RESOLUTION_PRESETS = {"512": 512, "1K": 1024, "2K": 2048, "4K": 4096, "8K": 8192}
_SUPPORTED_TEXTURE_RESOLUTIONS = {512, 1024, 2048, 4096, 8192}


def _normalize_texture_resolution(value):
    """Accept user presets or numeric atlas sizes at the API boundary, rejecting unsupported values."""
    if value is None:
        return None
    if isinstance(value, str):
        normalized = value.strip().upper()
        if normalized in _TEXTURE_RESOLUTION_PRESETS:
            return _TEXTURE_RESOLUTION_PRESETS[normalized]
        if normalized.isdecimal():
            int_val = int(normalized)
            if int_val in _SUPPORTED_TEXTURE_RESOLUTIONS:
                return int_val
        raise ValueError(
            f"Unsupported texture resolution '{value}'. Supported values: 512, 1K (1024), 2K (2048), 4K (4096), 8K (8192)"
        )
    if isinstance(value, int):
        if value in _SUPPORTED_TEXTURE_RESOLUTIONS:
            return value
        raise ValueError(
            f"Unsupported texture resolution {value}. Supported values: 512, 1024 (1K), 2048 (2K), 4096 (4K), 8192 (8K)"
        )
    raise ValueError(
        f"Unsupported texture resolution type: {type(value).__name__}"
    )


def _resolve_target_polycount_precedence(
    top_level_target: Optional[int],
    nested_target: Optional[int],
    preset_target: Optional[int],
) -> Optional[int]:
    """Resolve a generation budget without allowing a default 0 to mask explicit API or preset input.
    Explicit positive values (> 0) or explicit native sentinel (-1) take highest precedence.
    """
    if top_level_target is not None and (top_level_target > 0 or top_level_target == -1):
        return top_level_target
    if nested_target is not None and (nested_target > 0 or nested_target == -1):
        return nested_target
    return preset_target


def _resolve_preset_option(
    explicit: Any,
    preset: Dict[str, Any],
    preset_key: str,
    default: Any,
) -> Any:
    """Resolve one production option: explicit request value > intent preset > backend default.

    `explicit` is None when the caller omitted the field. That tri-state contract is
    what lets an intent preset supply its own default without an unset UI value
    silently overriding it, while an explicit request value always wins.
    """
    if explicit is not None:
        return explicit
    if preset_key in preset:
        return preset[preset_key]
    return default


def _clean_paint_parameters(parameters: Optional[dict]) -> Dict[str, Any]:
    """Keep direct paint jobs from re-triggering centralized texture generation."""
    obsolete = {
        "texture_enabled", "generate_texture", "generateTexture", "auto_paint",
        "texture_resolution", "texture_resolution_preset",
        "enable_realesrgan", "enableRealESRGAN", "realeg",
    }
    return {
        key: value for key, value in (parameters or {}).items()
        if value is not None and key not in obsolete
    }




def validate_model_preference(
    model_preference: str, feature: str, scheduler: MultiprocessModelScheduler
) -> None:
    """
    Validate that the model preference is available for the given feature.

    Args:
        model_preference: The preferred model ID
        feature: The feature type for the job
        scheduler: The model scheduler instance

    Raises:
        HTTPException: If the model preference is invalid
    """
    if not scheduler.validate_model_preference(model_preference, feature):
        available_models = scheduler.get_available_models(feature)
        feature_models = available_models.get(feature, [])

        if not feature_models:
            raise HTTPException(
                status_code=400,
                detail=f"No models available for feature '{feature}'. Please check if models are registered.",
            )

        raise HTTPException(
            status_code=400,
            detail=f"Model '{model_preference}' is not available for feature '{feature}'. "
            f"Available models: {feature_models}",
        )


def _is_explicit_model_preference(model_preference: Optional[str]) -> bool:
    return bool(
        model_preference
        and str(model_preference).strip().lower() not in {"auto", "default", "none"}
    )


def _create_workspace_texture_operation(
    workspace_id: Optional[str],
    mesh_file_id: Optional[str],
    settings: Dict[str, Any],
) -> tuple[Optional[str], Optional[str]]:
    """Create a durable operation record when mesh painting targets a workspace."""
    from core.scheduler.database_manager import DatabaseManager

    db = DatabaseManager()
    input_asset = db.get_asset(mesh_file_id) if mesh_file_id else None
    target_workspace_id = workspace_id or (input_asset.workspace_id if input_asset else None)
    if not target_workspace_id:
        return None, None
    if input_asset and input_asset.workspace_id != target_workspace_id:
        raise HTTPException(status_code=400, detail="Input mesh belongs to a different workspace")
    if db.get_workspace(target_workspace_id) is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    if not input_asset:
        input_asset = db.resolve_workspace_input_asset(target_workspace_id)

    operation_id = generate_operation_id()
    db.enqueue_operation(
        operation_id=operation_id,
        workspace_id=target_workspace_id,
        operation_type="texture",
        input_asset_id=input_asset.asset_id if input_asset else None,
        parent_operation_id=input_asset.operation_id if input_asset else None,
        settings=settings,
    )
    return target_workspace_id, operation_id


# Enhanced Request models with file upload support
class TextMeshPaintingRequest(BaseModel):
    """Request for text-based mesh painting"""

    text_prompt: str = Field(..., description="Text description for painting")
    mesh_path: Optional[str] = Field(
        None, description="Path to the input mesh file (for local files)"
    )
    mesh_base64: Optional[str] = Field(None, description="Base64 encoded mesh data")
    mesh_file_id: Optional[str] = Field(
        None, description="File ID from upload endpoint"
    )
    workspace_id: Optional[str] = Field(None, description="Target workspace for the retained texture result")
    seed: Optional[int] = Field(None, ge=0, description="Random seed for reproducibility")
    texture_resolution: int = Field(
        1024, description="Texture resolution"
    )
    output_format: str = Field("glb", description="Output mesh format")
    quality_mode: Optional[str] = Field("high", description="Target quality budget")
    target_polycount: Optional[int] = Field(None, description="Target triangle budget")
    native_target_polycount: Optional[int] = Field(None, description="Direct model-native polycount target budget")
    intent: Optional[str] = Field(None, description="Intent preset: 'game_ready', 'cinematic', etc.")
    model_preference: Optional[str] = Field(
        None,
        description="Image-mesh-painting model preference. Resolved from registered models if omitted.",
    )
    model_parameters: Optional[dict] = Field(
        None,
        description="Model-specific parameters (query /system/models/{model_id}/parameters for schema)"
    )
    physics_enabled: bool = Field(False, description="Request physics-ready post-processing for this generated asset")
    physics_config: Optional[dict] = Field(None, description="Provider-neutral physics controller values")
    topology_mode: Optional[str] = Field("triangle", description="Topology mode: 'triangle' or 'quad'")
    quad_topology: bool = Field(False, description="Request quad-dominant topology")
    mask_path: Optional[str] = Field(None, description="Path to optional spot retexture UV mask image")
    mask_base64: Optional[str] = Field(None, description="Base64 encoded spot retexture UV mask image")
    mask_file_id: Optional[str] = Field(None, description="File ID for spot retexture UV mask image")
    postprocess_mode: Optional[str] = Field("manual_mesh_tool", description="Postprocessing mode: 'manual_mesh_tool' bypasses raw decimation/remeshing pipeline")
    enable_postprocess: bool = Field(False, description="Run production postprocessing pipeline after mesh generation. If False, postprocessing is bypassed.")
    mesh_style: str = Field("auto", deprecated=True, description="Deprecated mesh style hint. Does not override locked adapter inference profiles.")
    requested_quality: Optional[str] = Field(None, deprecated=True, description="Deprecated requested quality tier. Does not override locked adapter inference profiles.")
    object_type: str = Field("general", deprecated=True, description="Deprecated object type. Does not override locked adapter inference profiles.")
    symmetry: str = Field("none", deprecated=True, description="Deprecated symmetry setting. Does not override locked adapter inference profiles.")

    @field_validator("mesh_style")
    @classmethod
    def validate_mesh_style(cls, v):
        if not v:
            return "auto"
        v_str = str(v).strip().lower()
        if v_str not in ("clean", "detailed", "auto"):
            raise ValueError(f"Invalid mesh_style '{v}'. Must be one of: 'clean', 'detailed', 'auto'")
        return v_str

    @field_validator("requested_quality")
    @classmethod
    def validate_requested_quality(cls, v):
        return validate_quality_tier(v)

    @field_validator("object_type")
    @classmethod
    def validate_object_type(cls, v):
        if not v:
            return "general"
        v_str = str(v).strip().lower()
        if v_str not in ("mechanical", "organic", "character", "general"):
            raise ValueError(f"Invalid object_type '{v}'. Must be one of: 'mechanical', 'organic', 'character', 'general'")
        return v_str

    @field_validator("symmetry")
    @classmethod
    def validate_symmetry(cls, v):
        if not v:
            return "none"
        v_str = str(v).strip().lower()
        if v_str not in ("bilateral", "radial", "none"):
            raise ValueError(f"Invalid symmetry '{v}'. Must be one of: 'bilateral', 'radial', 'none'")
        return v_str

    @field_validator("texture_resolution", mode="before")
    @classmethod
    def normalize_texture_resolution(cls, value):
        return _normalize_texture_resolution(value)

    @field_validator("output_format")
    @classmethod
    def validate_output_format(cls, v):
        allowed_formats = sorted(MESH_FORMAT_EXTS)
        if v not in allowed_formats:
            raise ValueError(f"Output format must be one of: {allowed_formats}")
        return v

    @model_validator(mode="after")
    def validate_inputs(self):
        inputs_provided = sum(
            bool(x) for x in [self.mesh_path, self.mesh_base64, self.mesh_file_id]
        )

        if inputs_provided == 0:
            raise ValueError(
                "One of mesh_path, mesh_base64, or mesh_file_id must be provided"
            )
        if inputs_provided > 1:
            raise ValueError(
                "Only one of mesh_path, mesh_base64, or mesh_file_id should be provided"
            )
        return self

    model_config = ConfigDict(protected_namespaces=("settings_",))


class ImageTo3DRequest(BaseModel):
    """Request for image-to-mesh generation"""

    image_path: Optional[str] = Field(
        None, description="Path to the input image (for local files)"
    )
    image_base64: Optional[str] = Field(None, description="Base64 encoded image data")
    image_file_id: Optional[str] = Field(
        None, description="File ID from upload endpoint"
    )
    texture_image_path: Optional[str] = Field(None, description="Optional separate texture reference image path")
    texture_image_base64: Optional[str] = Field(None, description="Optional separate texture reference image data")
    texture_image_file_id: Optional[str] = Field(None, description="Optional separate texture reference image upload ID")
    workspace_id: Optional[str] = Field(
        None, description="Optional target workspace ID. If omitted, will resolve from source asset or create a new workspace."
    )
    parent_operation_id: Optional[str] = Field(None, description="Completed operation to regenerate from")
    seed: Optional[int] = Field(None, ge=0, description="Random seed for reproducibility")
    texture_resolution: Optional[int] = Field(
        None, description="Optional texture-atlas preset or size; omitted values fall back to the intent preset"
    )
    bake_normal_maps: bool = Field(True, description="Bake high-to-low detail maps when supported")
    texture_enabled: Optional[bool] = None
    generate_texture: Optional[bool] = None
    texture_settings: Optional[dict] = Field(None, description="Model-specific texture settings passed to the adapter's texture pipeline")
    low_vram: Optional[bool] = Field(None, description="Enable low-VRAM execution mode (<= 15GB VRAM via sequential offload). Set False to run full 24GB in-memory pipeline.")
    output_format: str = Field("glb", description="Output mesh format")
    quality_mode: Optional[str] = Field("high", description="Target quality budget")
    target_polycount: Optional[int] = Field(None, description="Target triangle budget")
    native_target_polycount: Optional[int] = Field(None, description="Direct model-native polycount target budget")
    intent: Optional[str] = Field(None, description="Intent preset: 'game_ready', 'cinematic', etc.")
    model_preference: Optional[str] = Field(
        None, description="Explicit model override; intent presets choose a model when omitted"
    )
    auto_mode: Optional[bool] = Field(
        None,
        description="Enable smart model selection when model_preference is omitted; an explicit model_preference always takes precedence.",
    )
    input_prep: Optional[Dict[str, Any]] = Field(
        None,
        description="Optional input image preparation overrides (e.g. remove_background, tight_crop, margin, resize, upscale_small).",
    )
    preprocessing_artifact_id: Optional[str] = Field(None, description="Approved preprocessing artifact ID")
    preprocessing_review_override: bool = Field(False, description="Explicitly allow a flagged preprocessing preview after review")
    enhancement_enabled: bool = Field(False, description="Use the approved preprocessing artifact")
    enable_printability_check: Optional[bool] = Field(None, description="Run final printability QA; omitted values fall back to the intent preset")
    enable_auto_repair: Optional[bool] = Field(None, description="Allow the shared repair stage to mutate the mesh for printability; omitted values fall back to the intent preset")
    enable_auto_rig: Optional[bool] = Field(None, description="Run SkinTokens auto-rigging after production processing; omitted values fall back to the intent preset")
    auto_rig_mode: str = Field("full", description="Auto-rig mode: full, skeleton, or skin")
    generate_lod: Optional[bool] = Field(None, description="Build the LOD hierarchy; omitted values fall back to the intent preset")
    lod_preset: Optional[str] = Field(None, description="LOD ratio preset: 'mobile', 'low', 'medium', 'high' or 'cinematic'")
    lod_count: Optional[int] = Field(None, ge=0, le=4, description="Number of LOD levels to generate (0-4); 0 disables the LOD chain")
    model_parameters: Optional[dict] = Field(
        None,
        description="Model-specific parameters (query /system/models/{model_id}/parameters for schema)"
    )
    physics_enabled: Optional[bool] = Field(None, description="Request physics-ready post-processing; omitted values fall back to the intent preset")
    physics_config: Optional[dict] = Field(None, description="Provider-neutral physics controller values")
    topology_mode: Optional[str] = Field("triangle", description="Topology mode: 'triangle' or 'quad'")
    quad_topology: bool = Field(False, description="Request quad-dominant topology")
    enable_postprocess: bool = Field(False, description="Run production postprocessing pipeline after mesh generation. If False, postprocessing is bypassed.")
    candidate_count: int = Field(1, ge=1, le=4, description="Candidate variations to generate (1-4, default 1)")
    part_count_range: Optional[str] = Field(None, description="Target part count range for segmentation: '1', '3-6', '6-15', '15+'")
    rig_type: Optional[str] = Field(None, description="Rig type: 'none', 'generic', 'humanoid', 'quadruped', 'bird', 'insect', 'custom'")
    export_formats: Optional[List[str]] = Field(None, description="Export formats: 'glb', 'fbx', 'obj', 'stl', '3mf'")
    slicer_handoff: Optional[bool] = Field(None, description="Hand the print-ready mesh to a slicer (STL/3MF handoff); omitted values fall back to the intent preset")
    asset_name: Optional[str] = Field(None, description="Asset base stem name")
    image_name: Optional[str] = Field(None, description="Original image filename")
    mesh_style: str = Field("auto", deprecated=True, description="Deprecated mesh style hint. Does not override locked adapter inference profiles.")
    requested_quality: Optional[str] = Field(None, deprecated=True, description="Deprecated requested quality tier. Does not override locked adapter inference profiles.")
    object_type: str = Field("general", deprecated=True, description="Deprecated object type. Does not override locked adapter inference profiles.")
    symmetry: str = Field("none", deprecated=True, description="Deprecated symmetry setting. Does not override locked adapter inference profiles.")

    @field_validator("auto_rig_mode")
    @classmethod
    def validate_auto_rig_mode(cls, value):
        normalized = str(value or "full").strip().lower()
        if normalized not in {"full", "skeleton", "skin"}:
            raise ValueError("Invalid auto_rig_mode. Must be one of: 'full', 'skeleton', 'skin'")
        return normalized

    @field_validator("topology_mode")
    @classmethod
    def validate_topology_mode(cls, value):
        if value is None:
            return value
        normalized = str(value).strip().lower()
        if normalized not in {"triangle", "quad"}:
            raise ValueError("Invalid topology_mode. Must be one of: 'triangle', 'quad'")
        return normalized

    @field_validator("rig_type")
    @classmethod
    def validate_rig_type(cls, value):
        if value is None:
            return None
        normalized = str(value).strip().lower()
        if normalized not in {"none", "generic", "humanoid", "quadruped", "bird", "insect", "custom"}:
            raise ValueError("Invalid rig_type. Must be one of: 'none', 'generic', 'humanoid', 'quadruped', 'bird', 'insect', 'custom'")
        return normalized

    @field_validator("export_formats")
    @classmethod
    def validate_export_formats(cls, value):
        if value is None:
            return None
        allowed = {"glb", "fbx", "obj", "stl", "3mf"}
        for fmt in value:
            if fmt not in allowed:
                raise ValueError(f"Invalid export format '{fmt}'. Allowed: {sorted(allowed)}")
        return value

    @field_validator("lod_preset")
    @classmethod
    def validate_lod_preset(cls, value):
        if value is None:
            return value
        normalized = str(value).strip().lower()
        if normalized not in {"mobile", "low", "medium", "high", "cinematic"}:
            raise ValueError(
                "Invalid lod_preset. Must be one of: 'mobile', 'low', 'medium', 'high', 'cinematic'"
            )
        return normalized

    @field_validator("mesh_style")
    @classmethod
    def validate_mesh_style(cls, v):
        if not v:
            return "auto"
        v_str = str(v).strip().lower()
        if v_str not in ("clean", "detailed", "auto"):
            raise ValueError(f"Invalid mesh_style '{v}'. Must be one of: 'clean', 'detailed', 'auto'")
        return v_str

    @field_validator("requested_quality")
    @classmethod
    def validate_requested_quality(cls, v):
        return validate_quality_tier(v)

    @field_validator("object_type")
    @classmethod
    def validate_object_type(cls, v):
        if not v:
            return "general"
        v_str = str(v).strip().lower()
        if v_str not in ("mechanical", "organic", "character", "general"):
            raise ValueError(f"Invalid object_type '{v}'. Must be one of: 'mechanical', 'organic', 'character', 'general'")
        return v_str

    @field_validator("symmetry")
    @classmethod
    def validate_symmetry(cls, v):
        if not v:
            return "none"
        v_str = str(v).strip().lower()
        if v_str not in ("bilateral", "radial", "none"):
            raise ValueError(f"Invalid symmetry '{v}'. Must be one of: 'bilateral', 'radial', 'none'")
        return v_str

    @field_validator("texture_resolution", mode="before")
    @classmethod
    def normalize_texture_resolution(cls, value):
        return _normalize_texture_resolution(value)

    @field_validator("output_format")
    @classmethod
    def validate_output_format(cls, v):
        allowed_formats = sorted(MESH_FORMAT_EXTS)
        if v not in allowed_formats:
            raise ValueError(f"Output format must be one of: {allowed_formats}")
        return v

    @model_validator(mode="after")
    def validate_inputs(self):
        image_path = self.image_path
        image_base64 = self.image_base64
        image_file_id = self.image_file_id

        inputs_provided = sum(bool(x) for x in [image_path, image_base64, image_file_id])

        if inputs_provided == 0:
            raise ValueError(
                "One of image_path, image_base64, or image_file_id must be provided"
            )
        if inputs_provided > 1:
            raise ValueError(
                "Only one of image_path, image_base64, or image_file_id should be provided"
            )
        return self

    model_config = ConfigDict(protected_namespaces=("settings_",))


class ImageMeshPaintingRequest(BaseModel):
    """Request for image-based mesh painting"""

    image_path: Optional[str] = Field(None, description="Path to the input image")
    image_base64: Optional[str] = Field(None, description="Base64 encoded image data")
    image_file_id: Optional[str] = Field(
        None, description="File ID from upload endpoint"
    )
    mesh_path: Optional[str] = Field(None, description="Path to the input mesh file")
    mesh_base64: Optional[str] = Field(None, description="Base64 encoded mesh data")
    mesh_file_id: Optional[str] = Field(
        None, description="File ID from upload endpoint"
    )
    workspace_id: Optional[str] = Field(None, description="Target workspace for the retained texture result")
    seed: Optional[int] = Field(None, ge=0, description="Random seed for reproducibility")
    texture_resolution: int = Field(
        1024, description="Texture resolution"
    )
    output_format: str = Field("glb", description="Output mesh format")
    quality_mode: Optional[str] = Field("high", description="Target quality budget")
    target_polycount: Optional[int] = Field(None, description="Target triangle budget")
    native_target_polycount: Optional[int] = Field(None, description="Direct model-native polycount target budget")
    intent: Optional[str] = Field(None, description="Intent preset: 'game_ready', 'cinematic', etc.")
    model_preference: str = Field(
        "hunyuan3d_paint_v21_image_mesh_painting", description="Registered model for image-guided mesh painting"
    )
    text_prompt: Optional[str] = Field(
        None, description="Optional text prompt; Hunyuan3D-Paint is reference-image guided"
    )
    model_parameters: Optional[dict] = Field(
        None,
        description="Model-specific parameters (query /system/models/{model_id}/parameters for schema)"
    )
    physics_enabled: bool = Field(False, description="Request physics-ready post-processing for this generated asset")
    physics_config: Optional[dict] = Field(None, description="Provider-neutral physics controller values")
    topology_mode: Optional[str] = Field("triangle", description="Topology mode: 'triangle' or 'quad'")
    quad_topology: bool = Field(False, description="Request quad-dominant topology")
    mask_path: Optional[str] = Field(None, description="Path to optional spot retexture UV mask image")
    mask_base64: Optional[str] = Field(None, description="Base64 encoded spot retexture UV mask image")
    mask_file_id: Optional[str] = Field(None, description="File ID for spot retexture UV mask image")
    postprocess_mode: Optional[str] = Field("manual_mesh_tool", description="Postprocessing mode: 'manual_mesh_tool' bypasses raw decimation/remeshing pipeline")
    enable_postprocess: bool = Field(False, description="Run production postprocessing pipeline after mesh generation. If False, postprocessing is bypassed.")
    mesh_style: str = Field("auto", deprecated=True, description="Deprecated mesh style hint. Does not override locked adapter inference profiles.")
    requested_quality: Optional[str] = Field(None, deprecated=True, description="Deprecated requested quality tier. Does not override locked adapter inference profiles.")
    object_type: str = Field("general", deprecated=True, description="Deprecated object type. Does not override locked adapter inference profiles.")
    symmetry: str = Field("none", deprecated=True, description="Deprecated symmetry setting. Does not override locked adapter inference profiles.")

    @field_validator("mesh_style")
    @classmethod
    def validate_mesh_style(cls, v):
        if not v:
            return "auto"
        v_str = str(v).strip().lower()
        if v_str not in ("clean", "detailed", "auto"):
            raise ValueError(f"Invalid mesh_style '{v}'. Must be one of: 'clean', 'detailed', 'auto'")
        return v_str

    @field_validator("requested_quality")
    @classmethod
    def validate_requested_quality(cls, v):
        return validate_quality_tier(v)

    @field_validator("object_type")
    @classmethod
    def validate_object_type(cls, v):
        if not v:
            return "general"
        v_str = str(v).strip().lower()
        if v_str not in ("mechanical", "organic", "character", "general"):
            raise ValueError(f"Invalid object_type '{v}'. Must be one of: 'mechanical', 'organic', 'character', 'general'")
        return v_str

    @field_validator("symmetry")
    @classmethod
    def validate_symmetry(cls, v):
        if not v:
            return "none"
        v_str = str(v).strip().lower()
        if v_str not in ("bilateral", "radial", "none"):
            raise ValueError(f"Invalid symmetry '{v}'. Must be one of: 'bilateral', 'radial', 'none'")
        return v_str

    @field_validator("texture_resolution", mode="before")
    @classmethod
    def normalize_texture_resolution(cls, value):
        return _normalize_texture_resolution(value)

    @field_validator("output_format")
    @classmethod
    def validate_output_format(cls, v):
        allowed_formats = sorted(MESH_FORMAT_EXTS)
        if v not in allowed_formats:
            raise ValueError(f"Output format must be one of: {allowed_formats}")
        return v

    @model_validator(mode="after")
    def validate_inputs(self):

        image_inputs_provided = sum(
            bool(x) for x in [self.image_path, self.image_base64, self.image_file_id]
        )
        mesh_inputs_provided = sum(
            bool(x) for x in [self.mesh_path, self.mesh_base64, self.mesh_file_id]
        )

        if image_inputs_provided == 0:
            raise ValueError(
                "One of image_path, image_base64, or image_file_id must be provided"
            )
        if image_inputs_provided > 1:
            raise ValueError(
                "Only one of image_path, image_base64, or image_file_id should be provided"
            )
        if mesh_inputs_provided == 0:
            raise ValueError(
                "One of mesh_path, mesh_base64, or mesh_file_id must be provided"
            )
        if mesh_inputs_provided > 1:
            raise ValueError(
                "Only one of mesh_path, mesh_base64, or mesh_file_id should be provided"
            )
        return self

    model_config = ConfigDict(protected_namespaces=("settings_",))



# Enhanced Response models
class MeshGenerationResponse(BaseModel):
    """Versioned response contract for mesh generation requests."""

    api_version: str = Field("1", description="Generation API contract version")
    job_id: str = Field(..., description="Unique job identifier")
    status: str = Field(..., description="Job status")
    message: str = Field(..., description="Status message")
    workspace_id: Optional[str] = Field(None, description="Canonical workspace identifier")
    operation_id: Optional[str] = Field(None, description="Canonical operation identifier")
    route_path: Optional[str] = Field(None, description="Canonical workspace route path")


class BatchImageToMeshRequest(BaseModel):
    """Request for batch image-to-mesh generation"""
    items: List[ImageTo3DRequest] = Field(..., description="List of image generation requests")


class BatchMeshGenerationResponse(BaseModel):
    """Versioned response contract for batch mesh generation requests."""
    api_version: str = Field("1", description="Generation API contract version")
    job_ids: List[str] = Field(..., description="Unique job identifiers")
    status: str = Field("queued", description="Job status")
    message: str = Field(..., description="Status message")


# Helper function to process file inputs
async def process_file_input(
    file_path: Optional[str] = None,
    base64_data: Optional[str] = None,
    file_id: Optional[str] = None,
    upload_file: Optional[UploadFile] = None,
    input_type: str = "image",
    file_store: Optional[FileStore] = None,
    tracked_temp_dirs: Optional[List[str]] = None,
) -> str:
    """Process various file input formats and return the processed file path"""

    # A data URL (e.g. "data:image/webp;base64,...") is an inline base64 payload,
    # not a server path, so normalize it before checking provided inputs.
    if file_path and isinstance(file_path, str) and file_path.strip().startswith("data:"):
        if not base64_data:
            base64_data = file_path.strip()
            file_path = None

    inputs = [file_path, base64_data, file_id, upload_file]
    provided_inputs = [x for x in inputs if x is not None]

    if not provided_inputs:
        raise HTTPException(status_code=400, detail=f"No {input_type} input provided")

    if len(provided_inputs) > 1:
        raise HTTPException(
            status_code=400,
            detail=f"Multiple {input_type} inputs provided. Only one allowed.",
        )

    temp_dir: Optional[str] = None

    try:
        if file_path:
            from api.routers.file_upload import resolve_input_reference_async

            # file_path may be a download URL or bare /{file_id} path from an upstream job
            file_path = (
                await resolve_input_reference_async(file_path, file_store) or file_path
            )
            from core.utils.file_utils import resolve_server_file_path
            file_path = resolve_server_file_path(file_path)
            # Validate existing file path
            if not Path(file_path).exists():
                raise HTTPException(
                    status_code=404, detail=f"{input_type.title()} file not found"
                )
            return str(file_path)

        elif base64_data:
            temp_dir = tempfile.mkdtemp(prefix="mesh_gen_")
            if tracked_temp_dirs is not None:
                tracked_temp_dirs.append(temp_dir)
            # Process base64 data (also accepts a full "data:...;base64," data URL)
            file_info = await save_base64_file(
                base64_data, f"input_{input_type}", temp_dir
            )
            return str(file_info["file_path"])

        elif file_id:
            # Process file ID (uses Redis in multi-worker mode)
            resolved_path = await resolve_file_id_async(file_id, file_store)
            if not resolved_path:
                try:
                    from core.scheduler.database_manager import DatabaseManager
                    from core.utils.file_utils import get_storage_base_dir
                    db = DatabaseManager()
                    asset = db.get_asset(file_id)
                    logger.info("process_file_input file_id=%s, asset=%s", file_id, asset)
                    if asset:
                        storage_base = get_storage_base_dir().resolve()
                        candidate = (storage_base / asset.workspace_id / asset.relative_path).resolve()
                        logger.info("candidate path=%s, is_file=%s", candidate, candidate.is_file())
                        if candidate.is_file() and candidate.is_relative_to(storage_base):
                            resolved_path = str(candidate)
                except Exception as ex:
                    logger.error("Fallback asset resolution error: %s", ex, exc_info=True)
            if not resolved_path:
                raise HTTPException(
                    status_code=404,
                    detail=f"{input_type.title()} file not found or expired",
                )
            return resolved_path

        elif upload_file:
            temp_dir = tempfile.mkdtemp(prefix="mesh_gen_")
            if tracked_temp_dirs is not None:
                tracked_temp_dirs.append(temp_dir)
            # Process uploaded file
            file_info = await save_upload_file(upload_file, temp_dir)
            return str(file_info["file_path"])
        else:
            raise HTTPException(status_code=400, detail="No input provided")
    except HTTPException as he:
        if temp_dir:
            if tracked_temp_dirs is not None and temp_dir in tracked_temp_dirs:
                tracked_temp_dirs.remove(temp_dir)
            await asyncio.to_thread(shutil.rmtree, temp_dir, True)
        import traceback
        trace = traceback.format_exc()
        logger.error(f"Error processing {input_type} input: {str(he)} {trace}")
        raise he
    except Exception as e:
        if temp_dir:
            if tracked_temp_dirs is not None and temp_dir in tracked_temp_dirs:
                tracked_temp_dirs.remove(temp_dir)
            await asyncio.to_thread(shutil.rmtree, temp_dir, True)
        import traceback
        trace = traceback.format_exc()
        logger.error(f"Error processing {input_type} input: {str(e)} {trace}")
        raise HTTPException(
            status_code=400, detail=f"Error processing {input_type}: {str(e)}"
        )


# Text-to-3D generation is intentionally image-only. Text prompts remain supported for mesh painting and motion.

# Removed text-to-textured-mesh endpoints - project is Image-to-3D only
# Text-to-Motion is kept in ardy_adapter.py

# Text-based mesh painting endpoint (supports both file path and base64)
async def _schedule_text_mesh_painting(
    mesh_request: TextMeshPaintingRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Texture a 3D mesh from text description.

    Args:
        mesh_request: Text-based mesh painting parameters
        scheduler: Model scheduler dependency
        current_user: Current authenticated user (required if auth enabled)

    Returns:
        Job information for the mesh painting task
    """
    tracked_temp_dirs: List[str] = []
    try:
        user_id = None
        
        # Validate model preference
        assert mesh_request.model_preference is not None
        validate_model_preference(
            mesh_request.model_preference, "text_mesh_painting", scheduler
        )

        # Process mesh input
        mesh_file_path = await process_file_input(
            file_path=mesh_request.mesh_path,
            base64_data=mesh_request.mesh_base64,
            file_id=mesh_request.mesh_file_id,
            input_type="mesh",
            file_store=file_store,
            tracked_temp_dirs=tracked_temp_dirs,
        )

        # Process mask input if provided
        mask_file_path = None
        if mesh_request.mask_path or mesh_request.mask_base64 or mesh_request.mask_file_id:
            mask_file_path = await process_file_input(
                file_path=mesh_request.mask_path,
                base64_data=mesh_request.mask_base64,
                file_id=mesh_request.mask_file_id,
                input_type="image",
                file_store=file_store,
                tracked_temp_dirs=tracked_temp_dirs,
            )

        target_ws_id, operation_id = _create_workspace_texture_operation(
            mesh_request.workspace_id,
            mesh_request.mesh_file_id,
            {
                "model_preference": mesh_request.model_preference,
                "texture_resolution": mesh_request.texture_resolution,
                "text_prompt": mesh_request.text_prompt,
            },
        )

        job_request = JobRequest(
            feature="text_mesh_painting",
            inputs={
                "text_prompt": mesh_request.text_prompt,
                "mesh_path": mesh_file_path,
                "mask_path": mask_file_path,
                "output_format": mesh_request.output_format,
                "texture_resolution": mesh_request.texture_resolution,
                "enable_postprocess": False,
                "postprocess_mode": mesh_request.postprocess_mode or "manual_mesh_tool",
                **({"workspace_id": target_ws_id, "operation_id": operation_id} if target_ws_id and operation_id else {}),
                **_clean_paint_parameters(mesh_request.model_parameters),
            },
            model_preference=mesh_request.model_preference,
            priority=1,
            metadata={
                "postprocess_mode": mesh_request.postprocess_mode or "manual_mesh_tool",
                "enable_postprocess": False,
                "feature_type": "text_mesh_painting",
                **({"workspace_id": target_ws_id, "operation_id": operation_id} if target_ws_id and operation_id else {}),
                "physics_enabled": getattr(mesh_request, "physics_enabled", False),
                "physics_config": getattr(mesh_request, "physics_config", None),
                "temp_input_dirs": list(tracked_temp_dirs),
            },
            user_id=user_id,
        )

        job_id = await scheduler.schedule_job(job_request)

        return MeshGenerationResponse(
            job_id=job_id,
            status="queued",
            message="Text-based mesh painting job queued successfully",
            workspace_id=target_ws_id,
            operation_id=operation_id,
            route_path=f"/workspace/texture/{target_ws_id}" if target_ws_id else None,
        )

    except HTTPException:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        raise
    except Exception as e:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        logger.error(f"Error scheduling text-mesh-painting job: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to schedule job: {str(e)}")


async def _resolve_generation_plan(
    request, *, default_model: Optional[str] = None, default_feature: str, scheduler
):
    explicit_model = (
        request.model_preference
        if _is_explicit_model_preference(request.model_preference)
        else None
    )
    if explicit_model:
        model_id = explicit_model
    elif default_model:
        model_id = default_model
    else:
        # Resolve default from scheduler's registered models for the feature
        available = scheduler.get_available_models(default_feature)
        default_model_id = (
            available.get(default_feature, [None])[0] if available else None
        )
        if not default_model_id:
            raise HTTPException(
                status_code=422,
                detail=f"No {default_feature} model is registered. Enable one in models.yaml.",
            )
        model_id = default_model_id
    feature = default_feature
    preset = {}
    preset_metadata = {}

    # All image generation models share one feature; output mode is a request option.
    if not scheduler.validate_model_preference(model_id, feature):
        validate_model_preference(model_id, feature, scheduler)

    return model_id, feature, preset, preset_metadata


# Image-to-mesh endpoints (supports both file path and base64)
@router.post("/generate", response_model=MeshGenerationResponse)
async def image_to_3d(
    mesh_request: ImageTo3DRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """
    Generate a 3D mesh from image.

    Args:
        mesh_request: Image-to-mesh generation parameters
        scheduler: Model scheduler dependency
        current_user: Current authenticated user (required if auth enabled)

    Returns:
        Job information for the mesh generation task
    """
    t0 = time.time()
    logger.info(
        "[stage=receive] image_file_id=%s model_preference=%s texture_enabled=%s enable_postprocess=%s",
        mesh_request.image_file_id,
        mesh_request.model_preference,
        mesh_request.texture_enabled,
        mesh_request.enable_postprocess,
    )
    tracked_temp_dirs: List[str] = []
    try:
        user_id = None

        # A concrete user model choice takes precedence over automatic selection.
        has_explicit_model = _is_explicit_model_preference(mesh_request.model_preference)

        model_id, feature, preset, preset_metadata = await _resolve_generation_plan(
            mesh_request,
            default_feature="image_to_3d",
            scheduler=scheduler,
        )
        generation_plan = preset_metadata or {"chosen_model": model_id, "adapter": model_id}
        req_qual = getattr(mesh_request, "requested_quality", None) or getattr(mesh_request, "quality_mode", None) or "balanced"

        if mesh_request.enhancement_enabled and not mesh_request.preprocessing_artifact_id:
            raise HTTPException(
                status_code=400,
                detail="enhancement_enabled requires an approved preprocessing_artifact_id",
            )
        if mesh_request.preprocessing_artifact_id and not mesh_request.enhancement_enabled:
            raise HTTPException(
                status_code=400,
                detail="Choose the preprocessing artifact or disable enhancement and use the original image",
            )
        if mesh_request.preprocessing_review_override and not mesh_request.preprocessing_artifact_id:
            raise HTTPException(status_code=400, detail="A review override requires a preprocessing artifact")

        original_image_path = await process_file_input(
            file_path=mesh_request.image_path,
            base64_data=mesh_request.image_base64,
            file_id=mesh_request.image_file_id,
            input_type="image",
            file_store=file_store,
            tracked_temp_dirs=tracked_temp_dirs,
        )

        image_file_path = original_image_path
        texture_image_path = None
        if (
            mesh_request.texture_image_path
            or mesh_request.texture_image_base64
            or mesh_request.texture_image_file_id
        ):
            texture_image_path = await process_file_input(
                file_path=mesh_request.texture_image_path,
                base64_data=mesh_request.texture_image_base64,
                file_id=mesh_request.texture_image_file_id,
                input_type="texture_image",
                file_store=file_store,
                tracked_temp_dirs=tracked_temp_dirs,
            )
        preprocessing_metadata = {}

        chosen_stem = await resolve_asset_name(
            mesh_request,
            file_store,
            image_file_path,
            mesh_request.image_file_id,
        )
        # Filter out None values and coerce values to the yaml default's type so a
        # string "false" cannot become True in an adapter and bad numbers fail here.
        params = {k: v for k, v in (mesh_request.model_parameters or {}).items() if v is not None}
        bool_model_params = {
            "enable_flashvdm", "enable_realesrgan", "colorize_preview",
            "save_individual_parts", "hierarchical", "use_skeleton", "use_transfer",
            "use_postprocess", "preserve_features", "watertight", "adaptive",
            "estimate_illumination", "remove_interior",
        }
        float_model_params = {
            "guidance_scale", "cfg_weight", "temperature", "top_p",
            "repetition_penalty", "quad_ratio", "qem_threshold",
            "distortion_threshold", "simplify", "foreground_ratio",
            "ss_guidance_strength", "slat_guidance_strength", "duration",
        }
        int_model_params = {
            "num_inference_steps", "num_chunks", "mc_resolution", "chunk_size",
            "faces", "octree_resolution", "ss_sampling_steps", "slat_sampling_steps",
            "num_parts", "min_face_island_threshold", "sample_on_faces",
            "sample_batch_size", "top_k", "num_beams", "num_denoising_steps",
            "faces_target_count", "sdf_resolution",
        }
        for key in bool_model_params.intersection(params):
            raw = params[key]
            params[key] = raw.strip().lower() in {"1", "true", "yes", "on"} if isinstance(raw, str) else bool(raw)
        for keys, cast in ((int_model_params, int), (float_model_params, float)):
            for key in keys.intersection(params):
                try:
                    params[key] = cast(params[key])
                except (TypeError, ValueError) as exc:
                    raise HTTPException(status_code=422, detail=f"Invalid value for model parameter '{key}'") from exc
        # Top-level seed takes precedence; preserve legacy model_parameters.seed
        # only when the explicit request field is omitted.
        model_parameter_seed = params.pop("seed", None)
        request_seed = (
            mesh_request.seed
            if mesh_request.seed is not None
            else model_parameter_seed
        )
        for key in (
            "candidate_count",
            "enable_postprocess",
            "topology_mode",
            "quad_topology",
            "part_count_range",
            "rig_type",
            "export_formats",
            "slicer_handoff",
        ):
            params.pop(key, None)
        # Keep texture-stage controls out of model-specific inference parameters,
        # while preserving the textured-only endpoint's nested resolution contract.
        source_texture_resolution = params.pop("texture_resolution", None)
        legacy_texture_preset = params.pop("texture_resolution_preset", None)
        if source_texture_resolution is not None or legacy_texture_preset is not None:
            try:
                source_texture_resolution = _normalize_texture_resolution(
                    source_texture_resolution or legacy_texture_preset
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc))
        nested_texture_flags = [
            params.pop("texture_enabled", None),
            params.pop("generate_texture", None),
            params.pop("generateTexture", None),
            params.pop("auto_paint", None),
            params.pop("texture_settings", None),
        ]
        top_level_texture_flags = [mesh_request.texture_enabled, mesh_request.generate_texture]
        model_registry = getattr(scheduler, "model_registry", {}) or {}
        model_capabilities = (model_registry.get(model_id) or {}).get("capabilities", {})
        default_texture_enabled = bool(model_capabilities.get("texture_generation")) and not bool(model_capabilities.get("raw_mesh"))
        texture_enabled = next(
            (bool(value) for value in top_level_texture_flags if value is not None),
            next(
                (bool(value) for value in nested_texture_flags if value is not None),
                default_texture_enabled or texture_image_path is not None,
            ),
        )
        if texture_enabled and model_capabilities.get("texture_generation") is False:
            raise HTTPException(status_code=400, detail=f"Model '{model_id}' does not support texture generation")
        if not texture_enabled and model_capabilities.get("raw_mesh") is False:
            raise HTTPException(status_code=400, detail=f"Model '{model_id}' requires textured output")
        nested_target_polycount = params.pop("target_polycount", None)
        target_polycount = _resolve_target_polycount_precedence(
            mesh_request.target_polycount,
            nested_target_polycount,
            preset.get("target_polycount"),
        )
        # Production options: explicit request value > intent preset > backend default.
        # Legacy `model_parameters` production keys are ignored and never reach job inputs.
        params.pop("generateLOD", None)
        params.pop("lodPreset", None)
        params.pop("lodCount", None)
        lod_enabled = bool(_resolve_preset_option(mesh_request.generate_lod, preset, "generate_lod", True))
        lod_preset = str(_resolve_preset_option(mesh_request.lod_preset, preset, "lod_preset", "high"))
        lod_count = int(_resolve_preset_option(mesh_request.lod_count, preset, "lod_count", 4))

        if "auto_uv" in preset:
            auto_uv = bool(preset["auto_uv"])
            params.pop("auto_uv", None)
        else:
            auto_uv = bool(params.pop("auto_uv", True))

        # Resolve quality: cinematic intent or target >= 150k uses "ultra", others default to "high"
        if getattr(mesh_request, "intent", None) == "cinematic" or (target_polycount is not None and target_polycount >= 150_000):
            quality = "ultra"
        elif preset.get("quality"):
            quality = str(preset["quality"])
        elif mesh_request.quality_mode and mesh_request.quality_mode != "high":
            quality = str(mesh_request.quality_mode)
        else:
            quality = str(params.pop("quality", mesh_request.quality_mode or "high"))
        params.pop("quality", None)

        params.pop("enable_printability_check", None)
        params.pop("enable_auto_repair", None)
        params.pop("enable_auto_rig", None)
        enable_printability = bool(
            _resolve_preset_option(mesh_request.enable_printability_check, preset, "enable_printability_check", False)
        )
        enable_auto_repair = bool(
            _resolve_preset_option(mesh_request.enable_auto_repair, preset, "enable_auto_repair", False)
        )
        enable_auto_rig = bool(
            _resolve_preset_option(mesh_request.enable_auto_rig, preset, "enable_auto_rig", False)
        )
        physics_enabled = bool(_resolve_preset_option(mesh_request.physics_enabled, preset, "collision", False))
        # Prioritize explicit user parameters over preset overrides
        if getattr(mesh_request, "texture_resolution", None) is not None:
            texture_resolution = int(mesh_request.texture_resolution)
        elif source_texture_resolution is not None:
            texture_resolution = int(source_texture_resolution)
        else:
            texture_resolution = int(
                _resolve_preset_option(mesh_request.texture_resolution, preset, "texture_resolution", 2048)
            )

        part_count_range = str(
            _resolve_preset_option(mesh_request.part_count_range, preset, "part_count_range", "1")
        )
        rig_type = str(_resolve_preset_option(mesh_request.rig_type, preset, "rig_type", "none"))
        export_formats = list(
            _resolve_preset_option(
                mesh_request.export_formats, preset, "export_formats", sorted(MESH_FORMAT_EXTS)
            )
        )
        slicer_handoff = bool(
            _resolve_preset_option(mesh_request.slicer_handoff, preset, "slicer_handoff", False)
        )

        native_target_polycount = int(
            getattr(mesh_request, "native_target_polycount", 0)
            or target_polycount
            or 0
        )
        if not mesh_request.enable_postprocess:
            # Native extraction only: drop the post-process polycount budget so
            # no topology-changing count forcing runs (adapters no longer apply
            # subdivision/simplification toward a requested count). native_target_polycount
            # is preserved for honest requested-vs-actual triangle reporting (Part I §8).
            lod_enabled = False
            enable_printability = False
            enable_auto_repair = False
            enable_auto_rig = False
            target_polycount = 0
        elif mesh_request.intent == "native" or target_polycount == -1:
            if mesh_request.intent == "native":
                lod_enabled = False
                enable_printability = False
                enable_auto_repair = False
                enable_auto_rig = False
                auto_uv = False
            target_polycount = -1

        db = DatabaseManager()
        ws_storage = get_workspace_storage_manager()

        target_ws_id = mesh_request.workspace_id
        source_asset = None
        if mesh_request.image_file_id:
            source_asset = db.get_asset(mesh_request.image_file_id)

        # ============================================================
        # Workspace Identity & Reuse Logic (Part II §13.1, §13.2):
        # - Same image + same model + COMPLETED → MINT NEW workspace
        # - Same image + same model + FAILED/IN-PROGRESS → REUSE workspace (retry)
        # - Settings changes alone do not create a new route.
        # ============================================================
        def workspace_has_completed_operations(ws_id: str) -> bool:
            """Check if workspace has any COMPLETED generation operations."""
            ops = db.list_workspace_operations(ws_id)
            for op in ops:
                if op.operation_type == "generate":
                    if op.execution_status == ExecutionStatus.COMPLETED:
                        return True
            return False

        def workspace_has_only_failed_or_no_generation_ops(ws_id: str) -> bool:
            """Check if workspace has no COMPLETED ops but has FAILED/in-progress generation ops."""
            ops = db.list_workspace_operations(ws_id)
            gen_ops = [op for op in ops if op.operation_type == "generate"]
            if not gen_ops:
                return True  # no generation ops yet
            # All generation ops are FAILED/INTERRUPTED/CANCELLED/QUEUED/PROCESSING (none COMPLETED)
            return all(op.execution_status != ExecutionStatus.COMPLETED for op in gen_ops)

        def find_reusable_workspace() -> Optional[str]:
            """Find workspace to reuse based on image+model and operation status."""
            if not mesh_request.image_file_id:
                return None
            existing = db.list_workspaces_by_asset_and_model(
                mesh_request.image_file_id, model_id
            )
            for ws in existing:
                if workspace_has_only_failed_or_no_generation_ops(ws.workspace_id):
                    return ws.workspace_id
            return None

        # If frontend provided explicit workspace_id, check if it has completed work
        if target_ws_id and not mesh_request.parent_operation_id:
            if workspace_has_completed_operations(target_ws_id):
                target_ws_id = None  # force mint new

        # If no workspace_id (or forced new), find reusable or mint
        if not target_ws_id:
            reusable_ws = find_reusable_workspace()
            if reusable_ws:
                target_ws_id = reusable_ws
            else:
                target_ws_id = ws_storage.mint_workspace_id(chosen_stem)

        operation_input_asset_id = source_asset.asset_id if source_asset else mesh_request.image_file_id
        operation_settings = {
            "intent": getattr(mesh_request, "intent", None),
            "quality_mode": mesh_request.quality_mode,
            "target_polycount": target_polycount,
            "model_preference": model_id,
            "texture_enabled": texture_enabled,
        }
        operation_type = "generate"
        _validate_regeneration_parent(
            db,
            mesh_request.parent_operation_id,
            target_ws_id,
            operation_type,
            operation_input_asset_id,
            operation_settings,
        )
        ws_dir = ws_storage.create_workspace_tree(target_ws_id)
        # Stage the uploaded reference image into the workspace input dir so it
        # lives next to the generated mesh: <workspace_id>/input/source_image<ext>
        if image_file_path and Path(image_file_path).is_file():
            _input_dir = ws_dir / "input"
            _input_dir.mkdir(parents=True, exist_ok=True)
            _img_ext = Path(image_file_path).suffix
            _dst_img = _input_dir / f"source_image{_img_ext}"
            if not _dst_img.exists():
                shutil.copy2(image_file_path, _dst_img)
        if not db.get_workspace(target_ws_id):
            # Store model_preference in workspace settings for future identity matching
            import json as _json
            ws_settings = {"model_preference": model_id}
            db.create_workspace(
                workspace_id=target_ws_id,
                name=chosen_stem,
                source_asset_id=source_asset.asset_id if source_asset else mesh_request.image_file_id,
                settings_json=_json.dumps(ws_settings),
            )
        else:
            # Update existing workspace settings with current model_preference
            existing_ws = db.get_workspace(target_ws_id)
            if existing_ws:
                import json as _json
                existing_settings = {}
                if existing_ws.settings_json:
                    try:
                        existing_settings = _json.loads(existing_ws.settings_json)
                    except Exception:
                        existing_settings = {}
                existing_settings["model_preference"] = model_id
                db.update_workspace_settings(target_ws_id, _json.dumps(existing_settings))

        gen_op_id = generate_operation_id()
        op_res = db.enqueue_operation(
            operation_id=gen_op_id,
            workspace_id=target_ws_id,
            operation_type=operation_type,
            input_asset_id=operation_input_asset_id,
            parent_operation_id=mesh_request.parent_operation_id,
            regenerate=bool(mesh_request.parent_operation_id),
            settings=operation_settings,
        )
        op_row = op_res[0] if isinstance(op_res, tuple) else op_res
        operation_id = op_row.operation_id

        job_request = JobRequest(
            feature=feature,
            inputs={
                "workspace_id": target_ws_id,
                "operation_id": operation_id,
                "asset_name": chosen_stem,
                "image_name": chosen_stem,
                "image_path": image_file_path,
                "image_file_id": mesh_request.image_file_id,
                "reference_image_path": original_image_path,
                "texture_image_path": texture_image_path,
                "output_format": mesh_request.output_format,
                "texture_resolution": texture_resolution,
                **(
                    {"production_texture_resolution": texture_resolution}
                    if texture_enabled
                    else {}
                ),
                "bake_normal_maps": mesh_request.bake_normal_maps,
                "texture_enabled": texture_enabled,
                "texture_settings": mesh_request.texture_settings,
                "intent": getattr(mesh_request, "intent", None),
                "mesh_style": getattr(mesh_request, "mesh_style", "auto") or "auto",
                "requested_quality": req_qual,
                "object_type": getattr(mesh_request, "object_type", "general") or "general",
                "symmetry": getattr(mesh_request, "symmetry", "none") or "none",
                "plan": generation_plan,
                "fallback_chain": generation_plan.get("fallback_chain", []),
                "preprocessing_artifact_id": mesh_request.preprocessing_artifact_id,
                "preprocessing_review_override": mesh_request.preprocessing_review_override,
                "enhancement_enabled": mesh_request.enhancement_enabled,
                "preprocessing_metadata": preprocessing_metadata,
                "target_polycount": target_polycount,
                "native_target_polycount": native_target_polycount,
                "generateLOD": lod_enabled,
                "lodPreset": lod_preset,
                "lodCount": lod_count,
                "auto_uv": auto_uv,
                "quality": quality,
                "physics_enabled": physics_enabled,
                "physics_config": mesh_request.physics_config,
                "enable_printability_check": enable_printability,
                "enable_auto_repair": enable_auto_repair,
                "enable_auto_rig": enable_auto_rig,
                "auto_rig_mode": mesh_request.auto_rig_mode,
                "topology_mode": mesh_request.topology_mode or ("quad" if mesh_request.quad_topology else "triangle"),
                "quad_topology": bool(mesh_request.quad_topology or mesh_request.topology_mode == "quad"),
                "enable_postprocess": mesh_request.enable_postprocess,
                "candidate_count": int(mesh_request.candidate_count or 1),
                "part_count_range": part_count_range,
                "rig_type": rig_type,
                "export_formats": export_formats,
                "slicer_handoff": slicer_handoff,
                "low_vram": mesh_request.low_vram if mesh_request.low_vram is not None else params.get("low_vram"),
                **params,
                **({"seed": request_seed} if request_seed is not None else {}),
            },
            model_preference=model_id,
            priority=1,
            metadata={
                "asset_name": chosen_stem,
                "image_name": chosen_stem,
                "candidate_count": int(mesh_request.candidate_count or 1),
                "part_count_range": part_count_range,
                "rig_type": rig_type,
                "export_formats": export_formats,
                "slicer_handoff": slicer_handoff,
                "postprocess_mode": "production_mesh" if mesh_request.enable_postprocess else "none",
                "enable_postprocess": mesh_request.enable_postprocess,
                "feature_type": feature,
                "texture_resolution": texture_resolution,
                "bake_normal_maps": mesh_request.bake_normal_maps,
                "texture_enabled": texture_enabled,
                "texture_settings": mesh_request.texture_settings,
                "reference_image_path": original_image_path,
                "texture_image_path": texture_image_path,
                "physics_enabled": physics_enabled,
                "physics_config": mesh_request.physics_config,
                "intent": getattr(mesh_request, "intent", None),
                "mesh_style": getattr(mesh_request, "mesh_style", "auto") or "auto",
                "requested_quality": req_qual,
                "object_type": getattr(mesh_request, "object_type", "general") or "general",
                "symmetry": getattr(mesh_request, "symmetry", "none") or "none",
                "plan": generation_plan,
                "fallback_chain": generation_plan.get("fallback_chain", []),
                **preset_metadata,
                "model_selection": "explicit" if has_explicit_model else "automatic",
                "preprocessing": preprocessing_metadata,
                "preprocessing_review_override": mesh_request.preprocessing_review_override,
                "enhancement_enabled": mesh_request.enhancement_enabled,
                "target_polycount": target_polycount,
                "native_target_polycount": native_target_polycount,
                "generateLOD": lod_enabled,
                "lodPreset": lod_preset,
                "lodCount": lod_count,
                "auto_uv": auto_uv,
                "quality": quality,
                "enable_printability_check": enable_printability,
                "enable_auto_repair": enable_auto_repair,
                "enable_auto_rig": enable_auto_rig,
                "auto_rig_mode": mesh_request.auto_rig_mode,
                "topology_mode": mesh_request.topology_mode or ("quad" if mesh_request.quad_topology else "triangle"),
                "quad_topology": bool(mesh_request.quad_topology or mesh_request.topology_mode == "quad"),
                "temp_input_dirs": list(tracked_temp_dirs),
                "workspace_id": target_ws_id,
                "operation_id": operation_id,
                "route_path": f"/workspace/generate/{target_ws_id}",
            },
            user_id=user_id,
            explicit_job_id=target_ws_id,
        )

        job_id = await scheduler.schedule_job(job_request)

        duration_ms = int((time.time() - t0) * 1000)
        logger.info(
            "[job=%s] [stage=dispatch] status=queued duration_ms=%s model=%s image_file_id=%s texture_enabled=%s",
            job_id,
            duration_ms,
            mesh_request.model_preference,
            mesh_request.image_file_id,
            mesh_request.texture_enabled,
        )
        return MeshGenerationResponse(
            api_version="1",
            job_id=job_id,
            workspace_id=target_ws_id,
            operation_id=operation_id,
            route_path=f"/workspace/generate/{target_ws_id}",
            status="queued",
            message="Image-to-mesh generation job queued successfully",
        )

    except HTTPException:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        raise
    except ValueError as e:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        logger.warning(f"Validation error in image_to_3d: {e}")
        raise HTTPException(status_code=400, detail=sanitize_error_message(str(e)))
    except Exception as e:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        logger.error(f"Error scheduling image-to-3D job: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=sanitize_error_message(f"Failed to schedule job: {e}"))

async def _schedule_image_mesh_painting(
    mesh_request: ImageMeshPaintingRequest,
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Texture a 3D mesh using an image.

    Args:
        mesh_request: Image-based mesh painting parameters
        scheduler: Model scheduler dependency
        current_user: Current authenticated user (required if auth enabled)

    Returns:
        Job information for the mesh painting task
    """
    tracked_temp_dirs: List[str] = []
    try:
        user_id = None
        
        if mesh_request.mask_path or mesh_request.mask_base64 or mesh_request.mask_file_id:
            raise HTTPException(
                status_code=422,
                detail="Localized UV-mask retexturing is not supported by Hunyuan3D-Paint yet. Submit a full-mesh texture request without a mask.",
            )

        # Image-guided painting uses the explicitly selected registered paint adapter.
        # Resolve default from scheduler's registered models for the feature instead of
        # hardcoding a specific model ID.
        available = scheduler.get_available_models("image_mesh_painting")
        default_paint_model = available.get("image_mesh_painting", [None])[0] if available else None
        model_preference = mesh_request.model_preference or default_paint_model
        if model_preference in {"auto", "default", None}:
            model_preference = default_paint_model
        if not model_preference:
            raise HTTPException(
                status_code=422,
                detail="No image-mesh-painting model is registered. Enable one in models.yaml.",
            )
        mesh_request.model_preference = model_preference

        # Validate model preference
        validate_model_preference(
            model_preference, "image_mesh_painting", scheduler
        )

        # Process image input
        image_file_path = await process_file_input(
            file_path=mesh_request.image_path,
            base64_data=mesh_request.image_base64,
            file_id=mesh_request.image_file_id,
            input_type="image",
            file_store=file_store,
            tracked_temp_dirs=tracked_temp_dirs,
        )

        # Process mesh input
        mesh_file_path = await process_file_input(
            file_path=mesh_request.mesh_path,
            base64_data=mesh_request.mesh_base64,
            file_id=mesh_request.mesh_file_id,
            input_type="mesh",
            file_store=file_store,
            tracked_temp_dirs=tracked_temp_dirs,
        )

        # Process mask input if provided
        mask_file_path = None
        if mesh_request.mask_path or mesh_request.mask_base64 or mesh_request.mask_file_id:
            mask_file_path = await process_file_input(
                file_path=mesh_request.mask_path,
                base64_data=mesh_request.mask_base64,
                file_id=mesh_request.mask_file_id,
                input_type="image",
                file_store=file_store,
                tracked_temp_dirs=tracked_temp_dirs,
            )

        target_ws_id, operation_id = _create_workspace_texture_operation(
            mesh_request.workspace_id,
            mesh_request.mesh_file_id,
            {
                "model_preference": model_preference,
                "texture_resolution": mesh_request.texture_resolution,
                "image_file_id": mesh_request.image_file_id,
                "text_prompt": mesh_request.text_prompt,
            },
        )

        job_request = JobRequest(
            feature="image_mesh_painting",
            inputs={
                "image_path": image_file_path,
                "reference_image_path": image_file_path,
                "mesh_path": mesh_file_path,
                "mask_path": mask_file_path,
                "output_format": mesh_request.output_format,
                "texture_resolution": mesh_request.texture_resolution,
                "topology_mode": "quad" if mesh_request.quad_topology or mesh_request.topology_mode == "quad" else mesh_request.topology_mode,
                "quad_topology": bool(mesh_request.quad_topology or mesh_request.topology_mode == "quad"),
                "resolution": (
                    (mesh_request.model_parameters or {}).get("resolution")
                    or (
                        768 if "paint_v21" in model_preference
                        and mesh_request.texture_resolution >= 8192
                        else 512 if "paint_v21" in model_preference
                        else mesh_request.texture_resolution
                    )
                ),
                **({"prompt": mesh_request.text_prompt.strip()} if mesh_request.text_prompt and "paint_v21" not in model_preference else {}),
                "enable_postprocess": False,
                "postprocess_mode": mesh_request.postprocess_mode or "manual_mesh_tool",
                **({"workspace_id": target_ws_id, "operation_id": operation_id} if target_ws_id and operation_id else {}),
                **_clean_paint_parameters(mesh_request.model_parameters),
            },
            model_preference=model_preference,
            priority=1,
            metadata={
                "postprocess_mode": mesh_request.postprocess_mode or "manual_mesh_tool",
                "enable_postprocess": False,
                "feature_type": "image_mesh_painting",
                **({"workspace_id": target_ws_id, "operation_id": operation_id} if target_ws_id and operation_id else {}),
                "physics_enabled": getattr(mesh_request, "physics_enabled", False),
                "physics_config": getattr(mesh_request, "physics_config", None),
                "temp_input_dirs": list(tracked_temp_dirs),
            },
            user_id=user_id,
        )

        job_id = await scheduler.schedule_job(job_request)

        return MeshGenerationResponse(
            job_id=job_id,
            status="queued",
            message="Image-based mesh painting job queued successfully",
            workspace_id=target_ws_id,
            operation_id=operation_id,
            route_path=f"/workspace/texture/{target_ws_id}" if target_ws_id else None,
        )

    except HTTPException:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        raise
    except Exception as e:
        for td in tracked_temp_dirs:
            shutil.rmtree(td, ignore_errors=True)
        logger.error(f"Error scheduling image-mesh-painting job: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to schedule job: {str(e)}")




@router.post("/texture", response_model=MeshGenerationResponse)
async def texture_generation(
    mesh_request: Union[ImageMeshPaintingRequest, TextMeshPaintingRequest],
    scheduler: MultiprocessModelScheduler = Depends(get_scheduler),
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """Paint an existing mesh from either a reference image or a text prompt."""
    if isinstance(mesh_request, ImageMeshPaintingRequest):
        return await _schedule_image_mesh_painting(
            mesh_request, scheduler=scheduler, file_store=file_store
        )
    return await _schedule_text_mesh_painting(
        mesh_request, scheduler=scheduler, file_store=file_store
    )


# Utility endpoints
@router.get("/generate/supported-formats")
async def get_supported_formats():
    """Get list of supported input and output formats"""
    return {
        "input_formats": {
            "text": ["string"],
            "image": ["png", "jpg", "jpeg", "webp", "bmp", "tiff"],
            "mesh": ["obj", "glb", "gltf", "ply", "stl", "fbx"],
            "base64": ["image/png", "image/jpeg", "model/gltf-binary"],
        },
        "output_formats": {
            "mesh": ["glb"],
            "texture": ["png", "jpg"],
        },
        "upload_limits": {
            "image_max_size_mb": 50,
            "mesh_max_size_mb": 200,
            "image_max_resolution": [4096, 4096],
        },
    }


@router.post("/generate/cancel/{job_id}")
async def cancel_mesh_generation(
    job_id: str,
    request: Request,
):
    """Delegate directly to canonical /system/jobs/{job_id}/cancel endpoint."""
    from api.routers.system import cancel_job_endpoint
    return await cancel_job_endpoint(job_id=job_id, request=request, _=True)

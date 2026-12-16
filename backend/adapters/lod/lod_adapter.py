"""Thin scheduler-managed CPU adapter for static-mesh LOD generation."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

from core.models.base import BaseModel
from services.lod_service import (
    DEFAULT_LOD_COUNT,
    LOD_PROFILES,
    LODPreflightError,
    MAX_LOD_COUNT,
    MAX_MAX_ERROR,
    MIN_LOD_COUNT,
    MIN_MAX_ERROR,
    SUPPORTED_LOD_EXTS,
    generate_lod_chain,
    resolve_node_binary,
)

logger = logging.getLogger(__name__)


class StaticMeshLODAdapter(BaseModel):
    """CPU-only static mesh LOD adapter using glTF Transform + meshoptimizer / PyMeshLab."""

    FEATURE_TYPE = "mesh_lod"

    def __init__(self, vram_requirement: int = 0, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id", "meshoptimizer_lod"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )

    def _load_model(self) -> Any:
        node_bin = resolve_node_binary()
        import pymeshlab  # noqa: F401
        logger.info("StaticMeshLODAdapter ready (node=%s)", node_bin)
        return {"node_bin": node_bin}

    def _unload_model(self) -> None:
        return None

    def get_supported_formats(self) -> Dict[str, List[str]]:
        formats = [ext.lstrip(".") for ext in sorted(SUPPORTED_LOD_EXTS)]
        return {"input": formats, "output": formats}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {
            "parameters": {
                "lod_preset": {
                    "type": "string",
                    "default": "high",
                    "enum": list(LOD_PROFILES.keys()),
                    "required": False,
                },
                "lod_count": {
                    "type": "integer",
                    "default": DEFAULT_LOD_COUNT,
                    "minimum": MIN_LOD_COUNT,
                    "maximum": MAX_LOD_COUNT,
                    "required": False,
                },
                "max_error": {
                    "type": "number",
                    "default": 0.025,
                    "minimum": MIN_MAX_ERROR,
                    "maximum": MAX_MAX_ERROR,
                    "required": False,
                },
                "preserve_boundary": {"type": "boolean", "default": True, "required": False},
                "protect_sharp_features": {"type": "boolean", "default": True, "required": False},
                "preserve_uv_seams": {"type": "boolean", "default": True, "required": False},
            }
        }

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        mesh_path_raw = inputs.get("mesh_path")
        if not mesh_path_raw or not Path(str(mesh_path_raw)).is_file():
            return {"success": False, "error": "Source mesh file is missing.", "error_code": "SOURCE_MISSING"}

        source_path = Path(str(mesh_path_raw)).resolve(strict=True)
        workspace_id = inputs.get("workspace_id")
        staging_dir = self._create_temporary_output_dir(
            "lod",
            workspace_id=workspace_id,
            operation_type="lod",
        )

        raw_ratios = inputs.get("level_ratios")
        level_ratios: Optional[List[float]] = (
            [float(x) for x in raw_ratios] if isinstance(raw_ratios, (list, tuple)) else None
        )

        try:
            lod_result = generate_lod_chain(
                source_path=source_path,
                staging_dir=staging_dir,
                lod_preset=str(inputs.get("lod_preset") or "high"),
                lod_count=int(inputs.get("lod_count") if inputs.get("lod_count") is not None else DEFAULT_LOD_COUNT),
                level_ratios=level_ratios,
                max_error=float(inputs["max_error"]) if inputs.get("max_error") is not None else None,
                preserve_boundary=inputs.get("preserve_boundary"),
                protect_sharp_features=inputs.get("protect_sharp_features"),
                preserve_uv_seams=inputs.get("preserve_uv_seams"),
            )
        except LODPreflightError as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "error": str(exc), "error_code": exc.error_code}
        except Exception as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            logger.exception("Static LOD generation failed for %s", source_path)
            return {"success": False, "error": str(exc), "error_code": "LOD_GENERATION_FAILED"}

        levels = lod_result.get("levels") or []
        first_level_path = levels[0]["path"] if levels else None
        return {
            "success": True,
            "lod_result": lod_result,
            "output_mesh_path": first_level_path,
            "mesh_path": first_level_path,
            "output_path": first_level_path,
            "_temporary_output_dirs": [str(staging_dir)],
            "generation_info": {
                "engine": lod_result.get("engine"),
                "lod_preset": lod_result["config"]["lod_preset"],
                "lod_count": lod_result["config"]["lod_count"],
                "qa_status": lod_result.get("qa_status"),
                "elapsed_ms": (lod_result.get("metrics") or {}).get("elapsed_ms"),
            },
        }

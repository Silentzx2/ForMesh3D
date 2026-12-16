"""Thin scheduler-managed CPU adapter for High-to-Low Texture Baking."""

from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import time
import uuid
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, List, Optional

from core.models.base import BaseModel
from services.bake_service import (
    BAKE_QUALITY_PRESETS,
    VALID_NORMAL_CONVENTIONS,
    VALID_RESOLUTIONS,
    BakePreflightError,
    is_blender_bake_available,
    run_bake_pipeline,
)

logger = logging.getLogger(__name__)


class StaticMeshBakeAdapter(BaseModel):
    """CPU-only high-to-low Cycles texture baking & ORM packing adapter."""

    FEATURE_TYPE = "mesh_bake"

    def __init__(self, vram_requirement: int = 0, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id", "blender_bake"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )

    def _load_model(self) -> Any:
        ok, runtime = is_blender_bake_available()
        if not ok:
            raise RuntimeError(f"Blender Cycles bake unavailable: {runtime}")
        logger.info("StaticMeshBakeAdapter ready (%s)", runtime)
        return {"runtime": runtime}

    def _unload_model(self) -> None:
        return None

    def get_supported_formats(self) -> Dict[str, List[str]]:
        return {"input": ["glb", "gltf", "obj", "ply"], "output": ["glb"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {
            "parameters": {
                "quality": {
                    "type": "string",
                    "default": "balanced",
                    "enum": list(BAKE_QUALITY_PRESETS.keys()),
                    "required": False,
                },
                "resolution": {
                    "type": "integer",
                    "default": 2048,
                    "enum": list(VALID_RESOLUTIONS),
                    "required": False,
                },
                "normal_convention": {
                    "type": "string",
                    "default": "opengl",
                    "enum": list(VALID_NORMAL_CONVENTIONS),
                    "required": False,
                },
                "cage_extrusion": {"type": "number", "default": 0.02, "minimum": 0.001, "maximum": 0.25, "required": False},
                "max_ray_distance": {"type": "number", "default": 0.08, "minimum": 0.005, "maximum": 0.5, "required": False},
                "ao_samples": {"type": "integer", "default": 32, "minimum": 8, "maximum": 128, "required": False},
                "normal_samples": {"type": "integer", "default": 4, "minimum": 1, "maximum": 16, "required": False},
                "ao_distance": {"type": "number", "default": 0.25, "minimum": 0.02, "maximum": 2.0, "required": False},
                "curvature_contrast": {"type": "number", "default": 1.5, "minimum": 0.5, "maximum": 4.0, "required": False},
                "margin_px": {"type": "integer", "default": 16, "minimum": 2, "maximum": 64, "required": False},
                "bit_depth_normal": {"type": "integer", "default": 8, "enum": [8, 16], "required": False},
            }
        }

    def _create_staging_dir(self, workspace_id: Optional[str], operation_id: Optional[str]) -> Path:
        from core.utils.file_utils import get_workspace_storage_manager

        if workspace_id:
            ws_mgr = get_workspace_storage_manager()
            ws_dir = ws_mgr.get_workspace_dir(str(workspace_id))
            bake_root = (ws_dir / "bake").resolve()
            if not bake_root.is_relative_to(ws_dir):
                raise ValueError("Invalid bake workspace path")
            bake_root.mkdir(parents=True, exist_ok=True)
            tag = str(operation_id or uuid.uuid4().hex[:12])
            staging = bake_root / f".staging_{tag}"
            staging.mkdir(parents=True, exist_ok=True)
            return staging
        return self._create_temporary_output_dir(
            "bake",
            workspace_id=workspace_id,
            operation_type="bake",
        )

    def _resolve_sqlite_path(self) -> Optional[Path]:
        db_url = os.environ.get("DATABASE_URL", "").strip()
        if db_url.startswith("sqlite:///"):
            raw = db_url[len("sqlite:///"):]
            if raw and raw != ":memory:":
                return Path(raw)
        elif db_url:
            return None
        data_dir = os.environ.get(
            "DATA_DIR",
            str(Path(__file__).resolve().parents[2] / "storage"),
        )
        return Path(data_dir) / "job_queue.db"

    def _is_cancelled(self, operation_id: Optional[str]) -> bool:
        if os.getppid() == 1:
            return True
        if not operation_id:
            return False
        db_file = self._resolve_sqlite_path()
        if not db_file or not db_file.is_file():
            return False
        try:
            with closing(sqlite3.connect(f"file:{db_file}?mode=ro", uri=True, timeout=0.5)) as conn:
                row = conn.execute(
                    "SELECT execution_status FROM operations WHERE operation_id = ? LIMIT 1",
                    (str(operation_id),),
                ).fetchone()
                return bool(row and str(row[0] or "").strip().lower() == "cancelled")
        except Exception:
            return False

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        high_raw = inputs.get("high_mesh_path")
        low_raw = inputs.get("low_mesh_path") or inputs.get("mesh_path")
        if not high_raw or not Path(str(high_raw)).is_file():
            return {"success": False, "error": "High-poly source mesh is missing.", "error_code": "HIGH_MISSING"}
        if not low_raw or not Path(str(low_raw)).is_file():
            return {"success": False, "error": "Low-poly target mesh is missing.", "error_code": "LOW_MISSING"}

        high_path = Path(str(high_raw)).resolve(strict=True)
        low_path = Path(str(low_raw)).resolve(strict=True)
        workspace_id = inputs.get("workspace_id")
        operation_id = inputs.get("operation_id")
        progress_cb = inputs.get("progress_callback")

        staging_dir = self._create_staging_dir(workspace_id, operation_id)
        last_check = {"ts": 0.0, "cancelled": False}

        def cancel_checker() -> bool:
            now = time.monotonic()
            if now - last_check["ts"] >= 1.0:
                last_check["ts"] = now
                last_check["cancelled"] = self._is_cancelled(operation_id)
            return last_check["cancelled"]

        def report(pct: int, stage: str, msg: str) -> None:
            if callable(progress_cb):
                try:
                    progress_cb(stage, float(pct), msg)
                except Exception:
                    pass

        raw_params = inputs.get("bake_parameters")
        if not isinstance(raw_params, dict):
            raw_params = {}

        try:
            res = run_bake_pipeline(
                high_path=high_path,
                low_path=low_path,
                staging_dir=staging_dir,
                raw_params=raw_params,
                high_asset_id=inputs.get("high_asset_id"),
                low_asset_id=inputs.get("low_asset_id"),
                progress_callback=report,
                cancel_checker=cancel_checker,
            )
            return {
                "success": True,
                "output_mesh_path": res["baked_glb"],
                "mesh_path": res["baked_glb"],
                "bake_result": {
                    "staging_dir": str(staging_dir),
                    "staged_glb_path": res["baked_glb"],
                    "staged_thumb_path": res["thumb"],
                    "staged_maps": res["maps"],
                    "qa": res["qa"],
                    "metadata": res["metadata"],
                },
            }
        except InterruptedError as cancel_exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "cancelled": True, "error": str(cancel_exc), "error_code": "CANCELLED"}
        except BakePreflightError as pre_exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "error": str(pre_exc), "error_code": pre_exc.error_code}
        except Exception as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            logger.exception("StaticMeshBakeAdapter failed")
            return {"success": False, "error": str(exc), "error_code": "BAKE_FAILED"}

"""Thin scheduler-managed CPU adapter for static-mesh Collision Generation."""

from __future__ import annotations

import logging
import os
import shutil
import uuid
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, List, Optional

from core.models.base import BaseModel
from services.collision_service import (
    COACD_VERSION,
    COLLISION_METHODS,
    METHOD_PARAMETER_SCHEMAS,
    CollisionPreflightError,
    SUPPORTED_COLLISION_EXTS,
    generate_collision_artifact,
)

logger = logging.getLogger(__name__)


class StaticMeshCollisionAdapter(BaseModel):
    """CPU-only static mesh collision adapter (CoACD 1.0.14 / Trimesh hulls & primitives)."""

    FEATURE_TYPE = "mesh_collision"

    def __init__(self, vram_requirement: int = 0, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id", "coacd_collision"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )

    def _load_model(self) -> Any:
        import coacd
        import trimesh

        coacd.set_log_level("error")
        logger.info(
            "StaticMeshCollisionAdapter ready (coacd=%s, trimesh=%s)",
            COACD_VERSION,
            trimesh.__version__,
        )
        return {"coacd_version": COACD_VERSION, "trimesh_version": str(trimesh.__version__)}

    def _unload_model(self) -> None:
        return None

    def get_supported_formats(self) -> Dict[str, List[str]]:
        inputs = sorted(ext.lstrip(".") for ext in SUPPORTED_COLLISION_EXTS)
        return {"input": inputs, "output": ["glb"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        params: Dict[str, Any] = {
            "method": {
                "type": "string",
                "default": "convex_decomposition",
                "enum": list(COLLISION_METHODS.keys()),
                "required": False,
            },
            "quality": {
                "type": "string",
                "default": "balanced",
                "enum": ["fast", "balanced", "precise", "custom"],
                "required": False,
            },
        }
        for spec in METHOD_PARAMETER_SCHEMAS["convex_decomposition"]:
            entry: Dict[str, Any] = {
                "type": "string" if spec["type"] == "enum" else spec["type"],
                "default": spec["default"],
                "required": False,
            }
            if "min" in spec:
                entry["minimum"] = spec["min"]
            if "max" in spec:
                entry["maximum"] = spec["max"]
            if "options" in spec:
                entry["enum"] = list(spec["options"])
            params[spec["key"]] = entry
        for spec in METHOD_PARAMETER_SCHEMAS["primitive_proxy"]:
            if spec["key"] not in params:
                entry = {
                    "type": "string" if spec["type"] == "enum" else spec["type"],
                    "default": spec["default"],
                    "required": False,
                }
                if "min" in spec:
                    entry["minimum"] = spec["min"]
                if "max" in spec:
                    entry["maximum"] = spec["max"]
                if "options" in spec:
                    entry["enum"] = list(spec["options"])
                params[spec["key"]] = entry
        return {"parameters": params}

    def _create_staging_dir(self, workspace_id: Optional[str], operation_id: Optional[str]) -> Path:
        from core.utils.file_utils import get_workspace_storage_manager

        if workspace_id:
            ws_mgr = get_workspace_storage_manager()
            ws_dir = ws_mgr.get_workspace_dir(str(workspace_id))
            col_root = (ws_dir / "collision").resolve()
            if not col_root.is_relative_to(ws_dir):
                raise ValueError("Invalid collision workspace path")
            col_root.mkdir(parents=True, exist_ok=True)
            tag = str(operation_id or uuid.uuid4().hex[:12])
            staging = col_root / f".staging_{tag}"
            staging.mkdir(parents=True, exist_ok=True)
            return staging
        return self._create_temporary_output_dir(
            "collision",
            workspace_id=workspace_id,
            operation_type="collision",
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
            import sqlite3

            with closing(sqlite3.connect(f"file:{db_file}?mode=ro", uri=True, timeout=0.5)) as conn:
                row = conn.execute(
                    "SELECT execution_status FROM operations WHERE operation_id = ? LIMIT 1",
                    (str(operation_id),),
                ).fetchone()
                if not row:
                    return False
                return str(row[0] or "").strip().lower() == "cancelled"
        except Exception:
            return False

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        mesh_path_raw = inputs.get("mesh_path")
        if not mesh_path_raw or not Path(str(mesh_path_raw)).is_file():
            return {"success": False, "error": "Source mesh file is missing.", "error_code": "SOURCE_MISSING"}

        source_path = Path(str(mesh_path_raw)).resolve(strict=True)
        workspace_id = inputs.get("workspace_id")
        operation_id = inputs.get("operation_id")
        progress_cb = inputs.get("progress_callback")

        staging_dir = self._create_staging_dir(workspace_id, operation_id)
        last_check = {"ts": 0.0, "cancelled": False}

        def cancel_checker() -> bool:
            import time

            now = time.monotonic()
            if now - last_check["ts"] >= 1.0:
                last_check["ts"] = now
                last_check["cancelled"] = self._is_cancelled(operation_id)
            return last_check["cancelled"]

        def report(pct: float, stage: str, msg: str) -> None:
            if callable(progress_cb):
                try:
                    progress_cb(stage, float(pct), msg)
                except Exception:
                    pass

        raw_params = inputs.get("collision_parameters")
        if not isinstance(raw_params, dict):
            raw_params = None

        try:
            col_result = generate_collision_artifact(
                source_path=source_path,
                staging_dir=staging_dir,
                method=str(inputs.get("collision_method") or "convex_decomposition"),
                quality=inputs.get("collision_quality"),
                parameters=raw_params,
                progress_callback=report,
                cancel_checker=cancel_checker,
            )
        except InterruptedError as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "cancelled": True, "error": str(exc), "error_code": "CANCELLED"}
        except CollisionPreflightError as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "error": str(exc), "error_code": exc.error_code}
        except TimeoutError as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            return {"success": False, "error": str(exc), "error_code": "COLLISION_TIMEOUT"}
        except Exception as exc:
            shutil.rmtree(staging_dir, ignore_errors=True)
            logger.exception("Collision generation failed for %s", source_path)
            return {"success": False, "error": str(exc), "error_code": "COLLISION_GENERATION_FAILED"}

        glb_path = col_result["staged_glb_path"]
        return {
            "success": True,
            "collision_result": col_result,
            "output_mesh_path": glb_path,
            "mesh_path": glb_path,
            "output_path": glb_path,
            "generation_info": {
                "method": col_result["method"],
                "quality": col_result["quality"],
                "part_count": col_result["metrics"]["part_count"],
                "qa_status": col_result["qa_status"],
                "elapsed_ms": col_result["metrics"]["elapsed_ms"],
            },
        }

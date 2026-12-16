"""
Thin ForMesh3D integration adapter for vendored TaoFlowForge.

Calls upstream TaoFlowForgePipeline.iter_run() directly and preserves predicted
Stage-2 topology plus upstream hole-fill/orientation repair and normalized
geometry-only GLB export. Upstream requires CUDA and local checkpoints; no
weights are downloaded at runtime.
"""

from __future__ import annotations

import contextlib
import json
import logging
import shutil
import tempfile
from dataclasses import replace
from pathlib import Path
from typing import Any, Dict, Optional

import torch
import trimesh

from core.models.base import BaseModel
from core.utils.upstream import resolve_pretrained, use_thirdparty
from ..trellis2_mesh_validation import validate_mesh_arrays

logger = logging.getLogger(__name__)

_MODEL_KEY = "Taobao3D/TaoFlowForge"
_CHECKPOINTS = ("stage0.pt", "stage1.pt", "stage2.pt")
_DINO_DIR = "dinov3-vitl16-pretrain-lvd1689m"
_RMBG_DIRS = ("RMBG-2.0", "RMBG-1.4", "briaai/RMBG-2.0", "briaai/RMBG-1.4")
_IMAGE_SIZE = 1024


def _non_empty_dir(path: Path) -> bool:
    return path.is_dir() and any(path.iterdir())


def _first_local_dir(roots: tuple[Path, ...], names: tuple[str, ...]) -> Optional[Path]:
    for root in roots:
        for name in names:
            candidate = root / name
            if _non_empty_dir(candidate):
                return candidate
    return None


class TaoFlowForgeImageToRawMeshAdapter(BaseModel):
    """TaoFlowForge — progressive native mesh image-to-3D (geometry only)."""

    MODEL_KEY = _MODEL_KEY
    FEATURE_TYPE = "image_to_3d"

    def __init__(self, vram_requirement: int, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )
        self._pipeline: Any = None
        self._stage_configs: Optional[tuple[Any, Any, Any]] = None
        self.device: Optional[str] = None
        self._offload = "on"
        self.native_topology = True
        self.version = "1.0"

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    def _require_cuda_device(self) -> int:
        if not torch.cuda.is_available() or self.gpu_id is None:
            raise RuntimeError(
                "TaoFlowForge requires a CUDA-capable GPU; CPU-only execution is not supported."
            )
        gpu_idx = int(self.gpu_id)
        torch.cuda.set_device(gpu_idx)
        return gpu_idx

    def _resolve_offload(self) -> str:
        strategy = str((self.resource_plan or {}).get("strategy") or "")
        if not strategy:
            return "on"
        return "off" if strategy in {"single_gpu", "multi_gpu"} else "on"

    def _apply_requested_offload(self, inputs: Dict[str, Any]) -> Optional[str]:
        """Honor an explicit offload request before upstream stages load."""
        mode = inputs.get("offload")
        if mode is None:
            return None
        mode = str(mode)
        if mode not in {"auto", "on", "off"}:
            return f"offload must be one of auto/on/off, got {mode!r}"
        if mode == "auto":
            return None
        pipeline = self._pipeline
        if mode == "off" and self._resolve_offload() == "on":
            logger.warning("offload=off requested despite a low-VRAM scheduler plan")
        # Upstream applies the new mode on the next iter_run (stages load lazily).
        pipeline.offload = mode
        pipeline._offload_enabled = mode == "on"
        self._offload = mode
        return None

    def _resolve_weights(self) -> tuple[Path, Optional[Path], Optional[Path]]:
        weights_path = (
            Path(self.model_path).resolve()
            if self.model_path
            else resolve_pretrained(self.MODEL_KEY).resolve()
        )
        missing = [name for name in _CHECKPOINTS if not (weights_path / name).is_file()]
        if missing:
            raise FileNotFoundError(
                f"TaoFlowForge checkpoints missing in {weights_path}: {missing}"
            )
        roots = tuple(dict.fromkeys((weights_path, weights_path.parent, weights_path.parent.parent)))
        dino = _first_local_dir(roots, (_DINO_DIR,))
        rembg = _first_local_dir(roots, _RMBG_DIRS)
        return weights_path, dino, rembg

    def _load_model(self) -> Any:
        from core.utils.runtime_compat import get_backend_torchvision_fix

        gpu_idx = self._require_cuda_device()
        get_backend_torchvision_fix().apply_fix()
        weights_path, dino_dir, rembg_dir = self._resolve_weights()
        self._offload = self._resolve_offload()
        device = f"cuda:{gpu_idx}"

        with use_thirdparty(self.MODEL_KEY, chdir=False):
            from taoflowforge.config import (
                InferenceConfig,
                Stage0Config,
                Stage1Config,
                Stage2Config,
            )
            from taoflowforge.pipeline import TaoFlowForgePipeline

            config = InferenceConfig(
                stage0=Stage0Config(checkpoint=weights_path / "stage0.pt"),
                stage1=Stage1Config(checkpoint=weights_path / "stage1.pt"),
                stage2=Stage2Config(checkpoint=weights_path / "stage2.pt"),
                dino_checkpoint=dino_dir,
                rembg_model=rembg_dir,
                offload=self._offload,
                fill_holes=True,
                image_size=_IMAGE_SIZE,
                output_dir=Path(tempfile.gettempdir()) / "taoflowforge",
            )
            pipeline = TaoFlowForgePipeline.from_config(config, device=device)
            self._stage_configs = (config.stage0, config.stage1, config.stage2)

        self._pipeline = self.model = pipeline
        self.device = device
        logger.info(
            "TaoFlowForge pipeline ready: device=%s offload=%s dino=%s rembg=%s",
            device, self._offload, bool(dino_dir), bool(rembg_dir),
        )
        return pipeline

    def _unload_model(self) -> None:
        if self._pipeline is not None:
            with contextlib.suppress(Exception):
                self._pipeline.close()
        self._pipeline = None
        self._stage_configs = None
        self.model = None
        self.device = None
        self._offload = "on"
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    # ── Inference & export ────────────────────────────────────────────────────

    def _apply_request_config(self, inputs: Dict[str, Any]) -> tuple[bool, str]:
        """Apply per-request stage settings to the loaded pipeline configs."""
        if self._stage_configs is None or self._pipeline is None:
            return False, "TaoFlowForge pipeline configs are not loaded"
        base0, base1, base2 = self._stage_configs
        raw0 = inputs.get("stage0") or {}
        raw1 = inputs.get("stage1") or {}
        raw2 = inputs.get("stage2") or {}
        try:
            stage0 = replace(
                base0,
                num_steps=int(raw0.get("num_steps", base0.num_steps)),
                cfg_scale=float(raw0.get("cfg_scale", base0.cfg_scale)),
                occupancy_threshold=float(
                    raw0.get("occupancy_threshold", base0.occupancy_threshold)
                ),
            )
            stage1 = replace(
                base1,
                num_steps=int(raw1.get("num_steps", base1.num_steps)),
                cfg_scale=float(raw1.get("cfg_scale", base1.cfg_scale)),
                occupancy_threshold=float(
                    raw1.get("occupancy_threshold", base1.occupancy_threshold)
                ),
            )
            stage2 = replace(
                base2,
                num_steps=int(raw2.get("num_steps", base2.num_steps)),
                cfg_scale=float(raw2.get("cfg_scale", base2.cfg_scale)),
                edge_threshold=float(raw2.get("edge_threshold", base2.edge_threshold)),
            )
        except (TypeError, ValueError) as error:
            return False, f"Invalid TaoFlowForge stage parameters: {error}"
        for name, value in (
            ("stage0.occupancy_threshold", stage0.occupancy_threshold),
            ("stage1.occupancy_threshold", stage1.occupancy_threshold),
            ("stage2.edge_threshold", stage2.edge_threshold),
        ):
            if not 0.0 < value < 1.0:
                return False, f"{name} must lie strictly between 0 and 1, got {value}"
        offload_error = self._apply_requested_offload(inputs)
        if offload_error:
            return False, offload_error
        self._pipeline.stage0_config = stage0
        self._pipeline.stage1_config = stage1
        self._pipeline.stage2_config = stage2
        return True, ""

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        if self._pipeline is None:
            return {"success": False, "error": "TaoFlowForge pipeline not loaded"}
        image_path = inputs.get("image_path") or inputs.get("image")
        if not image_path or not Path(image_path).is_file():
            return {"success": False, "error": f"Input image not found: {image_path}"}

        raw_seed = inputs.get("seed")
        seed = 42 if raw_seed is None else int(raw_seed)
        if not 0 <= seed < 2**32:
            return {"success": False, "error": f"seed must lie in [0, 2**32), got {seed}"}
        config_ok, config_error = self._apply_request_config(inputs)
        if not config_ok:
            return {"success": False, "error": config_error}
        fill_holes = bool(inputs.get("fill_holes", True))

        progress_cb = inputs.get("progress_callback")

        def _report(stage: str, fraction: float, message: str) -> None:
            if callable(progress_cb):
                progress_cb(stage, fraction, message)

        workdir = self._create_temporary_output_dir(
            "taoflowforge",
            workspace_id=inputs.get("workspace_id"),
            operation_type=inputs.get("operation_type"),
        )
        workdir.mkdir(parents=True, exist_ok=True)
        try:
            _report("inference", 0.05, "Running TaoFlowForge stages 0-2")
            result = None
            stage_fractions = {0: 0.3, 1: 0.55, 2: 0.75}
            with torch.no_grad():
                for update in self._pipeline.iter_run(
                    image_path,
                    output_dir=workdir,
                    seed=seed,
                    fill_holes=fill_holes,
                    show_progress=False,
                ):
                    if update.result is not None:
                        result = update.result
                    elif update.stage in stage_fractions:
                        _report("inference", stage_fractions[update.stage], update.message)

            if result is None or not result.glb_path or not Path(result.glb_path).is_file():
                return {"success": False, "error": "TaoFlowForge produced no GLB mesh"}

            _report("export", 0.9, "Copying and verifying geometry-only GLB")
            out = self.get_versioned_output_path(
                inputs.get("workspace_id"), inputs.get("operation_type"), ".glb"
            )
            out.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(str(result.glb_path), str(out))
                if not out.is_file() or out.stat().st_size == 0:
                    raise RuntimeError(f"TaoFlowForge: exported GLB missing or empty ({out})")
                reloaded = trimesh.load(str(out), force="mesh", process=False)
                stats = validate_mesh_arrays(
                    reloaded.vertices,
                    reloaded.faces,
                    stage="TaoFlowForge GLB",
                    check_domain_box=False,
                )
            except Exception:
                out.unlink(missing_ok=True)
                raise

            metadata: Dict[str, Any] = {}
            metadata_path = getattr(result, "metadata_path", None)
            if metadata_path and Path(metadata_path).is_file():
                try:
                    metadata = json.loads(Path(metadata_path).read_text(encoding="utf-8"))
                except Exception:
                    logger.warning("TaoFlowForge metadata unreadable: %s", metadata_path)

            resolved_out = str(out.resolve())
            _report("complete", 1.0, "TaoFlowForge inference complete")
            return {
                "success": True,
                "output_mesh_path": resolved_out,
                "mesh_path": resolved_out,
                "actual_face_count": stats["face_count"],
                "actual_vertex_count": stats["vertex_count"],
                "generation_info": {
                    "seed": seed,
                    "offload": self._pipeline.offload,
                    "low_vram": bool(self._pipeline._offload_enabled),
                    "fill_holes": fill_holes,
                    "image_size": _IMAGE_SIZE,
                    "stage_steps": {
                        "stage0": self._pipeline.stage0_config.num_steps,
                        "stage1": self._pipeline.stage1_config.num_steps,
                        "stage2": self._pipeline.stage2_config.num_steps,
                    },
                    "stage_cfg_scale": {
                        "stage0": self._pipeline.stage0_config.cfg_scale,
                        "stage1": self._pipeline.stage1_config.cfg_scale,
                        "stage2": self._pipeline.stage2_config.cfg_scale,
                    },
                    "native_topology": True,
                    "topology_source": "predicted_stage2",
                    "geometry_only_glb": True,
                    "stages": metadata.get("stages"),
                    "postprocess": metadata.get("postprocess"),
                    "normalization": metadata.get("normalization"),
                },
            }
        finally:
            shutil.rmtree(workdir, ignore_errors=True)

    # ── Schema & metadata ─────────────────────────────────────────────────────

    def get_supported_formats(self) -> Dict[str, list[str]]:
        return {"input": ["png", "jpg", "jpeg", "webp"], "output": ["glb"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {"parameters": {}}

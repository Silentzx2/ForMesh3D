"""
Thin ForMesh3D integration adapter for vendored Pixal3D.

Calls upstream Pixal3DImageTo3DPipeline.run() and o_voxel.postprocess.to_glb()
directly, preserving the camera-aware projection conditioning and native PBR GLB
output. Upstream Pixal3D requires CUDA (hardcoded CUDA transfers/syncs), but
supports native low-VRAM CPU offload between stages via pipeline.low_vram.
"""

from __future__ import annotations

import gc
import logging
import math
import os
from pathlib import Path
from typing import Any, Dict, Optional

import torch

from core.models.base import BaseModel
from core.utils.upstream import load_thirdparty_script, resolve_pretrained, use_thirdparty
from ..trellis2.trellis2_adapter import _load_image, _resolve_texture_size
from ..trellis2_mesh_validation import validate_mesh_arrays

logger = logging.getLogger(__name__)

_MODEL_KEY = "Pixal3D"
_AABB = [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]
_UPSTREAM_IMAGE_RESOLUTION = 512
_MESH_SCALE = 1.0
_EXTEND_PIXEL = 0
_DEFAULT_FOV_DEGREES = round(math.degrees(0.8575560450553894), 2)
_MIN_FOV_DEGREES = 10.0
_MAX_FOV_DEGREES = 120.0
_VALID_PIPELINE_TYPES = ("1024_cascade", "1536_cascade")
_DECIMATION_TARGET = 1000000
# Official inference.py overrides; upstream pipeline.json defaults are not shipped.
_SAMPLER_DEFAULTS = {
    "sparse_structure_sampler_params": {
        "steps": 12, "guidance_strength": 7.5,
        "guidance_rescale": 0.7, "rescale_t": 5.0,
    },
    "shape_slat_sampler_params": {
        "steps": 12, "guidance_strength": 7.5,
        "guidance_rescale": 0.5, "rescale_t": 3.0,
    },
    "tex_slat_sampler_params": {
        "steps": 12, "guidance_strength": 1.0,
        "guidance_rescale": 0.0, "rescale_t": 3.0,
    },
}
_GLB_ROTATION = [
    [-1.0, 0.0, 0.0, 0.0],
    [0.0, 0.0, -1.0, 0.0],
    [0.0, -1.0, 0.0, 0.0],
    [0.0, 0.0, 0.0, 1.0],
]


def _release_cuda_memory() -> None:
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def _condition_models(pipeline: Any):
    return (
        getattr(pipeline, "image_cond_model_ss", None),
        getattr(pipeline, "image_cond_model_shape_512", None),
        getattr(pipeline, "image_cond_model_shape_1024", None),
        getattr(pipeline, "image_cond_model_tex_1024", None),
    )


def _configure_pixal3d_backends(gpu_id: int):
    """Configure Pixal3D sparse backends while keeping sm >= 80 native."""
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

    props = torch.cuda.get_device_properties(gpu_id)
    total_vram_gb = props.total_memory / (1024 ** 3)
    is_pre_ampere = torch.cuda.get_device_capability(gpu_id)[0] < 8

    if not os.environ.get("SPARSE_CONV_BACKEND"):
        try:
            from flex_gemm.ops.spconv import sparse_submanifold_conv3d  # noqa: F401
            has_flex_gemm_spconv = True
        except Exception:
            has_flex_gemm_spconv = False
        if is_pre_ampere or not has_flex_gemm_spconv:
            os.environ["SPARSE_CONV_BACKEND"] = "spconv"

    if is_pre_ampere:
        os.environ.setdefault("ATTN_BACKEND", "sdpa")
        if not os.environ.get("SPARSE_ATTN_BACKEND"):
            try:
                import xformers  # noqa: F401
                os.environ["SPARSE_ATTN_BACKEND"] = "xformers"
            except ImportError:
                pass

    return is_pre_ampere, total_vram_gb


def _preload_naf(pipeline: Any) -> None:
    for model in _condition_models(pipeline):
        if model is not None and getattr(model, "use_naf_upsample", False):
            model._load_naf()


class Pixal3DImageToRawMeshAdapter(BaseModel):
    """Pixal3D — camera-aware image-to-3D with native PBR GLB output."""

    MODEL_KEY = _MODEL_KEY
    FEATURE_TYPE = "image_to_3d"
    CONFIG_FILE = "pipeline.json"

    def __init__(self, vram_requirement: int, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )
        self._pipeline: Any = None
        self._inference_api: Any = None
        self.device: Optional[str] = None
        self._default_low_vram = True
        self.version = "2.0"

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    def _resolve_pipeline_dir(self) -> Path:
        weights_dir = Path(self.model_path) if self.model_path else resolve_pretrained(self.MODEL_KEY)
        if not (weights_dir / self.CONFIG_FILE).is_file():
            raise FileNotFoundError(
                f"Pixal3D checkpoint config '{self.CONFIG_FILE}' not found under {weights_dir}"
            )
        return weights_dir

    def _require_cuda_device(self) -> int:
        if not torch.cuda.is_available() or self.gpu_id is None:
            raise RuntimeError(
                "Pixal3D requires a CUDA-capable GPU; CPU-only execution is not supported by upstream Pixal3D."
            )
        gpu_idx = int(self.gpu_id)
        torch.cuda.set_device(gpu_idx)
        return gpu_idx

    def _resolve_low_vram(self, pipeline: Any, total_vram_gb: float) -> bool:
        strategy = str((self.resource_plan or {}).get("strategy") or "")
        if strategy == "single_gpu_low_vram" or total_vram_gb < 20.0:
            return True
        return bool(getattr(pipeline, "low_vram", False))

    def _apply_low_vram(self, inputs: Dict[str, Any]) -> bool:
        raw = inputs.get("low_vram")
        target = self._default_low_vram if raw is None else bool(raw)
        if self._pipeline is None:
            return target
        if bool(getattr(self._pipeline, "low_vram", False)) != target:
            dev = torch.device(self.device or f"cuda:{self.gpu_id or 0}")
            self._pipeline.low_vram = False
            if target:
                self._pipeline.to(torch.device("cpu"))
                for model in _condition_models(self._pipeline):
                    if model is not None:
                        model.cpu()
                _release_cuda_memory()
                self._pipeline.low_vram = True
                self._pipeline.to(dev)
            else:
                self._pipeline.to(dev)
                for model in _condition_models(self._pipeline):
                    if model is not None:
                        model.to(dev)
        return target

    def _load_model(self) -> Any:
        from core.utils.runtime_compat import get_backend_torchvision_fix

        gpu_idx = self._require_cuda_device()
        get_backend_torchvision_fix().apply_fix()
        _, total_vram_gb = _configure_pixal3d_backends(gpu_idx)
        pipeline_dir = self._resolve_pipeline_dir()
        device = f"cuda:{gpu_idx}"

        with use_thirdparty(self.MODEL_KEY, chdir=False):
            inference_api = load_thirdparty_script(self.MODEL_KEY, "inference.py")
            from pixal3d.pipelines import Pixal3DImageTo3DPipeline

            pipeline = Pixal3DImageTo3DPipeline.from_pretrained(str(pipeline_dir))
            local_dino = pipeline_dir.parent / "dinov3-vitl16-pretrain-lvd1689m"
            dino_override = (
                str(local_dino) if local_dino.is_dir() and any(local_dino.iterdir()) else None
            )
            cond_models = {}
            for name, config in inference_api.IMAGE_COND_CONFIGS.items():
                config = dict(config)
                if dino_override:
                    config["model_name"] = dino_override
                cond_models[name] = inference_api.build_image_cond_model(config)
            pipeline.image_cond_model_ss = cond_models["ss"]
            pipeline.image_cond_model_shape_512 = cond_models["shape_512"]
            pipeline.image_cond_model_shape_1024 = cond_models["shape_1024"]
            pipeline.image_cond_model_tex_1024 = cond_models["tex_1024"]

            self._default_low_vram = self._resolve_low_vram(pipeline, total_vram_gb)
            pipeline.low_vram = self._default_low_vram
            if self._default_low_vram:
                _preload_naf(pipeline)
                pipeline.to(torch.device(device))
            else:
                pipeline.to(torch.device(device))
                for model in _condition_models(pipeline):
                    if model is not None:
                        model.to(torch.device(device))
                _preload_naf(pipeline)

        self._pipeline = self.model = pipeline
        self._inference_api = inference_api
        self.device = device
        logger.info(
            "Pixal3D pipeline ready: device=%s low_vram=%s", device, self._default_low_vram
        )
        return pipeline

    def _unload_model(self) -> None:
        self._pipeline = None
        self._inference_api = None
        self.model = None
        self.device = None
        self._default_low_vram = True
        _release_cuda_memory()

    # ── Inference & export ────────────────────────────────────────────────────

    def _camera_params(self, inputs: Dict[str, Any]) -> Dict[str, float]:
        raw = inputs.get("fov_degrees")
        fov_degrees = _DEFAULT_FOV_DEGREES if raw is None else float(raw)
        if not math.isfinite(fov_degrees) or not (
            _MIN_FOV_DEGREES <= fov_degrees <= _MAX_FOV_DEGREES
        ):
            raise ValueError(
                f"fov_degrees must be finite and between {_MIN_FOV_DEGREES} and "
                f"{_MAX_FOV_DEGREES}, got {fov_degrees!r}"
            )
        camera_angle_x = math.radians(fov_degrees)
        inference_api = self._inference_api or load_thirdparty_script(self.MODEL_KEY, "inference.py")
        distance = inference_api.distance_from_fov(
            camera_angle_x,
            torch.tensor([-1.0, 0.0, 0.0]),
            torch.tensor(
                [
                    0.0 - _EXTEND_PIXEL,
                    _UPSTREAM_IMAGE_RESOLUTION - 1.0 + _EXTEND_PIXEL,
                ]
            ),
            _MESH_SCALE,
            _UPSTREAM_IMAGE_RESOLUTION,
        )["distance_from_x"]
        return {
            "camera_angle_x": float(camera_angle_x),
            "distance": float(distance),
            "mesh_scale": _MESH_SCALE,
        }

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        if self._pipeline is None:
            return {"success": False, "error": "Pixal3D pipeline not loaded"}
        image_path = inputs.get("image_path") or inputs.get("image")
        if not image_path or not Path(image_path).is_file():
            return {"success": False, "error": f"Input image not found: {image_path}"}

        gpu_idx = self._require_cuda_device()
        progress_cb = inputs.get("progress_callback")

        def _report(stage: str, frac: float, msg: str) -> None:
            if callable(progress_cb):
                progress_cb(stage, frac, msg)

        raw_seed = inputs.get("seed")
        seed = 42 if raw_seed is None else int(raw_seed)
        low_vram = self._apply_low_vram(inputs)

        raw_pipeline_type = inputs.get("pipeline_type")
        if raw_pipeline_type in (None, ""):
            legacy_resolution = inputs.get("resolution")
            if legacy_resolution not in (None, ""):
                raw_pipeline_type = f"{int(legacy_resolution)}_cascade"
            else:
                raw_pipeline_type = f"{1024 if low_vram else 1536}_cascade"
        pipeline_type = str(raw_pipeline_type)
        if pipeline_type not in _VALID_PIPELINE_TYPES:
            return {
                "success": False,
                "error": (
                    f"Invalid Pixal3D pipeline_type '{pipeline_type}'; "
                    f"expected one of {list(_VALID_PIPELINE_TYPES)}"
                ),
            }

        max_num_tokens = int(inputs.get("max_num_tokens") or 49152)
        raw_preprocess = inputs.get("preprocess_image")
        preprocess_image = True if raw_preprocess is None else bool(raw_preprocess)
        texture_size = _resolve_texture_size(inputs)
        sparse_sampler = {
            **_SAMPLER_DEFAULTS["sparse_structure_sampler_params"],
            **dict(inputs.get("sparse_structure_sampler_params") or {}),
        }
        shape_sampler = {
            **_SAMPLER_DEFAULTS["shape_slat_sampler_params"],
            **dict(inputs.get("shape_slat_sampler_params") or {}),
        }
        tex_sampler = {
            **_SAMPLER_DEFAULTS["tex_slat_sampler_params"],
            **dict(inputs.get("tex_slat_sampler_params") or {}),
        }
        camera_params = self._camera_params(inputs)

        _report("loading_inputs", 0.1, "Loading input image")
        image = _load_image(str(image_path))
        logger.info(
            "Pixal3D inference: pipeline_type=%s fov=%.2f deg seed=%s low_vram=%s",
            pipeline_type,
            math.degrees(camera_params["camera_angle_x"]),
            seed,
            low_vram,
        )

        try:
            with use_thirdparty(self.MODEL_KEY, chdir=False):
                import o_voxel

                _report("inference", 0.25, f"Running Pixal3D ({pipeline_type})")
                with torch.no_grad():
                    outputs = self._pipeline.run(
                        image,
                        camera_params=camera_params,
                        seed=seed,
                        sparse_structure_sampler_params=sparse_sampler,
                        shape_slat_sampler_params=shape_sampler,
                        tex_slat_sampler_params=tex_sampler,
                        preprocess_image=preprocess_image,
                        return_latent=True,
                        pipeline_type=pipeline_type,
                        max_num_tokens=max_num_tokens,
                    )
                mesh_list, (_, _, resolution) = outputs
                mesh = mesh_list[0] if mesh_list else None
                if mesh is None:
                    return {"success": False, "error": "Pixal3D produced no mesh"}

                _report("postprocess", 0.75, "Extracting PBR GLB via O-Voxel")
                import numpy as np

                glb = o_voxel.postprocess.to_glb(
                    vertices=mesh.vertices,
                    faces=mesh.faces,
                    attr_volume=mesh.attrs,
                    coords=mesh.coords,
                    attr_layout=self._pipeline.pbr_attr_layout,
                    grid_size=resolution,
                    aabb=_AABB,
                    decimation_target=_DECIMATION_TARGET,
                    texture_size=texture_size,
                    remesh=True,
                    remesh_band=1,
                    remesh_project=0,
                    use_tqdm=False,
                )
                glb.apply_transform(np.array(_GLB_ROTATION, dtype=np.float64))
        finally:
            _release_cuda_memory()

        _report("export", 0.9, "Exporting and verifying PBR GLB")
        out = self.get_versioned_output_path(
            inputs.get("workspace_id"), inputs.get("operation_type"), ".glb"
        )
        glb.export(str(out), extension_webp=True)
        if not out.is_file() or out.stat().st_size == 0:
            raise RuntimeError(f"Pixal3D: exported GLB missing or empty ({out})")
        import trimesh

        reloaded = trimesh.load(str(out), force="mesh", process=False)
        stats = validate_mesh_arrays(
            reloaded.vertices, reloaded.faces, stage="Pixal3D GLB", check_domain_box=False
        )
        if getattr(getattr(reloaded, "visual", None), "material", None) is None:
            raise RuntimeError("Pixal3D: exported GLB is missing PBR material")
        resolved_out = str(out.resolve())
        return {
            "success": True,
            "output_mesh_path": resolved_out,
            "mesh_path": resolved_out,
            "textured_mesh_path": resolved_out,
            "texture_enabled": True,
            "actual_face_count": stats["face_count"],
            "actual_vertex_count": stats["vertex_count"],
            "generation_info": {
                "seed": seed,
                "gpu_id": gpu_idx,
                "pipeline_type": pipeline_type,
                "max_num_tokens": max_num_tokens,
                "preprocess_image": preprocess_image,
                "low_vram": low_vram,
                "texture_resolution": texture_size,
                "generate_texture": True,
                "decimation_target": _DECIMATION_TARGET,
                "remesh": True,
                "fov_degrees": round(math.degrees(camera_params["camera_angle_x"]), 4),
                "camera_angle_x": camera_params["camera_angle_x"],
                "camera_distance": camera_params["distance"],
                "mesh_scale": camera_params["mesh_scale"],
                "effective_geometry_resolution": int(resolution),
                "effective_geometry_resolution_status": "pipeline_latent_resolution",
                "sparse_structure_sampler_params": sparse_sampler,
                "shape_slat_sampler_params": shape_sampler,
                "tex_slat_sampler_params": tex_sampler,
            },
        }

    # ── Schema & metadata ─────────────────────────────────────────────────────

    def get_supported_formats(self) -> Dict[str, list[str]]:
        return {"input": ["png", "jpg", "jpeg", "webp"], "output": ["glb"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {"parameters": {}}

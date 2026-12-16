"""
Thin ForMesh3D integration adapter for vendored TRELLIS.2.

Supports:
  - Trellis2ImageTo3DAdapter: Trellis2ImageTo3DPipeline.run() + o_voxel.postprocess.to_glb()
  - Trellis2ImageMeshPaintingAdapter: Trellis2TexturingPipeline.run()
"""

from __future__ import annotations

import gc
import logging
import os
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import torch

from core.models.base import BaseModel
from core.utils.upstream import resolve_pretrained, use_thirdparty
from ..trellis2_mesh_validation import validate_mesh_arrays

logger = logging.getLogger(__name__)

_AABB = [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]


def _resolve_seed(inputs: Dict[str, Any], default: int = 42) -> int:
    raw = inputs.get("seed")
    return default if raw is None else int(raw)


def _resolve_texture_size(inputs: Dict[str, Any], default: int = 2048) -> int:
    raw = inputs.get("texture_size") or inputs.get("texture_resolution")
    if raw is None or raw == "":
        return default
    if isinstance(raw, str):
        key = raw.strip().upper()
        if key.endswith("K") and key[:-1].isdigit():
            return int(key[:-1]) * 1024
    return int(raw)


def _load_image(image_path: str) -> Any:
    from PIL import Image

    with Image.open(image_path) as img:
        has_alpha = img.mode in ("RGBA", "LA") or (
            img.mode == "P" and "transparency" in getattr(img, "info", {})
        )
        return img.convert("RGBA") if has_alpha else img.convert("RGB")


def _configure_trellis2_backends(gpu_id: int) -> Tuple[bool, float]:
    """Configure TRELLIS.2 attention/sparse-conv backends without breaking sm >= 80."""
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

    props = torch.cuda.get_device_properties(gpu_id)
    total_vram_gb = props.total_memory / (1024 ** 3)
    is_pre_ampere = torch.cuda.get_device_capability(gpu_id)[0] < 8

    if not os.environ.get("SPARSE_CONV_BACKEND"):
        try:
            from flex_gemm.ops.spconv import sparse_submanifold_conv3d  # noqa: F401
            has_flex_gemm_spconv = True
        except (ImportError, AttributeError):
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


def _release_cuda_memory() -> None:
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


class _Trellis2BaseAdapter(BaseModel):
    """Shared lifecycle, device placement, and checkpoint resolution for TRELLIS.2."""

    MODEL_KEY = "TRELLIS.2"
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
        self.device: Optional[str] = None
        self._default_low_vram: bool = True
        self.version = "2.0"

    def _resolve_pipeline_dir(self) -> Path:
        weights_dir = Path(self.model_path) if self.model_path else resolve_pretrained(self.MODEL_KEY)
        sub_dir = weights_dir / "TRELLIS.2-4B"
        pipeline_dir = sub_dir if (sub_dir / self.CONFIG_FILE).is_file() else weights_dir
        if not (pipeline_dir / self.CONFIG_FILE).is_file():
            raise FileNotFoundError(
                f"TRELLIS.2 checkpoint config '{self.CONFIG_FILE}' not found under {weights_dir}"
            )
        return pipeline_dir

    def _require_cuda_device(self) -> int:
        if not torch.cuda.is_available() or self.gpu_id is None:
            raise RuntimeError(
                "TRELLIS.2 requires a CUDA-capable GPU; CPU-only execution is not supported by upstream TRELLIS.2."
            )
        gpu_idx = int(self.gpu_id)
        torch.cuda.set_device(gpu_idx)
        return gpu_idx

    def _resolve_low_vram(self, pipeline: Any, total_vram_gb: float) -> bool:
        strategy = str((self.resource_plan or {}).get("strategy") or "")
        if strategy == "single_gpu_low_vram" or total_vram_gb < 28.0:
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
                _release_cuda_memory()
                self._pipeline.low_vram = True
            self._pipeline.to(dev)
        return target

    def _unload_model(self) -> None:
        self._pipeline = None
        self.model = None
        self.device = None
        self._default_low_vram = True
        _release_cuda_memory()

    def _load_pipeline(self, module_path: str, class_name: str) -> Any:
        from core.utils.runtime_compat import get_backend_torchvision_fix

        gpu_idx = self._require_cuda_device()
        get_backend_torchvision_fix().apply_fix()
        _, total_vram_gb = _configure_trellis2_backends(gpu_idx)
        pipeline_dir = self._resolve_pipeline_dir()
        device = f"cuda:{gpu_idx}"

        with use_thirdparty("TRELLIS.2", chdir=False):
            mod = __import__(module_path, fromlist=[class_name])
            pipeline_cls = getattr(mod, class_name)
            pipeline = pipeline_cls.from_pretrained(
                str(pipeline_dir), config_file=self.CONFIG_FILE
            )
            self._default_low_vram = self._resolve_low_vram(pipeline, total_vram_gb)
            pipeline.low_vram = self._default_low_vram
            pipeline.to(torch.device(device))

        self._pipeline = pipeline
        self.device = device
        return pipeline

    def _export_and_verify_glb(
        self, mesh_obj: Any, inputs: Dict[str, Any], stage: str
    ) -> Tuple[Path, Dict[str, Any]]:
        import trimesh

        out = self.get_versioned_output_path(
            inputs.get("workspace_id"), inputs.get("operation_type"), ".glb"
        )
        mesh_obj.export(str(out), extension_webp=True)
        if not out.is_file() or out.stat().st_size == 0:
            raise RuntimeError(f"{stage}: exported GLB missing or empty ({out})")

        reloaded = trimesh.load(str(out), force="mesh", process=False)
        stats = validate_mesh_arrays(
            reloaded.vertices, reloaded.faces, stage=stage, check_domain_box=False
        )
        if getattr(getattr(reloaded, "visual", None), "material", None) is None:
            raise RuntimeError(f"{stage}: exported GLB is missing PBR material")
        return out.resolve(), stats


class Trellis2ImageTo3DAdapter(_Trellis2BaseAdapter):
    """Thin adapter around vendored Trellis2ImageTo3DPipeline + o_voxel.postprocess.to_glb."""

    FEATURE_TYPE = "image_to_3d"
    CONFIG_FILE = "pipeline.json"

    def _load_model(self) -> Any:
        return self._load_pipeline(
            "trellis2.pipelines.trellis2_image_to_3d", "Trellis2ImageTo3DPipeline"
        )

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        if self._pipeline is None:
            return {"success": False, "error": "TRELLIS.2 image-to-3D pipeline not loaded"}

        image_path = inputs.get("image_path") or inputs.get("image")
        if not image_path or not Path(image_path).is_file():
            return {"success": False, "error": f"Input image not found: {image_path}"}

        gpu_idx = self._require_cuda_device()
        progress_cb = inputs.get("progress_callback")

        def _report(stage: str, frac: float, msg: str) -> None:
            if callable(progress_cb):
                progress_cb(stage, frac, msg)

        seed = _resolve_seed(inputs)
        pipeline_type = str(inputs.get("pipeline_type") or self._pipeline.default_pipeline_type)
        max_num_tokens = int(inputs.get("max_num_tokens") or 49152)
        preprocess_image = bool(inputs.get("preprocess_image", True))
        decimation_target = int(inputs.get("decimation_target") or 500000)
        remesh = bool(inputs.get("remesh", True))
        texture_size = _resolve_texture_size(inputs)

        sparse_sampler = dict(inputs.get("sparse_structure_sampler_params") or {})
        shape_sampler = dict(inputs.get("shape_slat_sampler_params") or {})
        tex_sampler = dict(inputs.get("tex_slat_sampler_params") or {})

        _report("loading_inputs", 0.1, "Loading input image")
        image = _load_image(str(image_path))
        low_vram = self._apply_low_vram(inputs)

        try:
            with use_thirdparty("TRELLIS.2", chdir=False):
                import o_voxel

                _report("inference", 0.25, f"Running TRELLIS.2 ({pipeline_type})")
                with torch.no_grad():
                    outputs = self._pipeline.run(
                        image,
                        seed=seed,
                        sparse_structure_sampler_params=sparse_sampler,
                        shape_slat_sampler_params=shape_sampler,
                        tex_slat_sampler_params=tex_sampler,
                        preprocess_image=preprocess_image,
                        pipeline_type=pipeline_type,
                        max_num_tokens=max_num_tokens,
                    )

                mesh = outputs[0] if outputs else None
                if mesh is None:
                    return {"success": False, "error": "TRELLIS.2 produced no mesh"}

                effective_resolution = (
                    int(round(1.0 / float(mesh.voxel_size)))
                    if getattr(mesh, "voxel_size", None)
                    else None
                )

                _report("postprocess", 0.75, "Extracting PBR GLB via O-Voxel")
                mesh.simplify(16777216)  # nvdiffrast limit per upstream example.py
                glb = o_voxel.postprocess.to_glb(
                    vertices=mesh.vertices,
                    faces=mesh.faces,
                    attr_volume=mesh.attrs,
                    coords=mesh.coords,
                    attr_layout=mesh.layout,
                    voxel_size=mesh.voxel_size,
                    aabb=_AABB,
                    decimation_target=decimation_target,
                    texture_size=texture_size,
                    remesh=remesh,
                    remesh_band=1,
                    remesh_project=0,
                )
        finally:
            _release_cuda_memory()

        _report("export", 0.9, "Exporting and verifying GLB")
        out, stats = self._export_and_verify_glb(glb, inputs, "TRELLIS.2 GLB")
        resolved_out = str(out)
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
                "decimation_target": decimation_target,
                "remesh": remesh,
                "low_vram": low_vram,
                "texture_resolution": texture_size,
                "generate_texture": True,
                "effective_geometry_resolution": effective_resolution,
                "effective_geometry_resolution_status": (
                    "mesh_voxel_size" if effective_resolution else "unavailable"
                ),
                "sparse_structure_sampler_params": sparse_sampler,
                "shape_slat_sampler_params": shape_sampler,
                "tex_slat_sampler_params": tex_sampler,
            },
        }

    def get_supported_formats(self) -> Dict[str, list[str]]:
        return {"input": ["png", "jpg", "jpeg", "webp"], "output": ["glb"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {"parameters": {}}


class Trellis2ImageMeshPaintingAdapter(_Trellis2BaseAdapter):
    """Thin adapter around vendored Trellis2TexturingPipeline."""

    FEATURE_TYPE = "image_mesh_painting"
    CONFIG_FILE = "texturing_pipeline.json"

    def _load_model(self) -> Any:
        return self._load_pipeline(
            "trellis2.pipelines.trellis2_texturing", "Trellis2TexturingPipeline"
        )

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        if self._pipeline is None:
            return {"success": False, "error": "TRELLIS.2 texturing pipeline not loaded"}

        mesh_path = inputs.get("mesh_path")
        image_path = inputs.get("image_path") or inputs.get("reference_image_path")
        if not mesh_path or not Path(mesh_path).is_file():
            return {"success": False, "error": f"Input mesh not found: {mesh_path}"}
        if not image_path or not Path(image_path).is_file():
            return {"success": False, "error": f"Input image not found: {image_path}"}

        gpu_idx = self._require_cuda_device()
        progress_cb = inputs.get("progress_callback")

        def _report(stage: str, frac: float, msg: str) -> None:
            if callable(progress_cb):
                progress_cb(stage, frac, msg)

        import trimesh

        seed = _resolve_seed(inputs)
        resolution = int(inputs.get("resolution") or 1024)
        texture_size = _resolve_texture_size(inputs)
        preprocess_image = bool(inputs.get("preprocess_image", True))
        tex_sampler = dict(inputs.get("tex_slat_sampler_params") or {})

        _report("loading_inputs", 0.1, "Loading source mesh and reference image")
        try:
            loaded_mesh = trimesh.load(str(mesh_path), process=False)
            if isinstance(loaded_mesh, trimesh.Scene):
                loaded_mesh = loaded_mesh.to_mesh()
            if not isinstance(loaded_mesh, trimesh.Trimesh):
                return {"success": False, "error": f"Unsupported mesh object: {type(loaded_mesh).__name__}"}
            validate_mesh_arrays(
                loaded_mesh.vertices, loaded_mesh.faces, stage="TRELLIS.2 paint input", check_domain_box=False
            )
        except Exception as exc:
            return {"success": False, "error": f"Invalid source mesh '{mesh_path}': {exc}"}
        image = _load_image(str(image_path))
        low_vram = self._apply_low_vram(inputs)

        try:
            with use_thirdparty("TRELLIS.2", chdir=False):
                _report("inference", 0.3, f"Painting mesh via TRELLIS.2 (res={resolution}, tex={texture_size})")
                with torch.no_grad():
                    textured = self._pipeline.run(
                        loaded_mesh,
                        image,
                        seed=seed,
                        tex_slat_sampler_params=tex_sampler,
                        preprocess_image=preprocess_image,
                        resolution=resolution,
                        texture_size=texture_size,
                    )
        finally:
            _release_cuda_memory()

        if not hasattr(textured, "export"):
            return {"success": False, "error": "TRELLIS.2 texturing pipeline returned non-exportable output"}

        _report("export", 0.9, "Exporting and verifying textured GLB")
        out, stats = self._export_and_verify_glb(textured, inputs, "TRELLIS.2 painted GLB")
        resolved_out = str(out)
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
                "resolution": resolution,
                "texture_size": texture_size,
                "texture_resolution": texture_size,
                "preprocess_image": preprocess_image,
                "low_vram": low_vram,
                "tex_slat_sampler_params": tex_sampler,
            },
        }

    def get_supported_formats(self) -> Dict[str, list[str]]:
        return {
            "input": ["glb", "gltf", "obj", "ply", "stl", "png", "jpg", "jpeg", "webp"],
            "output": ["glb"],
        }

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {"parameters": {}}

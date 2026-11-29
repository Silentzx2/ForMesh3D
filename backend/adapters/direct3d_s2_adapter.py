"""
╔══════════════════════════════════════════════════════════════════════════════╗
║  Direct3D-S2 Image-to-Raw-Mesh Adapter                                       ║
╠══════════════════════════════════════════════════════════════════════════════╣
║  Repo     : backend/thirdparty/Direct3D-S2 (direct3d_s2/pipeline.py)         ║
║  Weights  : backend/pretrained/Direct3D-S2[/direct3d-s2-v-1-1]               ║
║  Patcher  : None (pre-Ampere shims planned)                                  ║
║  States   : UNLOADED -> LOADING -> LOADED -> PROCESSING -> LOADED / ERROR    ║
╚══════════════════════════════════════════════════════════════════════════════╝
"""

from __future__ import annotations

import gc
import logging
from pathlib import Path
from typing import Any, Dict

import torch

from core.models.base import BaseModel
from core.utils.upstream import resolve_pretrained, use_thirdparty

logger = logging.getLogger(__name__)
SUBFOLDER = "direct3d-s2-v-1-1"


def _move_direct3d_image_preprocessor(pipeline: Any, device: str) -> None:
    """Keep the optional BiRefNet preprocessor on the same device as image prep."""
    preprocessor = getattr(pipeline, "birefnet_model", None)
    model = getattr(preprocessor, "birefnet_model", None)
    if model is not None:
        model.to(device)
    if preprocessor is not None and hasattr(preprocessor, "device"):
        preprocessor.device = torch.device(device)


def _move_direct3d_outputs_to_cpu(value: Any) -> Any:
    """Move tensor intermediates off CUDA without changing mesh objects."""
    if isinstance(value, torch.Tensor):
        return value.detach().cpu()
    if isinstance(value, dict):
        return {key: _move_direct3d_outputs_to_cpu(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return tuple(_move_direct3d_outputs_to_cpu(item) for item in value)
    if isinstance(value, list):
        return [_move_direct3d_outputs_to_cpu(item) for item in value]
    if (
        hasattr(value, "feats")
        and hasattr(value, "coords")
        and callable(getattr(value, "cpu", None))
    ):
        return value.cpu()
    return value


def _run_stagewise_cpu_offload(
    pipeline: Any,
    image_path: str,
    generator: Any,
    params: Dict[str, Any],
    gpu_device: str,
) -> Any:
    """Run each Direct3D-S2 inference stage with only its own modules on GPU."""
    # The upstream .to() method mutates in place and leaves every component on CPU
    # between inference stages. Image preprocessing (including BiRefNet) stays CPU.
    pipeline.to("cpu")
    _move_direct3d_image_preprocessor(pipeline, "cpu")
    pipeline.device = torch.device("cpu")
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    original_inference = pipeline.inference

    def _stagewise_inference(
        image: Any,
        vae: Any,
        dit: Any,
        conditioner: Any,
        scheduler: Any,
        *args: Any,
        **kwargs: Any,
    ) -> Any:
        mode = kwargs.get("mode", "unknown")
        components = [vae, dit, conditioner]
        if kwargs.get("remove_interior", False):
            if mode == "sparse512":
                components.append(getattr(pipeline, "refiner", None))
            elif mode == "sparse1024":
                components.append(getattr(pipeline, "refiner_1024", None))

        # Preserve order while avoiding duplicate .to() calls.
        unique_components = []
        seen = set()
        for component in components:
            if component is None or id(component) in seen:
                continue
            seen.add(id(component))
            if callable(getattr(component, "to", None)):
                unique_components.append(component)

        stage_kwargs = dict(kwargs)
        moved_components = []
        image_on_device = None
        pipeline.device = torch.device(gpu_device)
        logger.info("Direct3D-S2 CPU offload: running %s stage on %s", mode, gpu_device)
        try:
            for component in unique_components:
                moved_components.append(component)
                component.to(gpu_device)

            image_on_device = image.to(gpu_device)
            latent_index = stage_kwargs.get("latent_index")
            if latent_index is not None:
                stage_kwargs["latent_index"] = latent_index.to(gpu_device)

            outputs = original_inference(
                image_on_device,
                vae,
                dit,
                conditioner,
                scheduler,
                *args,
                **stage_kwargs,
            )
            cpu_outputs = _move_direct3d_outputs_to_cpu(outputs)
            outputs = None
            return cpu_outputs
        finally:
            if "latent_index" in stage_kwargs:
                stage_kwargs["latent_index"] = None
            latent_index = None
            image_on_device = None
            for component in reversed(moved_components):
                component.to("cpu")
            pipeline.device = torch.device("cpu")
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

    pipeline.inference = _stagewise_inference
    try:
        return pipeline(image_path, generator=generator, **params)["mesh"]
    finally:
        # Remove the temporary instance override and restore the upstream method.
        pipeline.__dict__.pop("inference", None)
        pipeline.to("cpu")
        _move_direct3d_image_preprocessor(pipeline, "cpu")
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


class Direct3DS2ImageToRawMeshAdapter(BaseModel):
    MODEL_KEY = "Direct3D-S2"
    FEATURE_TYPE = "image_to_raw_mesh"

    def __init__(self, vram_requirement: int, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )
        self._pipeline: Any = None

    def _weights_root(self) -> Path:
        base = Path(self.model_path) if self.model_path else resolve_pretrained(self.MODEL_KEY)
        subfolder = base / SUBFOLDER
        return subfolder if (subfolder / "config.yaml").is_file() else base

    def _load_model(self) -> Any:
        root = self._weights_root()
        if not (root / "config.yaml").is_file():
            raise FileNotFoundError(f"Direct3D-S2 weights missing: {root}")

        from patcher.direct3d_s2 import apply_patch
        apply_patch(torch)

        device = f"cuda:{self.gpu_id or 0}" if torch.cuda.is_available() else "cpu"
        with use_thirdparty("Direct3D-S2", chdir=True):
            from direct3d_s2.pipeline import Direct3DS2Pipeline

            logger.info("Loading Direct3D-S2 from %s on %s", root, device)
            pipeline = Direct3DS2Pipeline.from_pretrained(str(root))
            logger.info(
                "Direct3D-S2 from_pretrained: type=%s has_device=%s",
                type(pipeline).__name__ if pipeline is not None else None,
                hasattr(pipeline, "device") if pipeline is not None else False,
            )
            if pipeline is None:
                return None
            # .to(device) may return None on some environments; call for side
            # effects only and keep the from_pretrained() result as the pipeline.
            try:
                pipeline.to(device)
            except Exception as exc:  # noqa: BLE001 — placement is best-effort
                logger.warning("Direct3D-S2 .to(device) raised: %s", exc)
            self._pipeline = pipeline
            logger.info(
                "Direct3D-S2 pipeline loaded: type=%s",
                type(self._pipeline).__name__,
            )
        return self._pipeline

    def _unload_model(self) -> None:
        self._pipeline = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        image_path = inputs.get("image_path") or inputs.get("image")
        if not image_path:
            return {"success": False, "error": "Direct3D-S2 requires an input image"}

        seed = int(inputs.get("seed", 0))
        sdf_resolution = int(inputs["sdf_resolution"])  # injected by scheduler from models.yaml
        cpu_offload = bool(inputs.get("cpu_offload", False))
        # Ensure pipeline is available before inference. Prefer self._pipeline,
        # fall back to self.model, then (re)load via _load_model(). Wrap in
        # try/except so a re-load failure returns a clean error instead of
        # crashing with AttributeError on self._pipeline.device.
        pipeline = self._pipeline or self.model
        logger.debug(
            "Direct3D-S2 _process_request: _pipeline=%s model=%s pipeline=%s",
            type(self._pipeline).__name__ if self._pipeline is not None else None,
            type(self.model).__name__ if self.model is not None else None,
            type(pipeline).__name__ if pipeline is not None else None,
        )
        if pipeline is None:
            try:
                pipeline = self._load_model()
            except Exception as exc:  # noqa: BLE001 — report and degrade gracefully
                logger.error("Direct3D-S2 _load_model failed during inference: %s", exc)
                pipeline = None
            self._pipeline = pipeline
            self.model = pipeline
        if pipeline is None:
            return {"success": False, "error": "Direct3D-S2 pipeline not loaded"}
        params = {
            "sdf_resolution": sdf_resolution,
            "remove_interior": True,
            "remesh": False,
        }
        # Upstream only implements 512 and 1024 SDF paths; 768 uses the 1024 pipeline
        # with the lighter sampler profile supplied by models.yaml.
        if sdf_resolution == 768:
            params["sdf_resolution"] = 1024
            params["sparse_1024_sampler_params"] = inputs["resolution_768_sampler_params"]
        else:
            key = f"sparse_{sdf_resolution}_sampler_params"
            if key in inputs:
                params[key] = inputs[key]
        if "dense_sampler_params" in inputs:
            params["dense_sampler_params"] = inputs["dense_sampler_params"]

        with use_thirdparty("Direct3D-S2", chdir=True):
            # Determine GPU device dynamically from worker config (not hardcoded cuda:0)
            gpu_device = f"cuda:{self.gpu_id}" if self.gpu_id is not None and torch.cuda.is_available() else "cpu"
            generator = torch.Generator(device=gpu_device).manual_seed(seed)
            if cpu_offload:
                mesh = _run_stagewise_cpu_offload(
                    pipeline,
                    image_path,
                    generator,
                    params,
                    gpu_device,
                )
            else:
                # Keep the original full-pipeline GPU path when CPU offload is disabled.
                # Upstream .to() mutates the pipeline in place and returns None.
                pipeline.to(gpu_device)
                _move_direct3d_image_preprocessor(pipeline, gpu_device)
                mesh = pipeline(image_path, generator=generator, **params)["mesh"]

        out = self._create_temporary_output_dir("direct3d_s2") / f"direct3d_s2_{seed}.glb"
        mesh.export(str(out))
        return {
            "success": True,
            "output_mesh_path": str(out.resolve()),
            "mesh_path": str(out.resolve()),
            "generation_info": {**params, "seed": seed},
        }

    def get_supported_formats(self) -> Dict[str, list[str]]:
        return {"input": ["png", "jpg", "jpeg", "webp"], "output": ["glb", "obj"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {
            "parameters": {
                "sdf_resolution": {
                    "type": "integer",
                    "description": "SDF grid resolution (512 fast / 768 balanced / 1024 high detail)",
                    "default": 1024,
                    "enum": [512, 768, 1024],
                    "required": False,
                }
            }
        }
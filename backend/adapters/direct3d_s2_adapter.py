"""
╔══════════════════════════════════════════════════════════════════════════════╗
║  Direct3D-S2 Image-to-Raw-Mesh Adapter                                       ║
╠══════════════════════════════════════════════════════════════════════════════╣
║  Repo     : backend/thirdparty/Direct3D-S2 (direct3d_s2/pipeline.py)         ║
║  Weights  : backend/pretrained/Direct3D-S2[/direct3d-s2-v-1-1]               ║
║  Patcher  : patcher/direct3d_s2 (pre-Ampere guard)                           ║
║  Offload  : inputs["cpu_offload"] -> accelerate hooks per module (per request) ║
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


class Direct3DS2ImageToRawMeshAdapter(BaseModel):
    MODEL_KEY = "Direct3D-S2"
    FEATURE_TYPE = "image_to_3d"

    def __init__(self, vram_requirement: int, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )
        self._pipeline: Any = None
        self._hooks: list = []
        self._offload: bool | None = None  # None = pipeline still on CPU after load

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
            pipeline.device = torch.device(device)  # placement deferred to _set_offload()
            self._hooks, self._offload = [], None
            self._pipeline = pipeline
            logger.info(
                "Direct3D-S2 pipeline loaded: type=%s",
                type(self._pipeline).__name__,
            )
        return self._pipeline

    def _set_offload(self, p: Any, on: bool) -> None:
        """Idempotent toggle: accelerate cpu_offload_with_hook chain (call order) or fully GPU-resident."""
        if on == self._offload:
            return
        from accelerate import cpu_offload_with_hook
        from accelerate.hooks import remove_hook_from_module
        for h in self._hooks:
            remove_hook_from_module(h.model, recurse=False)
        for r in (p.refiner, p.refiner_1024):  # restore class run()/forward after alias trick
            r.__dict__.pop("run", None), r.__dict__.pop("forward", None)
        self._hooks = []
        if on:  # hook vae.decoder (decode_mesh bypasses vae.forward); sparse_image_encoder is shared by stage 2+3
            mods = [p.dense_image_encoder, p.dense_dit, p.dense_vae.decoder, p.sparse_image_encoder, p.sparse_dit_512,
                    p.sparse_vae_512.decoder, p.refiner, p.sparse_dit_1024, p.sparse_vae_1024.decoder, p.refiner_1024]
            for i, m in enumerate(mods):
                if i in (6, 9):
                    m.forward = m.run  # refiner.run() never calls forward(); route it through the hook
                prev = self._hooks[3] if i == 7 else (self._hooks[-1] if self._hooks else None)
                self._hooks.append(cpu_offload_with_hook(m, p.device, prev)[1])
                if i in (6, 9):
                    m.run = m.forward
            for v in (p.dense_vae, p.sparse_vae_512, p.sparse_vae_1024):
                v.encoder.to("cpu")  # unused at inference
        else:
            p.to(p.device)
        self._offload = on

    def _unload_model(self) -> None:
        self._pipeline, self._hooks, self._offload = None, [], None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        image_path = inputs.get("image_path") or inputs.get("image")
        if not image_path:
            return {"success": False, "error": "Direct3D-S2 requires an input image"}

        seed = int(inputs.get("seed", 0))
        sdf_resolution = int(inputs["sdf_resolution"])  # injected by scheduler from models.yaml
        if sdf_resolution not in (512, 1024):
            return {"success": False, "error": f"Direct3D-S2 supports sdf_resolution 512/1024, got {sdf_resolution}"}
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
        # 512 refiner densifies a 32-ch 512^3 volume (~8 GiB) -> OOM on <=16 GiB GPUs.
        # The toggle skips it on the 512 path only; 1024 keeps the upstream native chain.
        remove_interior = bool(inputs.get("remove_interior", False)) if sdf_resolution == 512 else True
        params = {
            "sdf_resolution": sdf_resolution,
            "remove_interior": remove_interior,
            "remesh": False,
        }
        # 1024 runs still execute the 512 stage as their seed, so forward both profiles.
        for key in ("dense_sampler_params", "sparse_512_sampler_params", f"sparse_{sdf_resolution}_sampler_params"):
            if key in inputs:
                params[key] = inputs[key]

        self._set_offload(pipeline, bool(inputs.get("cpu_offload", False)))
        progress_cb = inputs.get("progress_callback")
        preview_cb = inputs.get("preview_callback")
        if progress_cb:
            progress_cb("generating", 0.20, "Generating 3D SDF geometry")
        try:
            with use_thirdparty("Direct3D-S2", chdir=True):
                generator = torch.Generator(device=pipeline.device).manual_seed(seed)
                mesh = pipeline(image_path, generator=generator, **params)["mesh"]
        finally:  # 512 ends on refiner, 1024 on refiner_1024: offload all so nothing lingers on GPU
            for h in self._hooks:
                h.offload()
            if self._hooks:
                torch.cuda.empty_cache()

        if preview_cb is not None:
            from core.utils.point_cloud_preview import emit_mesh_preview
            emit_mesh_preview(preview_cb, "mesh_extracted", mesh)
        if progress_cb:
            progress_cb("mesh_extracted", 0.92, "Exporting 3D mesh")

        out = self.get_versioned_output_path(
            inputs.get("workspace_id"), inputs.get("operation_type"), ".glb"
        )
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
                    "description": "SDF grid resolution (512 fast / 1024 high detail)",
                    "default": 1024,
                    "enum": [512, 1024],
                    "required": False,
                }
            }
        }
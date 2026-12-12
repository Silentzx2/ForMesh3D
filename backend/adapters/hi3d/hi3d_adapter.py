"""
Hi3D v1.0 (Sparc3D) Geometry Refinement Adapter — thin wrapper around
backend/thirdparty/Hi3Dv1.0 (`sparc3d.Sparc3DPipeline`), `backend/loader.py`,
and `backend/core/utils/upstream.py`.
"""

from __future__ import annotations

import gc
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List

import torch
import numpy as np
import trimesh
from PIL import Image

from core.models.base import BaseModel
from core.utils.upstream import use_thirdparty

try:
    from loader import get_model_weights_dir
except ImportError:  # pragma: no cover - when repo root is sys.path[0]
    from backend.loader import get_model_weights_dir

logger = logging.getLogger(__name__)


class Hi3DMeshRefinementAdapter(BaseModel):
    MODEL_KEY = "Hi3D"
    FEATURE_TYPE = "mesh_refinement"

    def __init__(self, vram_requirement: int = 24576, **kwargs: Any):
        super().__init__(
            vram_requirement=vram_requirement,
            model_id=kwargs.get("model_id", "hi3d_v10_mesh_refinement"),
            model_path=kwargs.get("model_path"),
            feature_type=kwargs.get("feature_type", self.FEATURE_TYPE),
        )
        self.version = "1.0"
        self.device = "cpu"
        self._pipeline: Any = None
        self._offload = False

    def _load_model(self) -> Any:
        if not torch.cuda.is_available():
            raise RuntimeError("Hi3D v1.0 requires CUDA; CPU inference is not supported.")
        gpu_idx = int(self.gpu_id) if self.gpu_id is not None else torch.cuda.current_device()
        repo_root = str(Path(__file__).resolve().parents[2])
        if repo_root not in sys.path:
            sys.path.insert(0, repo_root)
        from patcher.hi3d.pre_ampere_sdpa import apply_pre_ampere_patch
        apply_pre_ampere_patch(gpu_idx)

        try:
            free_mb = torch.cuda.mem_get_info(gpu_idx)[0] // (1024 * 1024)
            if free_mb < int(self.vram_requirement or 24576):
                logger.warning("Hi3D v1.0 low VRAM on cuda:%s (%d MB free < %d MB recommended); proceeding anyway.", gpu_idx, free_mb, self.vram_requirement)
        except Exception:
            pass

        device = f"cuda:{gpu_idx}"
        weights_dir = Path(self.model_path) if self.model_path else get_model_weights_dir(self.MODEL_KEY)
        dino_dir = get_model_weights_dir("dinov2-large")
        clip_dir = get_model_weights_dir("clip-vit-large-patch14")

        with use_thirdparty("Hi3Dv1.0", chdir=False):
            from patcher.hi3d.triton_voxelize_fix import apply_triton_voxelize_patch
            apply_triton_voxelize_patch()
            from sparc3d import Sparc3DPipeline

            logger.info("Loading Hi3D v1.0 from %s on %s (offload=%s)", weights_dir, device, self._offload)
            pipe = Sparc3DPipeline.from_pretrained(
                str(weights_dir),
                local_files_only=True,
                dino_model_id=str(dino_dir),
                clip_model_id=str(clip_dir),
            )
            if self._offload:
                pipe.enable_sequential_cpu_offload(device)
            else:
                pipe.to(device)

        self.device = device
        self._pipeline = pipe
        return pipe

    def _unload_model(self) -> None:
        self._pipeline = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _process_request(self, inputs: Dict[str, Any]) -> Dict[str, Any]:
        image_path = inputs.get("image_path") or inputs.get("image")
        mesh_path = inputs.get("mesh_path")
        if not image_path or not Path(image_path).is_file():
            return {"success": False, "error": f"Reference image not found: {image_path}"}
        if not mesh_path or not Path(mesh_path).is_file():
            return {"success": False, "error": f"Coarse mesh not found: {mesh_path}"}

        resolution = int(1024 if inputs.get("resolution") is None else inputs["resolution"])
        steps = int(25 if inputs.get("num_inference_steps") is None else inputs["num_inference_steps"])
        seed = int(0 if inputs.get("seed") is None else inputs["seed"])
        remove_bg = bool(inputs.get("remove_background", False))
        offload = bool(inputs.get("sequential_cpu_offload", False))
        preserve_transform = bool(inputs.get("preserve_transform", False))
        output_format = str(inputs.get("output_format") or "glb").lower().lstrip(".")
        if output_format not in ("glb", "obj"):
            return {"success": False, "error": f"Unsupported output_format: {output_format}"}

        if self._pipeline is None or offload != self._offload:
            if self._pipeline is not None:
                self._unload_model()
            self._offload = offload
            self._pipeline = self._load_model()

        user_cb = inputs.get("progress_callback")
        cancel_cb = inputs.get("cancel_check")
        cancel_ev = inputs.get("cancel_event")

        def _on_progress(ev: Any) -> None:
            if (callable(cancel_cb) and cancel_cb()) or (cancel_ev is not None and cancel_ev.is_set()):
                raise InterruptedError("Refinement cancelled")
            msg = f"Pass {ev.pass_index + 1}/{ev.num_passes} step {ev.step}/{ev.num_inference_steps}"
            logger.info("Hi3D sampling: %s", msg)
            if callable(user_cb):
                pct = min(0.95, (ev.pass_index * ev.num_inference_steps + ev.step) / max(1, ev.num_passes * ev.num_inference_steps))
                user_cb("refining", pct, msg)

        self._pipeline.progress_callback = _on_progress
        try:
            logger.info(
                "Hi3D starting refinement (resolution=%s, steps=%s, seed=%s, offload=%s, remove_bg=%s, preserve_transform=%s, format=%s)",
                resolution, steps, seed, offload, remove_bg, preserve_transform, output_format,
            )
            with use_thirdparty("Hi3Dv1.0", chdir=False):
                from sparc3d.sparcubes.postprocess import validate_mesh
                from sparc3d.utils.image import remove_background

                with Image.open(image_path) as im:
                    image = im.copy()
                if remove_bg:
                    image = remove_background(image)
                loaded = trimesh.load(str(mesh_path), force="mesh", process=False)
                if getattr(loaded, "faces", None) is not None and np.asarray(loaded.faces).ndim == 2 and np.asarray(loaded.faces).shape[1] == 4:
                    loaded = trimesh.Trimesh(vertices=loaded.vertices, faces=trimesh.geometry.triangulate_quads(loaded.faces), process=False)
                coarse_mesh = validate_mesh(loaded)
                orig_center = coarse_mesh.vertices.mean(axis=0)
                orig_radius = float(np.linalg.norm(coarse_mesh.vertices - orig_center, axis=1).max())
                result = self._pipeline(image, coarse_mesh, resolution=resolution, num_inference_steps=steps, seed=seed)
                if preserve_transform and orig_radius > 0:
                    result.mesh.vertices = result.mesh.vertices * orig_radius + orig_center
        except InterruptedError as exc:
            return {"success": False, "cancelled": True, "error": str(exc)}
        except Exception as exc:
            msg = str(exc)
            low = msg.lower()
            if "out of memory" in low or isinstance(exc, getattr(torch.cuda, "OutOfMemoryError", MemoryError)):
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                return {"success": False, "error": f"Hi3D out of GPU memory at resolution={resolution}. Try lower resolution or sequential_cpu_offload=True."}
            if "12000000" in low or "12_000_000" in low or "feature ceiling" in low or "decode_feature_ceiling" in low:
                return {"success": False, "error": f"Hi3D sparse feature ceiling (12M) exceeded at resolution={resolution}. Try resolution=1024 or 512."}
            return {"success": False, "error": f"Hi3D refinement failed: {msg}"}
        finally:
            if self._pipeline is not None:
                self._pipeline.progress_callback = None

        out_path = self.get_versioned_output_path(inputs.get("workspace_id"), inputs.get("operation_type") or "refine", f".{output_format}")
        result.mesh.export(str(out_path))
        resolved = str(out_path.resolve())
        return {
            "success": True,
            "output_mesh_path": resolved,
            "mesh_path": resolved,
            "format": output_format,
            "generation_info": {"resolution": int(getattr(result, "resolution", resolution)), "num_inference_steps": steps, "seed": seed, "remove_background": remove_bg, "sequential_cpu_offload": offload, "preserve_transform": preserve_transform, "output_format": output_format},
            "mesh_info": {"vertices": int(len(result.mesh.vertices)), "faces": int(len(result.mesh.faces))},
        }

    def get_supported_formats(self) -> Dict[str, List[str]]:
        return {"input": ["glb", "obj", "ply", "stl", "fbx", "gltf", "png", "jpg", "jpeg", "webp"], "output": ["glb", "obj"]}

    def get_parameter_schema(self) -> Dict[str, Any]:
        return {"parameters": {}}

"""Composite MCP tools - minimal, model-agnostic implementation."""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, validate_id


# ===== Shared helpers (defined once) =====

async def _models(backend: BackendClient, feature: str | None = None) -> dict:
    try:
        r = await backend_call(backend.request_json("GET", "/api/v1/models", params={"feature": feature}))
        return r if isinstance(r, dict) else {}
    except BackendError as exc:
        if exc.status_code == 404:
            return {}
        raise

async def _model_details(backend: BackendClient, feature: str) -> dict[str, dict]:
    """Get model details from list_models response (includes weights_available)."""
    m = await _models(backend, feature)
    if not isinstance(m, dict):
        return {}
    details = m.get("model_details", {})
    if isinstance(details, dict):
        return {mid: info for mid, info in details.items() if isinstance(info, dict)}
    return {}

async def _validate_wf(backend: BackendClient, ws: str, defn: dict) -> dict:
    return await backend_call(backend.request_json("POST", "/api/v1/workflows/validate", payload={
        "definition": defn, "workspace_id": ws, "require_model_weights": True
    }))

def _idem(ws: str, defn: dict, inputs: dict) -> str:
    """Deterministic idempotency key so retries deduplicate instead of duplicating."""
    raw = json.dumps([ws, defn, inputs], sort_keys=True).encode()
    return "cmp_" + hashlib.sha256(raw).hexdigest()[:24]

async def _run_wf(backend: BackendClient, ws: str, defn: dict, inputs: dict) -> str:
    r = await backend_call(backend.request_json("POST", "/api/v1/workflows/runs", payload={
        "workspace_id": ws, "idempotency_key": _idem(ws, defn, inputs),
        "definition": defn, "runtime_inputs": inputs, "require_model_weights": True
    }))
    if not isinstance(r, dict) or "run" not in r:
        raise ToolError("Invalid workflow run response")
    return r["run"].get("run_id") or r["run"].get("id")

async def _poll(backend: BackendClient, run_id: str, timeout=600) -> dict:
    for _ in range(timeout // 10):
        await asyncio.sleep(10)
        s = await backend_call(backend.request_json("GET", f"/api/v1/workflows/runs/{run_id}"))
        run = s.get("run", {})
        status = run.get("status")
        if status == "completed": return s
        if status in ("failed", "cancelled"):
            raise ToolError(f"Workflow {status}: {run.get('error') or 'unknown'}")
    raise ToolError(f"Timed out after {timeout}s")

async def _output_file(backend: BackendClient, run_id: str) -> str | None:
    try:
        r = await backend_call(backend.request_json("GET", f"/api/v1/workflows/runs/{run_id}"))
        if isinstance(r, dict):
            attempts = r.get("attempts", [])
            # Prefer the final output node
            for a in reversed(attempts):
                if a.get("output_asset_id"):
                    return a["output_asset_id"]
    except Exception:
        pass
    return None

async def _asset_meta(backend: BackendClient, fid: str) -> dict:
    try:
        m = await backend_call(backend.request_json("GET", f"/api/v1/file-upload/metadata/{fid}"))
        return m if isinstance(m, dict) else {}
    except BackendError as exc:
        if exc.status_code == 404:
            return {}
        raise

async def _check_model(backend: BackendClient, model_id: str, feature: str | None = None) -> str | None:
    """Check if model weights are available. Reads from model_details which has weights_available."""
    details = await _model_details(backend, feature or "")
    info = details.get(model_id, {})
    if not info.get("weights_available"):
        return f"Model '{model_id}' weights missing: {info.get('readiness_reason', 'not installed')}."
    return None


def _build_gen_wf(img: str, model: str, poly: int, ops: dict) -> tuple[dict, dict]:
    nodes = [
        {"id": "img_in", "type": "image_input"},
        {"id": "gen", "type": "image_to_3d", "parameters": {"model_id": model, "target_polycount": poly}},
    ]
    edges = [{"id": "e1", "source": {"node_id": "img_in", "port_id": "image"}, "target": {"node_id": "gen", "port_id": "image"}}]
    last, last_out, idx = "gen", "mesh", 1
    for enabled, ntype, params in [
        (ops.get("retopo"), "retopology", {"target_polycount": poly, "quad_ratio": 0.95}),
        (ops.get("texture"), "texture_pbr", ops.get("texture_params") or {"material_style": "realistic", "texture_resolution": 2048}),
        (ops.get("rig"), "auto_rig", {"target_polycount": poly}),
        (ops.get("refine"), "mesh_refinement", ops.get("refine_params") or {"resolution": 1024, "num_inference_steps": 25}),
    ]:
        if not enabled:
            continue
        idx += 1
        nid = ntype[:4]
        nodes.append({"id": nid, "type": ntype, "parameters": params})
        edges.append({"id": f"e{idx}", "source": {"node_id": last, "port_id": last_out}, "target": {"node_id": nid, "port_id": "mesh"}})
        last, last_out = nid, "mesh"
    nodes.append({"id": "out", "type": "output_mesh"})
    edges.append({"id": f"e{idx+1}", "source": {"node_id": last, "port_id": last_out}, "target": {"node_id": "out", "port_id": "mesh"}})
    return {"nodes": nodes, "edges": edges}, {"img_in": {"asset_id": img}}

def _build_tex_wf(mesh: str, img: str | None, model: str, mat: str, res: int) -> tuple[dict, dict]:
    nodes, edges = [{"id": "mesh_in", "type": "mesh_input"}], []
    has_img = bool(img)
    if img:
        nodes.insert(0, {"id": "img_in", "type": "image_input"})
    nodes.append({"id": "tex", "type": "texture_pbr", "parameters": {"model_id": model, "material_style": mat, "texture_resolution": res}})
    edges = []
    idx = 0
    if img:
        edges.append({"id": "e1", "source": {"node_id": "img_in", "port_id": "image"}, "target": {"node_id": "tex", "port_id": "image"}})
        idx += 1
    edges.append({"id": f"e{idx+1}", "source": {"node_id": "mesh_in", "port_id": "mesh"}, "target": {"node_id": "tex", "port_id": "mesh"}})
    nodes.append({"id": "out", "type": "output_mesh"})
    edges.append({"id": "e_out", "source": {"node_id": "tex", "port_id": "mesh"}, "target": {"node_id": "out", "port_id": "mesh"}})
    wf = {"nodes": nodes, "edges": edges}
    inputs = {"mesh_in": {"asset_id": mesh}}
    if img:
        inputs["img_in"] = {"asset_id": img}
    return wf, inputs

def _build_rig_wf(mesh: str, model: str, faces: int | None, extra: dict) -> tuple[dict, dict]:
    params = {"model_id": model}
    if faces:
        params["faces_target_count"] = faces
    params.update({k: v for k, v in extra.items() if k not in ["workspace_id", "mesh_file_id", "model_id", "available_vram_mb", "faces_target_count"]})
    nodes = [
        {"id": "mesh_in", "type": "mesh_input"},
        {"id": "rig", "type": "auto_rig", "parameters": params},
        {"id": "out", "type": "output_mesh"},
    ]
    edges = [
        {"id": "e1", "source": {"node_id": "mesh_in", "port_id": "mesh"}, "target": {"node_id": "rig", "port_id": "mesh"}},
        {"id": "e2", "source": {"node_id": "rig", "port_id": "mesh"}, "target": {"node_id": "out", "port_id": "mesh"}},
    ]
    return {"nodes": nodes, "edges": edges}, {"mesh_in": {"asset_id": mesh}}

def _build_simple_wf(mesh: str, ntype: str, model: str, params: dict, node_id: str | None = None) -> tuple[dict, dict]:
    """Generic single-node workflow for refine, unwrap, segment."""
    nid = node_id or ntype[:4]
    nodes = [
        {"id": "mesh_in", "type": "mesh_input"},
        {"id": nid, "type": ntype, "parameters": {"model_id": model, **params}},
        {"id": "out", "type": "output_mesh"},
    ]
    edges = [
        {"id": "e1", "source": {"node_id": "mesh_in", "port_id": "mesh"}, "target": {"node_id": nid, "port_id": "mesh"}},
        {"id": "e2", "source": {"node_id": nid, "port_id": "mesh"}, "target": {"node_id": "out", "port_id": "mesh"}},
    ]
    return {"nodes": nodes, "edges": edges}, {"mesh_in": {"asset_id": mesh}}

async def _exec(backend: BackendClient, ws: str, defn: dict, inputs: dict, model: str, feature: str | None = None) -> dict:
    ws = validate_id(ws, "workspace_id")
    if warn := await _check_model(backend, model, feature):
        return {"warning": warn, "model_used": model}
    v = await _validate_wf(backend, ws, defn)
    if not v.get("valid"):
        raise ToolError(f"Validation failed: {v.get('diagnostics')}")
    run_id = await _run_wf(backend, ws, defn, inputs)
    await _poll(backend, run_id)
    fid = await _output_file(backend, run_id)
    if not fid:
        raise ToolError("No output file")
    meta = await _asset_meta(backend, fid)
    return {
        "file_id": fid, "download_url": f"/api/v1/file-upload/download/{fid}",
        "thumbnail_url": f"/api/v1/file-upload/thumbnail/{fid}",
        "mime_type": meta.get("mime_type", "model/gltf-binary"), "metadata": meta,
        "job_id": run_id, "model_used": model,
    }

async def _select_model(backend: BackendClient, feature: str, model_id: str | None, avail_vram: int | None) -> tuple[str, dict]:
    m = await _models(backend, feature)
    models = m.get("models", []) if isinstance(m, dict) else []
    if not models:
        raise ToolError(f"No models for feature '{feature}'")
    details = await _model_details(backend, feature)

    def _ready(mid: str) -> bool:
        info = details.get(mid, {})
        return bool(info.get("enabled") and info.get("weights_available") and info.get("status") == "ready")

    # Explicit model_id: return it even if not marked ready (caller knows best)
    if model_id and model_id in models:
        return model_id, details.get(model_id, {})

    if model_id is None:
        ready_models = [mid for mid in models if _ready(mid)]
        candidates = ready_models if ready_models else models
        # Prefer default_for_feature
        default_id = None
        for mid in candidates:
            info = details.get(mid, {})
            if info.get("default_for_feature"):
                default_id = mid
                break
        if default_id:
            return default_id, details.get(default_id, {})
        # Then VRAM fit
        if avail_vram is not None:
            for mid in candidates:
                info = details.get(mid, {})
                if info.get("vram_requirement", 0) <= avail_vram:
                    return mid, details.get(mid, {})
        return candidates[0], details.get(candidates[0], {})

    raise ToolError(f"Model '{model_id}' not in {feature}")


# ===== Public Composite Tools =====

async def generate_mesh(backend: BackendClient, workspace_id: str, image_file_id: str,
                        model_id: str | None = None, available_vram_mb: int | None = None,
                        retopo: bool = False, texture: bool = False, rig: bool = False,
                        refine: bool = False, polycount: int | None = None,
                        texture_params: dict | None = None, refine_params: dict | None = None) -> dict:
    model_id, details = await _select_model(backend, "image_to_3d", model_id, available_vram_mb)
    poly = polycount or details.get("default_parameters", {}).get("target_polycount", 50000)
    defn, inputs = _build_gen_wf(image_file_id, model_id, poly, {
        "retopo": retopo, "texture": texture, "rig": rig, "refine": refine,
        "texture_params": texture_params, "refine_params": refine_params,
    })
    return await _exec(backend, workspace_id, defn, inputs, model_id, "image_to_3d")

async def texture_mesh(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                       image_file_id: str | None = None, model_id: str | None = None,
                       available_vram_mb: int | None = None,
                       material_style: str = "realistic", texture_resolution: int = 2048) -> dict:
    model_id, _ = await _select_model(backend, "image_mesh_painting", model_id, available_vram_mb)
    defn, inputs = _build_tex_wf(mesh_file_id, image_file_id, model_id, material_style, texture_resolution)
    return await _exec(backend, workspace_id, defn, inputs, model_id, "image_mesh_painting")

async def auto_rig_mesh(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                        model_id: str | None = None, available_vram_mb: int | None = None,
                        faces_target_count: int | None = None, **extra) -> dict:
    model_id, _ = await _select_model(backend, "auto_rig", model_id, available_vram_mb)
    defn, inputs = _build_rig_wf(mesh_file_id, model_id, faces_target_count,
                                 {k: v for k, v in extra.items() if k not in ["workspace_id", "mesh_file_id", "model_id", "available_vram_mb", "faces_target_count"]})
    return await _exec(backend, workspace_id, defn, inputs, model_id, "auto_rig")

async def retopologize_mesh(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                            model_id: str | None = None, available_vram_mb: int | None = None,
                            quad_ratio: float = 0.95, target_polycount: int | None = None) -> dict:
    model_id, _ = await _select_model(backend, "mesh_retopology", model_id, available_vram_mb)
    params = {"model_id": model_id, "quad_ratio": quad_ratio}
    if target_polycount:
        params["target_polycount"] = target_polycount
    defn, inputs = _build_simple_wf(mesh_file_id, "retopology", model_id, params)
    return await _exec(backend, workspace_id, defn, inputs, model_id, "mesh_retopology")

async def refine_mesh(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                      image_file_id: str, model_id: str | None = None,
                      available_vram_mb: int | None = None,
                      resolution: int = 1024, num_inference_steps: int = 25,
                      remove_background: bool = False) -> dict:
    model_id, _ = await _select_model(backend, "mesh_refinement", model_id, available_vram_mb)
    params = {"model_id": model_id, "resolution": resolution, "num_inference_steps": num_inference_steps, "remove_background": remove_background}
    defn, inputs = _build_simple_wf(mesh_file_id, "mesh_refinement", model_id, params, node_id="refi")
    if image_file_id:
        inputs["img_in"] = {"asset_id": image_file_id}
        defn["nodes"].insert(0, {"id": "img_in", "type": "image_input"})
        defn["edges"].insert(0, {"id": "e_img", "source": {"node_id": "img_in", "port_id": "image"}, "target": {"node_id": "refi", "port_id": "image"}})
    return await _exec(backend, workspace_id, defn, inputs, model_id, "mesh_refinement")

async def unwrap_uv(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                    model_id: str | None = None, available_vram_mb: int | None = None,
                    distortion_threshold: float = 1.25, pack_method: str = "blender") -> dict:
    model_id, _ = await _select_model(backend, "uv_unwrapping", model_id, available_vram_mb)
    params = {"model_id": model_id, "distortion_threshold": distortion_threshold, "pack_method": pack_method}
    defn, inputs = _build_simple_wf(mesh_file_id, "uv_unwrap", model_id, params)
    return await _exec(backend, workspace_id, defn, inputs, model_id, "uv_unwrap")

async def segment_mesh(backend: BackendClient, workspace_id: str, mesh_file_id: str,
                       model_id: str | None = None, available_vram_mb: int | None = None,
                       num_parts: int = 8, method: str = "semantic") -> dict:
    model_id, _ = await _select_model(backend, "mesh_segmentation", model_id, available_vram_mb)
    params = {"model_id": model_id, "num_parts": num_parts, "method": method}
    defn, inputs = _build_simple_wf(mesh_file_id, "segmentation", model_id, params)
    return await _exec(backend, workspace_id, defn, inputs, model_id, "mesh_segmentation")

async def generate_motion(backend: BackendClient, workspace_id: str, prompt: str,
                          model_id: str | None = None, available_vram_mb: int | None = None,
                          duration: float | None = None, checkpoint: str | None = None) -> dict:
    # MCP-08: motion_generation is not a registered workflow node type in the
    # backend catalog (11 node types, no motion node). Fail honestly until a
    # real motion node + output port exists or the motion API is wired here.
    raise ToolError(
        "Motion generation is not yet available as a composite workflow tool. "
        "The backend catalog has no 'motion_generation' node type. "
        "Use the ForMesh3D UI or the backend motion API directly."
    )


async def generate_motion(backend: BackendClient, workspace_id: str, prompt: str,
                          model_id: str | None = None, available_vram_mb: int | None = None,
                          duration: float | None = None, checkpoint: str | None = None,
                          seed: int | None = None, target_skeleton: str = "core",
                          post_process: bool = True, cfg_weight: float | None = None,
                          num_denoising_steps: int | None = None,
                          target_bones: list[str] | None = None,
                          input_asset_id: str | None = None) -> dict:
    """Generate motion from text prompt using the backend motion API directly."""
    safe_ws = validate_id(workspace_id, "workspace_id")
    
    payload: dict[str, Any] = {"prompt": prompt}
    if duration is not None:
        payload["duration"] = duration
    if checkpoint:
        payload["checkpoint"] = checkpoint
    if seed is not None:
        payload["seed"] = seed
    if target_skeleton != "core":
        payload["target_skeleton"] = target_skeleton
    if not post_process:
        payload["post_process"] = False
    if cfg_weight is not None:
        payload["cfg_weight"] = cfg_weight
    if num_denoising_steps is not None:
        payload["num_denoising_steps"] = num_denoising_steps
    if target_bones:
        payload["target_bones"] = target_bones
    if input_asset_id:
        payload["input_asset_id"] = input_asset_id
    
    result = await backend_call(
        backend.request_json("POST", "/motion", payload=payload)
    )
    if not isinstance(result, dict) or "job_id" not in result:
        raise ToolError("Invalid motion generation response")
    
    return {
        "job_id": result["job_id"],
        "status": result.get("status", "queued"),
        "message": result.get("message", "Motion generation job queued"),
        "workspace_id": result.get("workspace_id"),
        "operation_id": result.get("operation_id"),
    }


def register_composite_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def generate_mesh_tool(
        workspace_id: str, image_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        retopo: bool = False, texture: bool = False, rig: bool = False, refine: bool = False,
        polycount: int | None = None, texture_params: dict | None = None, refine_params: dict | None = None,
    ) -> dict:
        """Generate 3D mesh from image with optional retopo/texture/rig/refine chain."""
        return await generate_mesh(backend, workspace_id, image_file_id, model_id, available_vram_mb,
                                   retopo, texture, rig, refine, polycount, texture_params, refine_params)

    @server.tool()
    async def texture_mesh_tool(
        workspace_id: str, mesh_file_id: str, image_file_id: str | None = None,
        model_id: str | None = None, available_vram_mb: int | None = None,
        material_style: str = "realistic", texture_resolution: int = 2048,
    ) -> dict:
        """Apply PBR texture to existing mesh."""
        return await texture_mesh(backend, workspace_id, mesh_file_id, image_file_id,
                                  model_id, available_vram_mb, material_style, texture_resolution)

    @server.tool()
    async def auto_rig_mesh_tool(
        workspace_id: str, mesh_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        faces_target_count: int | None = None,
        top_k: int | None = None, top_p: float | None = None, temperature: float | None = None,
        repetition_penalty: float | None = None, num_beams: int | None = None,
        use_skeleton: bool | None = None, use_transfer: bool | None = None, use_postprocess: bool | None = None,
    ) -> dict:
        """Auto-rig mesh (skeleton + skinning weights)."""
        return await auto_rig_mesh(backend, workspace_id, mesh_file_id, model_id, available_vram_mb,
                                   faces_target_count, top_k=top_k, top_p=top_p, temperature=temperature,
                                   repetition_penalty=repetition_penalty, num_beams=num_beams,
                                   use_skeleton=use_skeleton, use_transfer=use_transfer,
                                   use_postprocess=use_postprocess)

    @server.tool()
    async def retopologize_mesh_tool(
        workspace_id: str, mesh_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        quad_ratio: float = 0.95, target_polycount: int | None = None,
    ) -> dict:
        """Retopologize mesh (quad-dominant remeshing)."""
        return await retopologize_mesh(backend, workspace_id, mesh_file_id, model_id, available_vram_mb, quad_ratio, target_polycount)

    @server.tool()
    async def refine_mesh_tool(
        workspace_id: str, mesh_file_id: str, image_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        resolution: int = 1024, num_inference_steps: int = 25, remove_background: bool = False,
    ) -> dict:
        """Refine mesh geometry (image-conditioned)."""
        return await refine_mesh(backend, workspace_id, mesh_file_id, image_file_id, model_id, available_vram_mb,
                                 resolution, num_inference_steps, remove_background)

    @server.tool()
    async def unwrap_uv_tool(
        workspace_id: str, mesh_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        distortion_threshold: float = 1.25, pack_method: str = "blender",
    ) -> dict:
        """Unwrap UV on existing mesh."""
        return await unwrap_uv(backend, workspace_id, mesh_file_id, model_id, available_vram_mb,
                               distortion_threshold, pack_method)

    @server.tool()
    async def segment_mesh_tool(
        workspace_id: str, mesh_file_id: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        num_parts: int = 8, method: str = "semantic",
    ) -> dict:
        """Segment mesh into semantic parts."""
        return await segment_mesh(backend, workspace_id, mesh_file_id, model_id, available_vram_mb,
                                  num_parts, method)

    @server.tool()
    async def generate_motion_tool(
        workspace_id: str, prompt: str,
        model_id: str | None = None, available_vram_mb: int | None = None,
        duration: float | None = None, checkpoint: str | None = None,
        seed: int | None = None, target_skeleton: str = "core",
        post_process: bool = True, cfg_weight: float | None = None,
        num_denoising_steps: int | None = None,
        target_bones: list[str] | None = None,
        input_asset_id: str | None = None,
    ) -> dict:
        """Generate motion from text prompt using ARDY."""
        return await generate_motion(backend, workspace_id, prompt, model_id, available_vram_mb,
                                     duration, checkpoint, seed, target_skeleton, post_process,
                                     cfg_weight, num_denoising_steps, target_bones, input_asset_id)
"""Agent-oriented composite tools backed by validated asynchronous workflows."""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, safe_attempts, safe_run, validate_id


async def _model_catalog(backend: BackendClient, feature: str) -> tuple[list[str], dict[str, dict[str, Any]]]:
    payload = await backend_call(
        backend.request_json("GET", "/api/v1/models", params={"feature": feature})
    )
    if not isinstance(payload, dict):
        raise ToolError(f"Invalid model catalog response for feature '{feature}'")

    models = payload.get("models")
    details = payload.get("model_details")
    if not isinstance(models, list) or not isinstance(details, dict):
        raise ToolError(f"Incomplete model catalog for feature '{feature}'")

    model_ids = [item for item in models if isinstance(item, str)]
    model_details = {
        model_id: info
        for model_id, info in details.items()
        if isinstance(model_id, str) and isinstance(info, dict)
    }
    return model_ids, model_details


def _model_is_ready(details: dict[str, Any]) -> bool:
    return (
        details.get("enabled") is True
        and details.get("weights_available") is True
        and details.get("status") == "ready"
    )


async def _select_model(
    backend: BackendClient,
    feature: str,
    model_id: str | None = None,
) -> tuple[str, dict[str, Any]]:
    """Select only a backend-reported ready model; never guess between candidates."""
    model_ids, details = await _model_catalog(backend, feature)
    if not model_ids:
        raise ToolError(f"No models are configured for feature '{feature}'")

    ready = [
        candidate
        for candidate in model_ids
        if _model_is_ready(details.get(candidate, {}))
    ]

    if model_id is not None:
        if model_id not in model_ids:
            raise ToolError(f"Model '{model_id}' is not registered for feature '{feature}'")
        selected = details.get(model_id, {})
        if not _model_is_ready(selected):
            reason = selected.get("readiness_reason") or selected.get("status") or "not ready"
            raise ToolError(f"Model '{model_id}' is not ready for '{feature}': {reason}")
        return model_id, selected

    if not ready:
        raise ToolError(f"No ready model with installed weights is available for '{feature}'")

    defaults = [
        candidate
        for candidate in ready
        if details[candidate].get("default_for_feature") is True
    ]
    if len(defaults) == 1:
        selected_id = defaults[0]
        return selected_id, details[selected_id]
    if len(defaults) > 1:
        raise ToolError(
            f"Multiple ready models are marked default for '{feature}'; specify model_id"
        )
    if len(ready) == 1:
        selected_id = ready[0]
        return selected_id, details[selected_id]

    raise ToolError(
        f"Multiple models are ready for '{feature}' and no unique default exists; "
        "call list_models and specify model_id"
    )


def _idem(workspace_id: str, definition: dict[str, Any], runtime_inputs: dict[str, Any]) -> str:
    """Stable key: an ambiguous network retry must deduplicate the same mutation."""
    canonical = json.dumps(
        [workspace_id, definition, runtime_inputs],
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "cmp_" + hashlib.sha256(canonical).hexdigest()[:32]


async def _validate_workflow(
    backend: BackendClient,
    workspace_id: str,
    definition: dict[str, Any],
    runtime_inputs: dict[str, Any],
) -> dict[str, Any]:
    result = await backend_call(
        backend.request_json(
            "POST",
            "/api/v1/workflows/validate",
            payload={
                "definition": definition,
                "workspace_id": workspace_id,
                "runtime_inputs": runtime_inputs,
                "require_model_weights": True,
            },
        )
    )
    if not isinstance(result, dict):
        raise ToolError("ForMesh3D returned an invalid workflow validation response")
    if result.get("valid") is not True:
        diagnostics = result.get("diagnostics")
        raise ToolError(f"Workflow validation failed: {diagnostics}")
    return result


async def _submit_workflow(
    backend: BackendClient,
    workspace_id: str,
    definition: dict[str, Any],
    runtime_inputs: dict[str, Any],
    models_used: dict[str, str],
) -> dict[str, Any]:
    safe_workspace_id = validate_id(workspace_id, "workspace_id")
    await _validate_workflow(backend, safe_workspace_id, definition, runtime_inputs)

    idempotency_key = _idem(safe_workspace_id, definition, runtime_inputs)
    result = await backend_call(
        backend.request_json(
            "POST",
            "/api/v1/workflows/runs",
            payload={
                "workspace_id": safe_workspace_id,
                "idempotency_key": idempotency_key,
                "definition": definition,
                "runtime_inputs": runtime_inputs,
                "require_model_weights": True,
            },
        )
    )
    if not isinstance(result, dict) or not isinstance(result.get("run"), dict):
        raise ToolError("ForMesh3D returned an invalid workflow run response")

    run = result["run"]
    run_id = run.get("run_id") or run.get("id")
    if not isinstance(run_id, str) or not run_id:
        raise ToolError("ForMesh3D workflow response did not contain a canonical run_id")

    return {
        "run_id": run_id,
        "status": run.get("status", "unknown"),
        "workspace_id": safe_workspace_id,
        "models_used": models_used,
        "idempotency_key": idempotency_key,
        "deduplicated": bool(result.get("deduplicated", False)),
        "run": safe_run(run),
        "attempts": safe_attempts(result.get("attempts", [])),
        "next_step": "Poll get_workflow_run(run_id); do not treat submission as completion.",
    }


def _node_parameters(model_id: str, parameters: dict[str, Any] | None) -> dict[str, Any]:
    # The selected canonical model ID cannot be overridden by a parameter dictionary.
    return {**(parameters or {}), "model_id": model_id}


def _build_gen_wf(
    image_file_id: str,
    models: dict[str, str],
    stage_parameters: dict[str, dict[str, Any] | None],
    enabled_stages: tuple[str, ...],
) -> tuple[dict[str, Any], dict[str, Any]]:
    nodes: list[dict[str, Any]] = [
        {"id": "img_in", "type": "image_input"},
        {
            "id": "gen",
            "type": "image_to_3d",
            "parameters": _node_parameters(models["image_to_3d"], stage_parameters.get("image_to_3d")),
        },
    ]
    edges: list[dict[str, Any]] = [
        {
            "id": "e_image_gen",
            "source": {"node_id": "img_in", "port_id": "image"},
            "target": {"node_id": "gen", "port_id": "image"},
        }
    ]
    last_node = "gen"
    stage_definitions = {
        "retopo": ("retopology", "retopo", "mesh_retopology"),
        "texture": ("texture_pbr", "texture", "image_mesh_painting"),
        "rig": ("auto_rig", "rig", "auto_rig"),
        "refine": ("mesh_refinement", "refine", "mesh_refinement"),
    }

    for index, stage in enumerate(("retopo", "texture", "rig", "refine"), start=1):
        if stage not in enabled_stages:
            continue
        node_type, node_id, feature = stage_definitions[stage]
        nodes.append(
            {
                "id": node_id,
                "type": node_type,
                "parameters": _node_parameters(models[feature], stage_parameters.get(stage)),
            }
        )
        edges.append(
            {
                "id": f"e_{last_node}_{node_id}",
                "source": {"node_id": last_node, "port_id": "mesh"},
                "target": {"node_id": node_id, "port_id": "mesh"},
            }
        )
        if stage in ("texture", "refine"):
            edges.append(
                {
                    "id": f"e_image_{node_id}",
                    "source": {"node_id": "img_in", "port_id": "image"},
                    "target": {"node_id": node_id, "port_id": "image"},
                }
            )
        last_node = node_id

    nodes.append({"id": "out", "type": "output_mesh"})
    edges.append(
        {
            "id": "e_output",
            "source": {"node_id": last_node, "port_id": "mesh"},
            "target": {"node_id": "out", "port_id": "mesh"},
        }
    )
    return {"nodes": nodes, "edges": edges}, {"img_in": {"file_id": image_file_id}}


def _build_tex_wf(
    mesh_file_id: str,
    image_file_id: str | None,
    model_id: str,
    parameters: dict[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    nodes: list[dict[str, Any]] = [{"id": "mesh_in", "type": "mesh_input"}]
    edges: list[dict[str, Any]] = []
    runtime_inputs: dict[str, Any] = {"mesh_in": {"file_id": mesh_file_id}}
    if image_file_id:
        nodes.insert(0, {"id": "img_in", "type": "image_input"})
        runtime_inputs["img_in"] = {"file_id": image_file_id}
        edges.append(
            {
                "id": "e_image",
                "source": {"node_id": "img_in", "port_id": "image"},
                "target": {"node_id": "tex", "port_id": "image"},
            }
        )
    nodes.extend(
        [
            {
                "id": "tex",
                "type": "texture_pbr",
                "parameters": _node_parameters(model_id, parameters),
            },
            {"id": "out", "type": "output_mesh"},
        ]
    )
    edges.extend(
        [
            {
                "id": "e_mesh",
                "source": {"node_id": "mesh_in", "port_id": "mesh"},
                "target": {"node_id": "tex", "port_id": "mesh"},
            },
            {
                "id": "e_output",
                "source": {"node_id": "tex", "port_id": "mesh"},
                "target": {"node_id": "out", "port_id": "mesh"},
            },
        ]
    )
    return {"nodes": nodes, "edges": edges}, runtime_inputs


def _build_rig_wf(
    mesh_file_id: str,
    model_id: str,
    parameters: dict[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    return _build_simple_wf(mesh_file_id, "auto_rig", model_id, parameters, node_id="rig")


def _build_simple_wf(
    mesh_file_id: str,
    node_type: str,
    model_id: str,
    parameters: dict[str, Any] | None,
    node_id: str,
    image_file_id: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    nodes: list[dict[str, Any]] = [{"id": "mesh_in", "type": "mesh_input"}]
    edges: list[dict[str, Any]] = []
    runtime_inputs: dict[str, Any] = {"mesh_in": {"file_id": mesh_file_id}}
    if image_file_id:
        nodes.insert(0, {"id": "img_in", "type": "image_input"})
        runtime_inputs["img_in"] = {"file_id": image_file_id}
        edges.append(
            {
                "id": "e_image",
                "source": {"node_id": "img_in", "port_id": "image"},
                "target": {"node_id": node_id, "port_id": "image"},
            }
        )
    nodes.extend(
        [
            {
                "id": node_id,
                "type": node_type,
                "parameters": _node_parameters(model_id, parameters),
            },
            {"id": "out", "type": "output_mesh"},
        ]
    )
    edges.extend(
        [
            {
                "id": "e_mesh",
                "source": {"node_id": "mesh_in", "port_id": "mesh"},
                "target": {"node_id": node_id, "port_id": "mesh"},
            },
            {
                "id": "e_output",
                "source": {"node_id": node_id, "port_id": "mesh"},
                "target": {"node_id": "out", "port_id": "mesh"},
            },
        ]
    )
    return {"nodes": nodes, "edges": edges}, runtime_inputs


async def _select_models_for_chain(
    backend: BackendClient,
    requests: list[tuple[str, str | None]],
) -> dict[str, str]:
    # Model catalogs are independent read-only calls; resolve them concurrently.
    selected = await asyncio.gather(
        *(_select_model(backend, feature, requested_id) for feature, requested_id in requests)
    )
    return {
        feature: model_id
        for (feature, _), (model_id, _details) in zip(requests, selected, strict=True)
    }


async def generate_mesh(
    backend: BackendClient,
    workspace_id: str,
    image_file_id: str,
    model_id: str | None = None,
    retopo: bool = False,
    texture: bool = False,
    rig: bool = False,
    refine: bool = False,
    parameters: dict[str, Any] | None = None,
    retopo_model_id: str | None = None,
    texture_model_id: str | None = None,
    rig_model_id: str | None = None,
    refine_model_id: str | None = None,
    retopo_parameters: dict[str, Any] | None = None,
    texture_parameters: dict[str, Any] | None = None,
    rig_parameters: dict[str, Any] | None = None,
    refine_parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(image_file_id, "image_file_id")
    requests: list[tuple[str, str | None]] = [("image_to_3d", model_id)]
    enabled_stages: list[str] = []
    stage_options = (
        (retopo, "retopo", "mesh_retopology", retopo_model_id, retopo_parameters),
        (texture, "texture", "image_mesh_painting", texture_model_id, texture_parameters),
        (rig, "rig", "auto_rig", rig_model_id, rig_parameters),
        (refine, "refine", "mesh_refinement", refine_model_id, refine_parameters),
    )
    for enabled, stage, feature, requested_model, stage_params in stage_options:
        if enabled:
            enabled_stages.append(stage)
            requests.append((feature, requested_model))
        elif requested_model is not None or stage_params is not None:
            raise ToolError(f"Set {stage}=true before supplying its model ID or parameters")

    selected_models = await _select_models_for_chain(backend, requests)
    stage_parameters = {
        "image_to_3d": parameters,
        "retopo": retopo_parameters,
        "texture": texture_parameters,
        "rig": rig_parameters,
        "refine": refine_parameters,
    }
    definition, runtime_inputs = _build_gen_wf(
        image_file_id,
        selected_models,
        stage_parameters,
        tuple(enabled_stages),
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        selected_models,
    )


async def texture_mesh(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    image_file_id: str | None = None,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    if image_file_id:
        validate_id(image_file_id, "image_file_id")
    selected_model, _ = await _select_model(backend, "image_mesh_painting", model_id)
    definition, runtime_inputs = _build_tex_wf(
        mesh_file_id, image_file_id, selected_model, parameters
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"image_mesh_painting": selected_model},
    )


async def auto_rig_mesh(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    selected_model, _ = await _select_model(backend, "auto_rig", model_id)
    definition, runtime_inputs = _build_rig_wf(mesh_file_id, selected_model, parameters)
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"auto_rig": selected_model},
    )


async def retopologize_mesh(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    selected_model, _ = await _select_model(backend, "mesh_retopology", model_id)
    definition, runtime_inputs = _build_simple_wf(
        mesh_file_id, "retopology", selected_model, parameters, node_id="retopo"
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"mesh_retopology": selected_model},
    )


async def refine_mesh(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    image_file_id: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    validate_id(image_file_id, "image_file_id")
    selected_model, _ = await _select_model(backend, "mesh_refinement", model_id)
    definition, runtime_inputs = _build_simple_wf(
        mesh_file_id,
        "mesh_refinement",
        selected_model,
        parameters,
        node_id="refine",
        image_file_id=image_file_id,
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"mesh_refinement": selected_model},
    )


async def unwrap_uv(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    selected_model, _ = await _select_model(backend, "uv_unwrapping", model_id)
    definition, runtime_inputs = _build_simple_wf(
        mesh_file_id, "uv_unwrap", selected_model, parameters, node_id="unwrap"
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"uv_unwrapping": selected_model},
    )


async def segment_mesh(
    backend: BackendClient,
    workspace_id: str,
    mesh_file_id: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
) -> dict[str, Any]:
    validate_id(mesh_file_id, "mesh_file_id")
    selected_model, _ = await _select_model(backend, "mesh_segmentation", model_id)
    definition, runtime_inputs = _build_simple_wf(
        mesh_file_id, "segmentation", selected_model, parameters, node_id="segment"
    )
    return await _submit_workflow(
        backend,
        workspace_id,
        definition,
        runtime_inputs,
        {"mesh_segmentation": selected_model},
    )


async def generate_motion(
    backend: BackendClient,
    workspace_id: str,
    prompt: str,
    model_id: str | None = None,
    parameters: dict[str, Any] | None = None,
    seed: int | None = None,
    target_skeleton: str | None = None,
    target_bones: list[str] | None = None,
    input_asset_id: str | None = None,
) -> dict[str, Any]:
    safe_workspace_id = validate_id(workspace_id, "workspace_id")
    if not prompt.strip():
        raise ToolError("prompt must not be empty")
    selected_model, _ = await _select_model(backend, "motion_generation", model_id)

    payload: dict[str, Any] = {
        "prompt": prompt.strip(),
        "workspace_id": safe_workspace_id,
        "model_preference": selected_model,
    }
    if parameters is not None:
        payload["model_parameters"] = parameters
    if seed is not None:
        payload["seed"] = seed
    if target_skeleton is not None:
        payload["target_skeleton"] = target_skeleton
    if target_bones is not None:
        payload["target_bones"] = target_bones
    if input_asset_id is not None:
        payload["input_asset_id"] = validate_id(input_asset_id, "input_asset_id")

    result = await backend_call(
        backend.request_json("POST", "/api/v1/motion", payload=payload)
    )
    if not isinstance(result, dict) or not isinstance(result.get("job_id"), str):
        raise ToolError("ForMesh3D returned an invalid motion job response")

    return {
        "job_id": result["job_id"],
        "status": result.get("status", "queued"),
        "message": result.get("message", "Motion generation job queued"),
        "workspace_id": result.get("workspace_id") or safe_workspace_id,
        "operation_id": result.get("operation_id"),
        "model_used": selected_model,
    }


def register_composite_tools(server: FastMCP, backend: BackendClient) -> None:
    @server.tool()
    async def generate_mesh_tool(
        workspace_id: str,
        image_file_id: str,
        model_id: str | None = None,
        retopo: bool = False,
        texture: bool = False,
        rig: bool = False,
        refine: bool = False,
        parameters: dict[str, Any] | None = None,
        retopo_model_id: str | None = None,
        texture_model_id: str | None = None,
        rig_model_id: str | None = None,
        refine_model_id: str | None = None,
        retopo_parameters: dict[str, Any] | None = None,
        texture_parameters: dict[str, Any] | None = None,
        rig_parameters: dict[str, Any] | None = None,
        refine_parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue image-to-3D plus optional stages; returns a workflow run_id."""
        return await generate_mesh(
            backend, workspace_id, image_file_id, model_id, retopo, texture, rig, refine,
            parameters, retopo_model_id, texture_model_id, rig_model_id, refine_model_id,
            retopo_parameters, texture_parameters, rig_parameters, refine_parameters,
        )

    @server.tool()
    async def texture_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        image_file_id: str | None = None,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue PBR texture painting; returns a workflow run_id."""
        return await texture_mesh(backend, workspace_id, mesh_file_id, image_file_id, model_id, parameters)

    @server.tool()
    async def auto_rig_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue auto-rigging; returns a workflow run_id."""
        return await auto_rig_mesh(backend, workspace_id, mesh_file_id, model_id, parameters)

    @server.tool()
    async def retopologize_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue retopology; returns a workflow run_id."""
        return await retopologize_mesh(backend, workspace_id, mesh_file_id, model_id, parameters)

    @server.tool()
    async def refine_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        image_file_id: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue image-conditioned refinement; returns a workflow run_id."""
        return await refine_mesh(backend, workspace_id, mesh_file_id, image_file_id, model_id, parameters)

    @server.tool()
    async def unwrap_uv_tool(
        workspace_id: str,
        mesh_file_id: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue UV unwrapping; returns a workflow run_id."""
        return await unwrap_uv(backend, workspace_id, mesh_file_id, model_id, parameters)

    @server.tool()
    async def segment_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate and queue mesh segmentation; returns a workflow run_id."""
        return await segment_mesh(backend, workspace_id, mesh_file_id, model_id, parameters)

    @server.tool()
    async def generate_motion_tool(
        workspace_id: str,
        prompt: str,
        model_id: str | None = None,
        parameters: dict[str, Any] | None = None,
        seed: int | None = None,
        target_skeleton: str | None = None,
        target_bones: list[str] | None = None,
        input_asset_id: str | None = None,
    ) -> dict[str, Any]:
        """Queue motion synthesis and return a scheduler job_id plus optional operation_id."""
        return await generate_motion(
            backend, workspace_id, prompt, model_id, parameters, seed,
            target_skeleton, target_bones, input_asset_id,
        )

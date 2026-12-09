"""Unit tests for composite MCP workflow submission and model selection."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from fastmcp.exceptions import ToolError

from tools import composite


def _ready_catalog(model_id: str, *, default: bool = True) -> dict[str, Any]:
    return {
        "models": [model_id],
        "model_details": {
            model_id: {
                "enabled": True,
                "weights_available": True,
                "status": "ready",
                "default_for_feature": default,
            }
        },
    }


class FakeBackend:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    async def request_json(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append((method, path, kwargs))
        if path == "/api/v1/models":
            feature = kwargs["params"]["feature"]
            return _ready_catalog(f"{feature}-model")
        if path == "/api/v1/workflows/validate":
            return {"valid": True, "diagnostics": []}
        if path == "/api/v1/workflows/runs":
            return {
                "run": {
                    "run_id": "run_123",
                    "workspace_id": "workspace_123",
                    "status": "queued",
                },
                "attempts": [],
                "deduplicated": False,
            }
        if path == "/api/v1/motion":
            return {
                "job_id": "job_123",
                "status": "queued",
                "message": "queued",
                "workspace_id": "workspace_123",
                "operation_id": "op_123",
            }
        raise AssertionError(f"Unexpected backend call: {method} {path}")


class TestWorkflowBuilders:
    def test_generation_uses_file_ids_and_explicit_models_for_each_stage(self) -> None:
        definition, runtime_inputs = composite._build_gen_wf(
            "file_image",
            {
                "image_to_3d": "shape-model",
                "mesh_retopology": "retopo-model",
                "image_mesh_painting": "texture-model",
                "mesh_refinement": "refine-model",
            },
            {
                "image_to_3d": {"seed": 7},
                "retopo": {"quad_ratio": 0.8},
                "texture": {"texture_resolution": 1024},
                "refine": {"resolution": 512},
            },
            ("retopo", "texture", "refine"),
        )

        assert runtime_inputs == {"img_in": {"file_id": "file_image"}}
        nodes = {node["id"]: node for node in definition["nodes"]}
        assert nodes["gen"]["parameters"] == {"seed": 7, "model_id": "shape-model"}
        assert nodes["retopo"]["parameters"] == {
            "quad_ratio": 0.8,
            "model_id": "retopo-model",
        }
        assert nodes["refine"]["parameters"] == {
            "resolution": 512,
            "model_id": "refine-model",
        }
        image_conditioned_targets = {
            edge["target"]["node_id"]
            for edge in definition["edges"]
            if edge["source"] == {"node_id": "img_in", "port_id": "image"}
        }
        assert image_conditioned_targets == {"gen", "texture", "refine"}

    def test_texture_and_mesh_inputs_use_file_id_binding(self) -> None:
        _, runtime_inputs = composite._build_tex_wf(
            "file_mesh", "file_image", "texture-model", {"texture_resolution": 1024}
        )
        assert runtime_inputs == {
            "mesh_in": {"file_id": "file_mesh"},
            "img_in": {"file_id": "file_image"},
        }

    def test_simple_workflow_supports_image_conditioning(self) -> None:
        definition, runtime_inputs = composite._build_simple_wf(
            "file_mesh",
            "mesh_refinement",
            "refine-model",
            {"resolution": 512},
            node_id="refine",
            image_file_id="file_image",
        )
        assert runtime_inputs == {
            "mesh_in": {"file_id": "file_mesh"},
            "img_in": {"file_id": "file_image"},
        }
        assert any(
            edge["source"] == {"node_id": "img_in", "port_id": "image"}
            and edge["target"] == {"node_id": "refine", "port_id": "image"}
            for edge in definition["edges"]
        )


class TestSelectModel:
    def test_uses_unique_ready_default(self) -> None:
        backend = FakeBackend()
        model_id, details = asyncio.run(composite._select_model(backend, "image_to_3d"))
        assert model_id == "image_to_3d-model"
        assert details["status"] == "ready"

    def test_rejects_explicit_model_that_is_not_ready(self) -> None:
        class Backend(FakeBackend):
            async def request_json(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
                if path == "/api/v1/models":
                    return {
                        "models": ["missing-model"],
                        "model_details": {
                            "missing-model": {
                                "enabled": True,
                                "weights_available": False,
                                "status": "weights_missing",
                                "readiness_reason": "checkpoint missing",
                            }
                        },
                    }
                return await super().request_json(method, path, **kwargs)

        with pytest.raises(ToolError, match="not ready"):
            asyncio.run(composite._select_model(Backend(), "image_to_3d", "missing-model"))

    def test_requires_explicit_choice_when_ready_models_are_ambiguous(self) -> None:
        class Backend(FakeBackend):
            async def request_json(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
                if path == "/api/v1/models":
                    return {
                        "models": ["model-a", "model-b"],
                        "model_details": {
                            "model-a": {
                                "enabled": True,
                                "weights_available": True,
                                "status": "ready",
                            },
                            "model-b": {
                                "enabled": True,
                                "weights_available": True,
                                "status": "ready",
                            },
                        },
                    }
                return await super().request_json(method, path, **kwargs)

        with pytest.raises(ToolError, match="specify model_id"):
            asyncio.run(composite._select_model(Backend(), "image_to_3d"))


class TestCompositeSubmission:
    def test_generation_returns_run_id_without_polling(self) -> None:
        backend = FakeBackend()
        result = asyncio.run(composite.generate_mesh(
            backend,
            "workspace_123",
            "file_image",
            model_id="image_to_3d-model",
            retopo=True,
            refine=True,
            retopo_model_id="mesh_retopology-model",
            refine_model_id="mesh_refinement-model",
            retopo_parameters={"quad_ratio": 0.85},
            refine_parameters={"resolution": 512},
        ))

        assert result["run_id"] == "run_123"
        assert result["status"] == "queued"
        assert "job_id" not in result
        validate_call = next(call for call in backend.calls if call[1] == "/api/v1/workflows/validate")
        run_call = next(call for call in backend.calls if call[1] == "/api/v1/workflows/runs")
        assert validate_call[2]["payload"]["runtime_inputs"] == {
            "img_in": {"file_id": "file_image"}
        }
        assert run_call[2]["payload"]["idempotency_key"] == result["idempotency_key"]
        run_definition = run_call[2]["payload"]["definition"]
        image_targets = {
            edge["target"]["node_id"]
            for edge in run_definition["edges"]
            if edge["source"] == {"node_id": "img_in", "port_id": "image"}
        }
        assert image_targets == {"gen", "refine"}
        assert not any("/workflows/runs/" in path for _, path, _ in backend.calls)

    def test_rejects_parameters_for_disabled_stage(self) -> None:
        backend = FakeBackend()
        with pytest.raises(ToolError, match="Set texture=true"):
            asyncio.run(composite.generate_mesh(
                backend,
                "workspace_123",
                "file_image",
                texture_parameters={"texture_resolution": 1024},
            ))

    def test_motion_uses_workspace_and_model_preference(self) -> None:
        backend = FakeBackend()
        result = asyncio.run(composite.generate_motion(
            backend,
            "workspace_123",
            "walk forward",
            model_id="motion_generation-model",
            parameters={"duration": 6.0},
        ))
        motion_call = next(call for call in backend.calls if call[1] == "/api/v1/motion")
        payload = motion_call[2]["payload"]

        assert result["job_id"] == "job_123"
        assert result["operation_id"] == "op_123"
        assert payload["workspace_id"] == "workspace_123"
        assert payload["model_preference"] == "motion_generation-model"
        assert payload["model_parameters"] == {"duration": 6.0}
        assert "available_vram_mb" not in payload

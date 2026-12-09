"""Unit tests for composite workflow builders (MCP-26)."""

from __future__ import annotations

from typing import Any

import pytest

from tools import composite


def _fake_backend(models: dict[str, Any]) -> Any:
    """Return a fake backend whose `request_json` returns `models` for /api/v1/models."""

    class FakeBackend:
        async def request_json(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
            if path == "/api/v1/models":
                return models
            raise AssertionError(f"Unexpected path: {path}")

    return FakeBackend()


class TestBuildGenWf:
    """Tests for _build_gen_wf (image-to-3D workflow)."""

    def test_returns_node_keyed_image_input(self) -> None:
        defn, inputs = composite._build_gen_wf("img_abc", "model_xyz", 50000, {})
        assert inputs == {"img_in": {"asset_id": "img_abc"}}

    def test_has_image_input_node(self) -> None:
        defn, _ = composite._build_gen_wf("img_abc", "model_xyz", 50000, {})
        node_ids = [n["id"] for n in defn["nodes"]]
        assert "img_in" in node_ids
        assert "gen" in node_ids
        assert "out" in node_ids


class TestBuildTexWf:
    """Tests for _build_tex_wf (texture workflow)."""

    def test_returns_node_keyed_mesh_input(self) -> None:
        defn, inputs = composite._build_tex_wf("mesh_abc", None, "model_xyz", "realistic", 2048)
        assert inputs == {"mesh_in": {"asset_id": "mesh_abc"}}

    def test_forwards_material_and_resolution(self) -> None:
        defn, _ = composite._build_tex_wf("mesh_abc", None, "model_xyz", "stylized", 1024)
        tex_node = next(n for n in defn["nodes"] if n["id"] == "tex")
        assert tex_node["parameters"]["material_style"] == "stylized"
        assert tex_node["parameters"]["texture_resolution"] == 1024

    def test_includes_image_input_when_provided(self) -> None:
        defn, inputs = composite._build_tex_wf("mesh_abc", "img_def", "model_xyz", "realistic", 2048)
        assert inputs == {"mesh_in": {"asset_id": "mesh_abc"}, "img_in": {"asset_id": "img_def"}}
        node_ids = [n["id"] for n in defn["nodes"]]
        assert "img_in" in node_ids


class TestBuildRigWf:
    """Tests for _build_rig_wf (auto-rig workflow)."""

    def test_returns_node_keyed_mesh_input(self) -> None:
        defn, inputs = composite._build_rig_wf("mesh_abc", "model_xyz", None, {})
        assert inputs == {"mesh_in": {"asset_id": "mesh_abc"}}

    def test_includes_extra_params(self) -> None:
        defn, _ = composite._build_rig_wf(
            "mesh_abc", "model_xyz", 10000, {"top_k": 50, "temperature": 0.7}
        )
        rig_node = next(n for n in defn["nodes"] if n["id"] == "rig")
        assert rig_node["parameters"]["top_k"] == 50
        assert rig_node["parameters"]["temperature"] == 0.7


class TestBuildSimpleWf:
    """Tests for _build_simple_wf (refine, unwrap, segment)."""

    def test_returns_node_keyed_mesh_input(self) -> None:
        defn, inputs = composite._build_simple_wf(
            "mesh_abc", "refine", "model_xyz", {"resolution": 1024}
        )
        assert inputs == {"mesh_in": {"asset_id": "mesh_abc"}}

    def test_uses_explicit_node_id(self) -> None:
        defn, _ = composite._build_simple_wf(
            "mesh_abc", "mesh_refinement", "model_xyz", {}, node_id="refi"
        )
        node_ids = [n["id"] for n in defn["nodes"]]
        assert "refi" in node_ids
        assert "mesh" not in node_ids


class TestSelectModel:
    """Tests for _select_model (model selection with readiness filtering)."""

    @pytest.mark.asyncio
    async def test_prefers_default_for_feature(self) -> None:
        backend = _fake_backend({
            "models": ["model-a", "model-b"],
            "model_details": {
                "model-a": {"enabled": True, "weights_available": True, "status": "ready"},
                "model-b": {
                    "enabled": True,
                    "weights_available": True,
                    "status": "ready",
                    "default_for_feature": True,
                },
            },
        })
        model_id, details = await composite._select_model(backend, "image_to_3d", None, None)
        assert model_id == "model-b"

    @pytest.mark.asyncio
    async def test_filters_by_readiness(self) -> None:
        backend = _fake_backend({
            "models": ["model-a", "model-b"],
            "model_details": {
                "model-a": {"enabled": True, "weights_available": False, "status": "missing"},
                "model-b": {"enabled": True, "weights_available": True, "status": "ready"},
            },
        })
        model_id, _ = await composite._select_model(backend, "image_to_3d", None, None)
        assert model_id == "model-b"

    @pytest.mark.asyncio
    async def test_returns_explicit_model_id(self) -> None:
        backend = _fake_backend({
            "models": ["model-a"],
            "model_details": {"model-a": {"enabled": True}},
        })
        model_id, details = await composite._select_model(backend, "image_to_3d", "model-a", None)
        assert model_id == "model-a"
        assert details == {"enabled": True}

"""Contract tests for Hi3D v1.0 mesh refinement router, readiness, and thin adapter."""

from __future__ import annotations

import base64
import io
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import trimesh
from fastapi.testclient import TestClient
from PIL import Image

from adapters.hi3d_adapter import Hi3DMeshRefinementAdapter
from api.dependencies import get_scheduler, verify_api_key
from api.main_multiworker import app as multiworker_app
from api.main_singleworker import app as singleworker_app
from api.routers.system import _is_model_weights_available
from core.scheduler.database_manager import DatabaseManager


class _FakeScheduler:
    def __init__(self, models=None):
        self.models = list(models or [])
        self.scheduled = []

    def get_available_models(self, feature=None):
        return {"mesh_refinement": list(self.models)}

    def validate_model_preference(self, model_preference, feature):
        return feature == "mesh_refinement" and model_preference in self.models

    async def schedule_job(self, req):
        self.scheduled.append(req)
        return "job_refine_test"


def _sample_payloads():
    img_buf = io.BytesIO()
    Image.new("RGB", (16, 16), "white").save(img_buf, format="PNG")
    img_b64 = "data:image/png;base64," + base64.b64encode(img_buf.getvalue()).decode()
    glb_bytes = trimesh.creation.box().export(file_type="glb")
    mesh_b64 = "data:model/gltf-binary;base64," + base64.b64encode(glb_bytes).decode()
    return img_b64, mesh_b64


def test_refine_openapi_and_endpoints(tmp_path, monkeypatch):
    for app in (singleworker_app, multiworker_app):
        paths = set(app.openapi()["paths"].keys())
        assert "/api/v1/refine" in paths
        assert "/api/v1/refine/supported-formats" in paths
        assert "/api/v1/refine/available-models" in paths

    db_file = tmp_path / "refine.db"
    orig_init = DatabaseManager.__init__
    monkeypatch.setattr(
        DatabaseManager,
        "__init__",
        lambda self, database_url=None, **kw: orig_init(self, database_url=f"sqlite:///{db_file}", **kw),
    )

    db = DatabaseManager()
    db.create_workspace("ws_refine_test", "Refine Test")
    db.close()

    sched = _FakeScheduler(["hi3d_v10_mesh_refinement"])
    singleworker_app.dependency_overrides[get_scheduler] = lambda req=None: sched
    singleworker_app.dependency_overrides[verify_api_key] = lambda: True

    try:
        client = TestClient(singleworker_app)
        assert client.get("/api/v1/refine/supported-formats").status_code == 200
        assert client.get("/api/v1/refine/available-models").json()["available_models"] == ["hi3d_v10_mesh_refinement"]

        img_b64, mesh_b64 = _sample_payloads()

        # Happy path + preserve_transform forwarding + SQLite lineage
        ok = client.post(
            "/api/v1/refine",
            json={
                "workspace_id": "ws_refine_test",
                "mesh_base64": mesh_b64,
                "image_base64": img_b64,
                "resolution": 1024,
                "num_inference_steps": 25,
                "seed": 7,
                "preserve_transform": True,
                "output_format": "glb",
            },
        )
        assert ok.status_code == 200, ok.text
        body = ok.json()
        assert body["job_id"] == "job_refine_test"
        assert sched.scheduled[0].feature == "mesh_refinement"
        assert sched.scheduled[0].inputs["preserve_transform"] is True

        db_check = DatabaseManager()
        op = db_check.get_operation(body["operation_id"])
        assert op is not None and op.operation_type == "refine"
        db_check.close()

        # Invalid model_parameters must fail fast with 422
        bad_param = client.post(
            "/api/v1/refine",
            json={
                "workspace_id": "ws_refine_test",
                "mesh_base64": mesh_b64,
                "image_base64": img_b64,
                "model_parameters": {"resolution": 9999},
            },
        )
        assert bad_param.status_code == 422

        bad_fmt = client.post(
            "/api/v1/refine",
            json={
                "workspace_id": "ws_refine_test",
                "mesh_base64": mesh_b64,
                "image_base64": img_b64,
                "model_parameters": {"output_format": "stl"},
            },
        )
        assert bad_fmt.status_code == 422

        # Unknown workspace -> 404
        assert (
            client.post(
                "/api/v1/refine",
                json={"workspace_id": "ws_missing", "mesh_base64": mesh_b64, "image_base64": img_b64},
            ).status_code
            == 404
        )

        # Disabled / no available model -> 422
        sched.models.clear()
        assert (
            client.post(
                "/api/v1/refine",
                json={"workspace_id": "ws_refine_test", "mesh_base64": mesh_b64, "image_base64": img_b64},
            ).status_code
            == 422
        )
    finally:
        singleworker_app.dependency_overrides.clear()


def test_hi3d_adapter_preserve_transform_and_cpu_guard(tmp_path):
    img_path = tmp_path / "ref.png"
    mesh_path = tmp_path / "coarse.glb"
    Image.new("RGB", (16, 16), "white").save(img_path)
    coarse = trimesh.creation.box(extents=(2.0, 2.0, 2.0))
    coarse.apply_translation((10.0, 0.0, 0.0))
    coarse.export(mesh_path)

    adapter = Hi3DMeshRefinementAdapter()
    with pytest.raises(RuntimeError, match="requires CUDA"):
        adapter._load_model()

    class _FakePipe:
        progress_callback = None

        def __call__(self, image, mesh, resolution=1024, num_inference_steps=25, seed=0):
            # Simulate upstream centered & unit-radius output
            unit = trimesh.creation.box(extents=(1.0, 1.0, 1.0))
            return SimpleNamespace(mesh=unit, resolution=resolution)

    adapter._pipeline = _FakePipe()
    adapter._offload = False
    out_file = tmp_path / "out.glb"
    adapter.get_versioned_output_path = lambda ws, op, ext: out_file

    res = adapter._process_request(
        {
            "image_path": str(img_path),
            "mesh_path": str(mesh_path),
            "preserve_transform": True,
            "resolution": 512,
        }
    )
    assert res["success"] is True, res
    loaded = trimesh.load(res["output_mesh_path"], force="mesh")
    assert np.allclose(loaded.vertices.mean(axis=0), [10.0, 0.0, 0.0], atol=1e-2)


def test_hi3d_readiness_requires_dino_and_clip(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    hi3d = tmp_path / "Hi3D"
    (hi3d / "vae").mkdir(parents=True)
    (hi3d / "model_index.json").write_text("{}")
    (hi3d / "vae" / "model.safetensors").write_bytes(b"123")

    cfg = SimpleNamespace(model_id="hi3d_v10_mesh_refinement", model_path=str(hi3d))
    assert _is_model_weights_available(cfg) is False

    for enc in ("dinov2-large", "clip-vit-large-patch14"):
        (tmp_path / enc).mkdir()
        (tmp_path / enc / "config.json").write_text("{}")
    assert _is_model_weights_available(cfg) is True

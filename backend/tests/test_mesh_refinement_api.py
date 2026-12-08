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

from adapters.hi3d.hi3d_adapter import Hi3DMeshRefinementAdapter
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


def test_hi3d_adapter_phase3_guards_progress_cancel_ceiling_and_quads(tmp_path, monkeypatch):
    import torch

    img_path = tmp_path / "ref.png"
    quad_obj = tmp_path / "quad.obj"
    Image.new("RGB", (16, 16), "white").save(img_path)
    quad_obj.write_text("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n")

    # Pre-Ampere (sm < 80) SDPA shim vs sm >= 80 native parity
    import sys
    from patcher.hi3d.pre_ampere_sdpa import _is_pre_ampere, apply_pre_ampere_patch

    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "current_device", lambda: 0)
    monkeypatch.setattr(torch.cuda, "get_device_capability", lambda idx=0: (8, 0))
    assert _is_pre_ampere(torch, 0) is False
    assert apply_pre_ampere_patch(0) is False

    monkeypatch.setattr(torch.cuda, "get_device_capability", lambda idx=0: (7, 5))
    assert _is_pre_ampere(torch, 0) is True
    orig_fa = sys.modules.get("flash_attn")
    try:
        assert apply_pre_ampere_patch(0) is True
        fa = sys.modules["flash_attn"]
        qkv = torch.randn(5, 3, 2, 8)
        cu = torch.tensor([0, 2, 5], dtype=torch.int32)
        assert fa.flash_attn_varlen_qkvpacked_func(qkv, cu, 3).shape == (5, 2, 8)
        q = torch.randn(4, 2, 8)
        kv = torch.randn(6, 2, 2, 8)
        cu_q = torch.tensor([0, 1, 4], dtype=torch.int32)
        cu_k = torch.tensor([0, 2, 6], dtype=torch.int32)
        assert fa.flash_attn_varlen_kvpacked_func(q, kv, cu_q, cu_k, 3, 4).shape == (4, 2, 8)
    finally:
        if orig_fa is None:
            sys.modules.pop("flash_attn", None)
        else:
            sys.modules["flash_attn"] = orig_fa

    adapter = Hi3DMeshRefinementAdapter()

    # Progress callback + quad triangulation + cleanup in finally
    seen_progress = []

    class _OkPipe:
        progress_callback = None

        def __call__(self, image, mesh, resolution=1024, num_inference_steps=25, seed=0):
            assert mesh.faces.shape[1] == 3
            self.progress_callback(SimpleNamespace(pass_index=0, num_passes=1, step=1, num_inference_steps=2))
            return SimpleNamespace(mesh=trimesh.creation.box(), resolution=resolution)

    adapter._pipeline = _OkPipe()
    adapter._offload = False
    adapter.get_versioned_output_path = lambda ws, op, ext: tmp_path / "tri.glb"
    ok = adapter._process_request(
        {
            "image_path": str(img_path),
            "mesh_path": str(quad_obj),
            "progress_callback": lambda s, p, m: seen_progress.append((s, p, m)),
        }
    )
    assert ok["success"] is True
    assert len(seen_progress) == 1 and seen_progress[0][0] == "refining"
    assert adapter._pipeline.progress_callback is None

    # Cancellation
    cancel_res = adapter._process_request(
        {
            "image_path": str(img_path),
            "mesh_path": str(quad_obj),
            "cancel_check": lambda: True,
        }
    )
    assert cancel_res["success"] is False and cancel_res.get("cancelled") is True
    assert adapter._pipeline.progress_callback is None

    # 12M DECODE_FEATURE_CEILING + OOM mapping
    class _ErrPipe:
        progress_callback = None

        def __init__(self, msg):
            self.msg = msg

        def __call__(self, *a, **kw):
            raise RuntimeError(self.msg)

    adapter._pipeline = _ErrPipe("Decoded feature count 13000000 exceeds DECODE_FEATURE_CEILING (12000000)")
    ceil_res = adapter._process_request({"image_path": str(img_path), "mesh_path": str(quad_obj), "resolution": 1536})
    assert ceil_res["success"] is False and "12M" in ceil_res["error"]

    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: None)
    adapter._pipeline = _ErrPipe("CUDA out of memory")
    oom_res = adapter._process_request({"image_path": str(img_path), "mesh_path": str(quad_obj), "resolution": 1536})
    assert oom_res["success"] is False and "out of GPU memory" in oom_res["error"]

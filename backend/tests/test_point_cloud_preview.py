from __future__ import annotations

import struct
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from core.utils.point_cloud_preview import (
    FMPC_MAGIC,
    FMPC_MAX_POINTS,
    resolve_job_preview_path,
    write_fmpc_preview,
)


def test_resolve_job_preview_path_rejects_traversal(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_LOCAL_PATH", str(tmp_path))
    assert resolve_job_preview_path("../escape", "job1") is None
    assert resolve_job_preview_path("ws/bad", "job1") is None
    valid = resolve_job_preview_path("ws_123", "job_123")
    assert valid is not None
    assert valid == (tmp_path / "ws_123" / "previews" / "intermediate_job_123.fmpc").resolve()


def test_write_fmpc_preview_filters_nonfinite_and_bounds_points(tmp_path):
    out = tmp_path / "previews" / "intermediate.fmpc"
    pts = np.array(
        [
            [0.0, 1.0, 2.0],
            [np.nan, 0.0, 0.0],
            [1.0, np.inf, 0.0],
            [-1.0, -2.0, -3.0],
        ],
        dtype=np.float32,
    )
    cols = np.array(
        [
            [1.0, 0.5, 0.0],
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            [0.2, 0.4, 0.8],
        ],
        dtype=np.float32,
    )

    count = write_fmpc_preview(out, pts, cols, max_points=10)
    assert count == 2
    raw = out.read_bytes()
    magic, version, flags, n_pts, reserved = struct.unpack("<4sHHII", raw[:16])
    assert magic == FMPC_MAGIC
    assert version == 1
    assert flags == 1
    assert n_pts == 2
    assert reserved == 0
    assert len(raw) == 16 + 2 * 12 + 2 * 3

    big = np.zeros((FMPC_MAX_POINTS + 500, 3), dtype=np.float32)
    capped = write_fmpc_preview(out, big, max_points=FMPC_MAX_POINTS + 999)
    assert capped == FMPC_MAX_POINTS


def test_trellis_adapter_emits_sparse_structure_preview(tmp_path):
    torch = pytest.importorskip("torch")
    from PIL import Image
    from adapters.trellis_adapter import TrellisImageTo3DAdapter

    img_path = tmp_path / "ref.png"
    Image.new("RGB", (32, 32), (200, 180, 120)).save(img_path)

    class _FakeMesh:
        def __init__(self):
            self.vertices = torch.tensor([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
            self.faces = torch.tensor([[0, 1, 2]])

    class _FakePipeline:
        def preprocess_image(self, im):
            return im

        def get_cond(self, imgs):
            return {"cond": imgs}

        def sample_sparse_structure(self, cond, n, params):
            return torch.tensor([[0, 10, 20, 30], [0, 12, 22, 32]], dtype=torch.int32)

        def sample_slat(self, cond, coords, params):
            return SimpleNamespace(coords=coords)

        def decode_slat(self, slat, formats):
            return {"mesh": [_FakeMesh()]}

    adapter = TrellisImageTo3DAdapter({"model_path": str(tmp_path)})
    adapter._pipeline = _FakePipeline()
    adapter.status = adapter.status.__class__.LOADED
    adapter.get_versioned_output_path = lambda ws, op, ext: tmp_path / f"out{ext}"

    emitted = []
    progress_events = []
    res = adapter.process(
        {
            "image_path": str(img_path),
            "seed": 42,
            "workspace_id": "ws_test",
            "operation_type": "mesh",
        },
        progress_callback=lambda s, f, m: progress_events.append((s, f, m)),
        preview_callback=lambda s, pts, cols=None: emitted.append((s, np.asarray(pts).shape)),
    )
    assert res["success"] is True
    assert any(stage == "sparse_structure" and shape == (2, 3) for stage, shape in emitted)
    assert any(stage == "mesh_extracted" for stage, _ in emitted)
    assert len(progress_events) >= 3


def test_system_job_preview_endpoint_serves_fmpc_during_processing(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import system as system_router

    monkeypatch.setenv("STORAGE_LOCAL_PATH", str(tmp_path))

    preview_path = resolve_job_preview_path("ws_live", "job_live")
    assert preview_path is not None
    pts = np.array([[0.0, 0.0, 0.0], [1.0, 2.0, 3.0]], dtype=np.float32)
    write_fmpc_preview(preview_path, pts)

    class _FakeScheduler:
        async def get_job_status(self, jid: str):
            if jid == "job_live":
                return {
                    "job_id": "job_live",
                    "workspace_id": "ws_live",
                    "status": "processing",
                    "progress": 0.4,
                    "metadata": {"preview_seq": 3},
                }
            if jid == "job_queued_no_seq":
                return {
                    "job_id": "job_queued_no_seq",
                    "workspace_id": "ws_live",
                    "status": "queued",
                    "progress": 0.0,
                    "metadata": {},
                }
            return None

    app = FastAPI()
    app.include_router(system_router.router, prefix="/api/v1/system")
    app.state.scheduler = _FakeScheduler()

    client = TestClient(app)
    queued_resp = client.get("/api/v1/system/jobs/job_queued_no_seq")
    assert queued_resp.status_code == 200
    assert "preview_url" not in queued_resp.json()

    status_resp = client.get("/api/v1/system/jobs/job_live")
    assert status_resp.status_code == 200
    status_data = status_resp.json()
    assert status_data["preview_seq"] == 3
    assert "/api/v1/system/jobs/job_live/preview?seq=3" in status_data["preview_url"]

    prev_resp = client.get("/api/v1/system/jobs/job_live/preview?seq=3")
    assert prev_resp.status_code == 200
    assert prev_resp.headers.get("cache-control") == "no-store"
    assert prev_resp.content[:4] == FMPC_MAGIC

    missing_resp = client.get("/api/v1/system/jobs/unknown_job/preview")
    assert missing_resp.status_code == 404


def test_base_model_process_emits_source_mesh_preview_for_specialist_adapters(tmp_path):
    import trimesh
    from core.models.base import BaseModel, ModelStatus

    mesh_file = tmp_path / "input.glb"
    trimesh.creation.box(extents=(1.0, 2.0, 1.0)).export(str(mesh_file))

    class _FakeSpecialistAdapter(BaseModel):
        def _load_model(self):
            return object()

        def _unload_model(self):
            return None

        def _process_request(self, inputs):
            assert callable(inputs.get("preview_callback"))
            assert callable(inputs.get("progress_callback"))
            return {"success": True, "mesh_path": inputs["mesh_path"]}

        def get_supported_formats(self):
            return {"input": ["glb"], "output": ["glb"]}

        def get_parameter_schema(self):
            return {"parameters": {}}

    adapter = _FakeSpecialistAdapter({"model_path": str(tmp_path)})
    adapter.status = ModelStatus.LOADED
    seen = []
    res = adapter.process(
        {"mesh_path": str(mesh_file), "seed": 1},
        progress_callback=lambda s, f, m: None,
        preview_callback=lambda s, pts, cols=None: seen.append((s, np.asarray(pts).shape)),
    )
    assert res["success"] is True
    assert any(stage == "source_mesh" and shape[0] > 0 and shape[1] == 3 for stage, shape in seen)


def test_thumbnail_generator_uses_meshviewer_radial_background_and_zoom(tmp_path):
    import trimesh
    from PIL import Image
    from core.utils.thumbnail_utils import (
        create_meshviewer_background,
        generate_mesh_thumbnail,
    )

    bg = create_meshviewer_background(128, 128)
    bg_arr = np.asarray(bg)
    # Center matches #5c5c5c (~92), corners match #000000 (0)
    assert 85 <= int(bg_arr[64, 64, 0]) <= 95
    assert int(bg_arr[0, 0, 0]) <= 5

    mesh_file = tmp_path / "box.glb"
    thumb_file = tmp_path / "box_thumb.png"
    trimesh.creation.box(extents=(1.0, 1.8, 1.0)).export(str(mesh_file))
    ok = generate_mesh_thumbnail(str(mesh_file), str(thumb_file), thumbnail_size=(256, 256), overwrite=True)
    assert ok is True
    assert thumb_file.is_file()

    img = np.asarray(Image.open(thumb_file).convert("RGB"))
    assert img.shape == (256, 256, 3)
    # Corner stays dark (no opaque gray floor slab covering the thumbnail)
    assert int(img[4, 4].mean()) <= 15
    # Center has visible bright shaded mesh pixels
    assert int(img[128, 128].mean()) > 100

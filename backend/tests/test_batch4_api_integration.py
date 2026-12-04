"""
Unit and Integration Tests for Milestone 4 (Batch 4):
- B4-T1: Canonical /generate request, feature dispatch, and SQLite operation contracts
- B4-T2: Durable Route & Deep-Link Lookup (/jobs/{job_id} fallback, /workspace/generate/{workspace_id} DB query without inference)
- B4-T3: Specialist Tool Endpoints Operation Integration (WorkspaceStorageManager, operation records, prerequisite validation)
- B4-T4: API Deprecation Guard & Error Hardening (Path sanitization, /mesh-generation/cancel/{job_id} delegation)
"""

import hashlib
import io
import json
import os
import shutil
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Optional

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from api.dependencies import sanitize_error_message
from api.routers import (
    auto_rigging,
    file_upload,
    mesh_generation,
    mesh_retopology,
    mesh_segmentation,
    mesh_uv_unwrapping,
    motion_generation,
    system,
)
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import (
    AssetModel,
    ExecutionStatus,
    JobModel,
    OperationModel,
    PersistenceStatus,
    WorkspaceModel,
    generate_asset_id,
    generate_operation_id,
    generate_workspace_id,
)
from core.scheduler.job_queue import JobRequest
from core.utils.file_utils import WorkspaceStorageManager, get_storage_base_dir


class MockScheduler:
    """Mock scheduler for testing API routers without real GPU hardware."""

    def __init__(self, db_manager: DatabaseManager):
        self.db = db_manager
        self.scheduled_jobs: Dict[str, JobRequest] = {}
        self.cancelled_jobs = set()
        self.model_registry = {
            "stable_fast_3d_image_to_3d": {"capabilities": {"raw_mesh": False, "texture_generation": True}},
            "hunyuan3d_shape_v21_image_to_3d": {"capabilities": {"raw_mesh": True, "texture_generation": True}},
            "trellis2_image_to_3d": {"capabilities": {"raw_mesh": True, "texture_generation": False}},
        }

    async def schedule_job(self, job_request: JobRequest) -> str:
        job_id = getattr(job_request, "job_id", None) or str(uuid.uuid4())
        job_request.job_id = job_id
        self.scheduled_jobs[job_id] = job_request
        return job_id

    async def get_job_status(self, job_id: str) -> Optional[Dict[str, Any]]:
        # Simulate in-memory job if present, else None
        if job_id in self.scheduled_jobs:
            req = self.scheduled_jobs[job_id]
            return {
                "job_id": job_id,
                "status": "queued",
                "progress": 0.0,
                "model_preference": req.model_preference,
                "inputs": req.inputs,
                "metadata": req.metadata,
            }
        return None

    async def cancel_job(self, job_id: str) -> bool:
        self.cancelled_jobs.add(job_id)
        return True

    def validate_model_preference(self, model_id: str, feature: str) -> bool:
        if model_id == "stable_fast_3d_image_to_3d":
            return feature == "image_to_3d"
        return True

    def get_available_models(self, feature: Optional[str] = None) -> Dict[str, Any]:
        return {}


class MockFileStore:
    def __init__(self):
        self.store = {}

    async def store_file_metadata(self, file_id: str, info: dict) -> bool:
        self.store[file_id] = info
        return True

    async def get_file_metadata(self, file_id: str):
        return self.store.get(file_id)


@pytest.fixture
def batch4_app_client(tmp_path, monkeypatch):
    """Set up an isolated test app with mock scheduler, isolated SQLite DB and storage directory."""
    storage_root = tmp_path / "storage"
    storage_root.mkdir(parents=True, exist_ok=True)
    db_file = storage_root / "test_formesh3d.db"
    db_url = f"sqlite:///{db_file}"

    # Patch storage base dir and database URL
    monkeypatch.setenv("DATA_DIR", str(storage_root))
    monkeypatch.setenv("P3D_STORAGE_ROOT", str(storage_root))
    db_file = storage_root / "job_queue.db"
    db_url = f"sqlite:///{db_file}"
    monkeypatch.setenv("DATABASE_URL", db_url)

    db_manager = DatabaseManager(database_url=db_url)
    ws_manager = WorkspaceStorageManager(storage_root=storage_root)

    import core.utils.file_utils as fu
    fu._workspace_storage_instance = ws_manager

    # Monkeypatch singleton helpers to use our isolated instances
    monkeypatch.setattr("api.dependencies.get_database_manager", lambda: db_manager)
    monkeypatch.setattr("core.utils.file_utils.get_storage_base_dir", lambda: storage_root)
    monkeypatch.setattr("api.routers.file_upload.get_storage_base_dir", lambda: storage_root)
    monkeypatch.setattr("api.routers.system.get_storage_base_dir", lambda: storage_root)
    monkeypatch.setattr("api.routers.auto_rigging.get_storage_base_dir", lambda: storage_root)
    monkeypatch.setattr("core.utils.file_utils.get_workspace_storage_manager", lambda: ws_manager)

    test_app = FastAPI()
    mock_scheduler = MockScheduler(db_manager)
    mock_filestore = MockFileStore()

    test_app.state.scheduler = mock_scheduler
    test_app.state.file_store = mock_filestore

    # Register routers matching production API prefix structure
    test_app.include_router(system.router, prefix="/api/v1/system")
    test_app.include_router(system.router, prefix="/api/v1")
    test_app.include_router(file_upload.router, prefix="/api/v1")
    test_app.include_router(mesh_generation.router, prefix="/api/v1")
    test_app.include_router(auto_rigging.router, prefix="/api/v1")
    test_app.include_router(mesh_retopology.router, prefix="/api/v1")
    test_app.include_router(mesh_segmentation.router, prefix="/api/v1")
    test_app.include_router(mesh_uv_unwrapping.router, prefix="/api/v1")
    test_app.include_router(motion_generation.router, prefix="/api/v1")

    client = TestClient(test_app)

    return {
        "client": client,
        "app": test_app,
        "db": db_manager,
        "ws_manager": ws_manager,
        "storage_root": storage_root,
        "scheduler": mock_scheduler,
    }


def _create_sample_png(path: Path) -> bytes:
    img = Image.new("RGBA", (32, 32), color=(0, 255, 0, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    data = buf.getvalue()
    path.write_bytes(data)
    return data


def _create_sample_mesh(path: Path) -> bytes:
    data = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
    path.write_bytes(data)
    return data


# ==============================================================================
# B4-T1: Existing API Endpoint Refactor
# ==============================================================================

def test_b4_t1_image_to_3d_response_and_operation_registration(batch4_app_client):
    """Verify /api/v1/generate resolves workspace_id, enqueues operation, and returns canonical envelope."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage_root = batch4_app_client["storage_root"]

    # First upload an image via file_upload
    img_bytes = io.BytesIO()
    Image.new("RGB", (64, 64), color="blue").save(img_bytes, format="PNG")
    up_resp = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("test_input.png", img_bytes.getvalue(), "image/png")},
    )
    assert up_resp.status_code == 200, up_resp.text
    up_data = up_resp.json()
    asset_id = up_data["asset_id"]
    ws_id = up_data["workspace_id"]

    # Trigger image-to-3D
    gen_resp = client.post(
        "/api/v1/generate",
        json={
            "image_file_id": asset_id,
            "workspace_id": ws_id,
            "quality_mode": "high",
            "model_preference": "hunyuan3d_shape_v21_image_to_3d",
        },
    )
    assert gen_resp.status_code == 200, gen_resp.text
    gen_data = gen_resp.json()

    # Verify canonical response envelope
    assert gen_data["job_id"] == ws_id
    assert gen_data["workspace_id"] == ws_id
    assert gen_data["status"] == "queued"
    assert gen_data["route_path"] == f"/workspace/generate/{ws_id}"
    assert gen_data["operation_id"].startswith("op_")

    # Verify operation record created in SQLite DB
    op = db.get_operation(gen_data["operation_id"])
    assert op is not None
    assert op.operation_type == "generate"
    assert op.workspace_id == ws_id
    assert op.execution_status == ExecutionStatus.QUEUED
    assert op.persistence_status == PersistenceStatus.NOT_SAVED



def test_b4_t1_generate_uses_texture_capability_for_default_mode(batch4_app_client):
    """The single /generate endpoint uses model capabilities to choose the default texture mode."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    scheduler = batch4_app_client["scheduler"]

    image = io.BytesIO()
    Image.new("RGB", (64, 64), color="red").save(image, format="PNG")
    upload = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("textured_input.png", image.getvalue(), "image/png")},
    )
    assert upload.status_code == 200, upload.text

    workspace_id = upload.json()["workspace_id"]
    response = client.post(
        "/api/v1/generate",
        json={
            "image_file_id": upload.json()["asset_id"],
            "workspace_id": workspace_id,
            "model_preference": "stable_fast_3d_image_to_3d",
            "model_parameters": {"texture_resolution": "4K"},
        },
    )
    assert response.status_code == 200, response.text
    data = response.json()
    operation = db.get_operation(data["operation_id"])
    job = scheduler.scheduled_jobs[data["job_id"]]

    assert data["status"] == "queued"
    assert data["workspace_id"] == workspace_id
    assert data["route_path"] == f"/workspace/generate/{workspace_id}"
    assert operation is not None
    assert operation.operation_type == "generate"
    assert job.feature == "image_to_3d"
    assert job.inputs["texture_enabled"] is True
    assert job.inputs["texture_resolution"] == 4096
    assert job.inputs["production_texture_resolution"] == 4096


def test_b4_t1_generate_preserves_texture_mode_inside_unified_feature(batch4_app_client):
    """Texture generation on a raw-capable adapter stays inside the unified image_to_3d feature."""
    client = batch4_app_client["client"]
    scheduler = batch4_app_client["scheduler"]

    image = io.BytesIO()
    Image.new("RGB", (64, 64), color="blue").save(image, format="PNG")
    upload = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("raw_input.png", image.getvalue(), "image/png")},
    )
    assert upload.status_code == 200, upload.text

    response = client.post(
        "/api/v1/generate",
        json={
            "image_file_id": upload.json()["asset_id"],
            "workspace_id": upload.json()["workspace_id"],
            "model_preference": "hunyuan3d_shape_v21_image_to_3d",
            "texture_enabled": True,
        },
    )
    assert response.status_code == 200, response.text
    job = scheduler.scheduled_jobs[response.json()["job_id"]]
    assert job.feature == "image_to_3d"
    assert job.inputs["texture_enabled"] is True


def test_b4_t1_texture_dispatches_prompt_only_painting(batch4_app_client):
    """The unified /texture endpoint routes prompt-only painting to the text paint adapter."""
    client = batch4_app_client["client"]
    scheduler = batch4_app_client["scheduler"]
    mesh = client.post(
        "/api/v1/file-upload/mesh",
        files={"file": ("paint_target.obj", b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "application/octet-stream")},
    )
    assert mesh.status_code == 200, mesh.text

    response = client.post(
        "/api/v1/texture",
        json={
            "mesh_file_id": mesh.json()["file_id"],
            "text_prompt": "weathered copper with dark patina",
            "model_preference": "trellis_text_mesh_painting",
        },
    )
    assert response.status_code == 200, response.text
    job = scheduler.scheduled_jobs[response.json()["job_id"]]
    assert job.feature == "text_mesh_painting"
    assert job.inputs["text_prompt"] == "weathered copper with dark patina"


def test_b4_t1_texture_dispatches_image_guided_painting(batch4_app_client):
    """The unified /texture endpoint routes reference-image painting to the image paint adapter."""
    client = batch4_app_client["client"]
    scheduler = batch4_app_client["scheduler"]
    mesh = client.post(
        "/api/v1/file-upload/mesh",
        files={"file": ("paint_target.obj", b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "application/octet-stream")},
    )
    assert mesh.status_code == 200, mesh.text
    image = io.BytesIO()
    Image.new("RGB", (64, 64), color="green").save(image, format="PNG")
    upload = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("paint_reference.png", image.getvalue(), "image/png")},
    )
    assert upload.status_code == 200, upload.text

    response = client.post(
        "/api/v1/texture",
        json={
            "mesh_file_id": mesh.json()["file_id"],
            "image_file_id": upload.json()["file_id"],
            "model_preference": "hunyuan3d_paint_v21_image_mesh_painting",
        },
    )
    assert response.status_code == 200, response.text
    job = scheduler.scheduled_jobs[response.json()["job_id"]]
    assert job.feature == "image_mesh_painting"


def test_b4_t1_legacy_workspace_routes_are_not_mounted(batch4_app_client):
    """No retired workspace API path remains registered as a redirect or alias."""
    paths = set(batch4_app_client["app"].openapi()["paths"])
    canonical = {
        "/api/v1/generate",
        "/api/v1/texture",
        "/api/v1/retopo",
        "/api/v1/unwrap",
        "/api/v1/rig",
        "/api/v1/motion",
        "/api/v1/segment",
    }
    retired = {
        "/api/v1/mesh-generation/text-mesh-painting",
        "/api/v1/mesh-generation/image-mesh-painting",
        "/api/v1/mesh-retopology/retopologize-mesh",
        "/api/v1/mesh-uv-unwrapping/unwrap-mesh",
        "/api/v1/auto-rigging/generate-rig",
        "/api/v1/motion-generation/generate-motion",
        "/api/v1/mesh-segmentation/segment-mesh",
        "/api/v1/mesh-editing/text-mesh-editing",
        "/api/v1/mesh-editing/image-mesh-editing",
    }
    assert canonical <= paths
    assert not (retired & paths)

def test_b4_t1_regeneration_creates_new_operation_with_parent_lineage(batch4_app_client):
    """Regeneration must reuse the image/settings/workspace and preserve the parent operation."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]

    image = io.BytesIO()
    Image.new("RGB", (64, 64), color="purple").save(image, format="PNG")
    upload = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("lineage_input.png", image.getvalue(), "image/png")},
    )
    assert upload.status_code == 200, upload.text
    asset_id = upload.json()["asset_id"]
    workspace_id = upload.json()["workspace_id"]

    original_request = {
        "image_file_id": asset_id,
        "workspace_id": workspace_id,
        "quality_mode": "high",
        "model_preference": "trellis2_image_to_3d",
    }
    first = client.post("/api/v1/generate", json=original_request)
    assert first.status_code == 200, first.text
    first_data = first.json()
    parent_id = first_data["operation_id"]
    parent = db.get_operation(parent_id)
    assert parent is not None

    # An active parent cannot be regenerated.
    rejected = client.post(
        "/api/v1/generate",
        json={**original_request, "parent_operation_id": parent_id},
    )
    assert rejected.status_code == 409

    db.update_operation_execution_status(parent_id, ExecutionStatus.PROCESSING)
    db.update_operation_execution_status(
        parent_id, ExecutionStatus.COMPLETED, result={"mesh": "parent-output"}
    )

    changed_settings = client.post(
        "/api/v1/generate",
        json={**original_request, "quality_mode": "low", "parent_operation_id": parent_id},
    )
    assert changed_settings.status_code == 409

    regenerated = client.post(
        "/api/v1/generate",
        json={**original_request, "parent_operation_id": parent_id},
    )
    assert regenerated.status_code == 200, regenerated.text
    child_data = regenerated.json()
    assert child_data["operation_id"] != parent_id
    assert child_data["workspace_id"] == workspace_id
    assert child_data["job_id"] == workspace_id
    assert child_data["route_path"] == f"/workspace/generate/{workspace_id}"

    child = db.get_operation(child_data["operation_id"])
    parent_after = db.get_operation(parent_id)
    assert child is not None
    assert child.parent_operation_id == parent_id
    assert child.input_asset_id == parent.input_asset_id == asset_id
    assert child.operation_type == parent.operation_type == "generate"
    assert parent_after is not None
    assert parent_after.execution_status == ExecutionStatus.COMPLETED
    assert json.loads(parent_after.result_json) == {"mesh": "parent-output"}
    assert json.loads(child.settings_snapshot) == json.loads(parent.settings_snapshot)


def test_b4_t1_image_to_3d_textured_model_registers_unified_operation(batch4_app_client):
    """A textured-only model uses texture_enabled while retaining operation_type=generate."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]

    img_bytes = io.BytesIO()
    Image.new("RGB", (64, 64), color="red").save(img_bytes, format="PNG")
    up_resp = client.post(
        "/api/v1/file-upload/image",
        files={"file": ("textured_input.png", img_bytes.getvalue(), "image/png")},
    )
    assert up_resp.status_code == 200
    asset_id = up_resp.json()["asset_id"]

    ws_id = up_resp.json()["workspace_id"]

    gen_resp = client.post(
        "/api/v1/generate",
        json={
            "image_file_id": asset_id,
            "workspace_id": ws_id,
            "quality_mode": "high",
            "model_preference": "stable_fast_3d_image_to_3d",
        },
    )
    assert gen_resp.status_code == 200, gen_resp.text
    gen_data = gen_resp.json()

    assert gen_data["status"] == "queued"
    assert gen_data["workspace_id"] is not None
    assert gen_data["operation_id"] is not None
    assert gen_data["route_path"] == f"/workspace/generate/{gen_data['workspace_id']}"

    op = db.get_operation(gen_data["operation_id"])
    assert op is not None
    assert op.operation_type == "generate"
    assert op.workspace_id == gen_data["workspace_id"]


# ==============================================================================
# B4-T2: Durable Route & Deep-Link Lookup
# ==============================================================================

def test_b4_t2_system_job_status_sqlite_fallback(batch4_app_client):
    """Verify /system/jobs/{job_id} resolves workspace and operation state from SQLite when scheduler cache is empty."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage_root = batch4_app_client["storage_root"]

    ws_id = "ws_persisted_test_001"
    db.create_workspace(workspace_id=ws_id, name="Test Persisted Workspace")

    # Add active mesh asset
    mesh_rel = "mesh/active_mesh.glb"
    mesh_abs = storage_root / ws_id / mesh_rel
    mesh_abs.parent.mkdir(parents=True, exist_ok=True)
    mesh_abs.write_bytes(b"dummy glb bytes")

    ast = db.add_asset(
        asset_id="ast_mesh_123456",
        workspace_id=ws_id,
        file_type="mesh",
        relative_path=mesh_rel,
        original_filename="model.glb",
        byte_size=len(b"dummy glb bytes"),
        sha256="dummy_sha",
    )
    db.update_workspace_active_mesh(ws_id, ast.asset_id)

    # Add completed operation
    db.enqueue_operation(
        operation_id="op_gen_123456",
        workspace_id=ws_id,
        operation_type="generate",
        input_asset_id=None,
        settings={},
    )
    db.update_operation_execution_status(
        operation_id="op_gen_123456",
        new_status=ExecutionStatus.PROCESSING,
    )
    db.update_operation_execution_status(
        operation_id="op_gen_123456",
        new_status=ExecutionStatus.COMPLETED,
        result={"mesh_path": str(mesh_abs)},
    )
    db.update_operation_persistence_status(
        operation_id="op_gen_123456",
        new_status=PersistenceStatus.SAVING,
    )
    db.update_operation_persistence_status(
        operation_id="op_gen_123456",
        new_status=PersistenceStatus.SAVED,
    )

    # Scheduler does not have this job in memory, should resolve from SQLite
    resp = client.get(f"/api/v1/system/jobs/{ws_id}")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["job_id"] == ws_id
    assert data["workspace_id"] == ws_id
    assert data["execution_status"] == ExecutionStatus.COMPLETED
    assert data["persistence_status"] == PersistenceStatus.SAVED
    assert data["active_mesh_asset_id"] == ast.asset_id
    assert data["route_path"] == f"/workspace/generate/{ws_id}"
    assert "result" in data
    assert f"/api/v1/system/jobs/{ws_id}/download" in data["result"]["mesh_url"]


def test_b4_t2_workspace_generate_deeplink_route_lookup(batch4_app_client):
    """Verify /workspace/generate/{workspace_id} loads authoritative state without re-running inference."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage_root = batch4_app_client["storage_root"]

    ws_id = "ws_deeplink_test_002"
    db.create_workspace(workspace_id=ws_id, name="Deep Link Test")

    # Add active mesh
    mesh_abs = storage_root / ws_id / "mesh" / "source_mesh.glb"
    mesh_abs.parent.mkdir(parents=True, exist_ok=True)
    mesh_abs.write_bytes(b"sample glb binary")

    ast = db.add_asset(
        asset_id="ast_dl_mesh_001",
        workspace_id=ws_id,
        file_type="mesh",
        relative_path="mesh/source_mesh.glb",
        original_filename="source_mesh.glb",
        byte_size=17,
        sha256="sample_hash",
    )
    db.update_workspace_active_mesh(ws_id, ast.asset_id)

    # Query deep-link endpoint
    resp = client.get(f"/api/v1/system/workspace/generate/{ws_id}")
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["workspace_id"] == ws_id
    assert data["name"] == "Deep Link Test"
    assert data["route_path"] == f"/workspace/generate/{ws_id}"
    assert data["active_mesh_asset_id"] == ast.asset_id
    assert data["active_mesh"]["asset_id"] == ast.asset_id
    assert data["mesh_url"] is not None
    assert f"/api/v1/system/jobs/{ws_id}/download" in data["mesh_url"]

    # Verify download resolves active mesh
    dl_resp = client.get(f"/api/v1/system/jobs/{ws_id}/download")
    assert dl_resp.status_code == 200
    assert dl_resp.content == b"sample glb binary"


# ==============================================================================
# B4-T3: Specialist Tool Endpoints Operation Integration
# ==============================================================================

def test_b4_t3_auto_rigging_operation_and_prerequisites(batch4_app_client):
    """Verify auto-rigging checks mesh prerequisite and enqueues operation record."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage_root = batch4_app_client["storage_root"]

    ws_id = "ws_rig_test"
    db.create_workspace(workspace_id=ws_id, name="Rig Test")

    # 1. Prerequisite failure: Pass an image asset instead of a mesh asset
    img_ast = db.add_asset(
        asset_id="ast_img_prereq_fail",
        workspace_id=ws_id,
        file_type="image",
        relative_path="input/source.png",
        original_filename="source.png",
        byte_size=100,
        sha256="img_hash",
    )

    bad_resp = client.post(
        "/api/v1/rig",
        json={"mesh_file_id": img_ast.asset_id},
    )
    assert bad_resp.status_code == 400
    assert "Prerequisite failed" in bad_resp.text

    # 2. Prerequisite success: Pass a valid mesh asset
    mesh_path = storage_root / ws_id / "mesh" / "valid_model.glb"
    mesh_path.parent.mkdir(parents=True, exist_ok=True)
    mesh_path.write_bytes(b"valid glb content")

    mesh_ast = db.add_asset(
        asset_id="ast_mesh_prereq_ok",
        workspace_id=ws_id,
        file_type="mesh",
        relative_path="mesh/valid_model.glb",
        original_filename="valid_model.glb",
        byte_size=len(b"valid glb content"),
        sha256="mesh_hash",
    )

    good_resp = client.post(
        "/api/v1/rig",
        json={"mesh_file_id": mesh_ast.asset_id},
    )
    assert good_resp.status_code == 200, good_resp.text
    data = good_resp.json()
    assert data["status"] == "queued"
    assert data["workspace_id"] == ws_id
    assert data["operation_id"] is not None

    # Check operation created in DB
    op = db.get_operation(data["operation_id"])
    assert op is not None
    assert op.operation_type == "rigging"
    assert op.workspace_id == ws_id


def test_b4_t3b_segmentation_parts_archive_downloads_by_asset_id(batch4_app_client):
    """The asset-ID download route must serve the saved multipart archive, not the combined GLB."""
    db = batch4_app_client["db"]
    ws_manager = batch4_app_client["ws_manager"]
    client = batch4_app_client["client"]

    workspace_id = "ws_parts_archive_005"
    ws_manager.create_workspace_tree(workspace_id)
    db.create_workspace(workspace_id=workspace_id, name="Parts Archive Test")

    operation_id = "op_123456789abc"
    db.enqueue_operation(
        operation_id=operation_id,
        workspace_id=workspace_id,
        operation_type="segmentation",
        settings={"save_individual_parts": True},
    )
    db.update_operation_execution_status(operation_id, ExecutionStatus.PROCESSING)
    db.update_operation_execution_status(operation_id, ExecutionStatus.COMPLETED)

    workspace_dir = ws_manager.get_workspace_dir(workspace_id)
    segmentation_dir = workspace_dir / "segmentation"
    segmentation_dir.mkdir(parents=True, exist_ok=True)
    combined_path = segmentation_dir / "combined.glb"
    combined_path.write_bytes(b"combined-colored-mesh")
    archive_path = segmentation_dir / "combined_parts.zip"
    import zipfile
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("combined_parts/part_01.glb", b"part-one")
        archive.writestr("combined_parts/part_02.glb", b"part-two")

    asset = db.add_asset(
        asset_id="ast_0123456789ab",
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path="segmentation/combined.glb",
        original_filename="combined.glb",
        byte_size=combined_path.stat().st_size,
        sha256="0" * 64,
        operation_id=operation_id,
        operation_type="segmentation",
        is_retained=True,
    )
    db.update_workspace_active_mesh(workspace_id, asset.asset_id)

    with db.get_session() as session:
        operation = session.query(OperationModel).filter_by(operation_id=operation_id).one()
        operation.result_json = json.dumps({
            "asset_id": asset.asset_id,
            "parts_archive_relative_path": "segmentation/combined_parts.zip",
            "individual_part_count": 2,
        })
        session.commit()

    response = client.get(
        f"/api/v1/system/jobs/{asset.asset_id}/download?artifact_format=zip"
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = archive.namelist()
    assert names == ["combined_parts/part_01.glb", "combined_parts/part_02.glb"]


# ==============================================================================
# B4-T4: API Deprecation Guard & Error Hardening
# ==============================================================================

def test_b4_t4_sanitize_error_message():
    """Verify internal VPS paths are sanitized from error messages."""
    raw_error = "FileNotFoundError: [Errno 2] No such file or directory: '/workspaces/ForMash3D/backend/temp/secret.glb'"
    sanitized = sanitize_error_message(raw_error)
    assert "/workspaces/ForMash3D/backend/temp/" not in sanitized
    assert "secret.glb" in sanitized

    home_error = "Error loading weights from /home/codespace/models/weights.bin"
    sanitized_home = sanitize_error_message(home_error)
    assert "/home/codespace/models/" not in sanitized_home
    assert "weights.bin" in sanitized_home


def test_b4_t4_cancel_delegation_to_system_endpoint(batch4_app_client):
    """Verify /mesh-generation/cancel/{job_id} delegates directly to /system/jobs/{job_id}/cancel."""
    client = batch4_app_client["client"]
    scheduler = batch4_app_client["scheduler"]

    job_id = "test_cancel_job_99"
    scheduler.scheduled_jobs[job_id] = JobRequest(
        feature="image_to_3d",
        model_preference="triposr",
        inputs={},
    )

    resp = client.post(f"/api/v1/generate/cancel/{job_id}")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["success"] is True
    assert data["job_id"] == job_id
    assert job_id in scheduler.cancelled_jobs



def test_texture_painting_registers_workspace_operation(batch4_app_client):
    env = batch4_app_client
    db = env["db"]
    ws_manager = env["ws_manager"]
    workspace_id = generate_workspace_id("texture")
    workspace_dir = ws_manager.create_workspace_tree(workspace_id)
    db.create_workspace(workspace_id=workspace_id, name="Texture Workspace", settings_json="{}")

    mesh_bytes = b"glTF\\x02\\x00\\x00\\x00workspace-texture-input"
    mesh_path = workspace_dir / "mesh" / f"{workspace_id}.glb"
    mesh_path.write_bytes(mesh_bytes)
    asset_id = generate_asset_id()
    db.add_asset(
        asset_id=asset_id,
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path=f"mesh/{mesh_path.name}",
        original_filename=mesh_path.name,
        byte_size=len(mesh_bytes),
        sha256=hashlib.sha256(mesh_bytes).hexdigest(),
    )

    response = env["client"].post(
        "/api/v1/texture",
        json={
            "text_prompt": "weathered bronze",
            "mesh_file_id": asset_id,
            "workspace_id": workspace_id,
            "model_preference": "trellis_text_mesh_painting",
            "texture_resolution": 1024,
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["workspace_id"] == workspace_id
    assert payload["operation_id"]
    assert payload["route_path"] == f"/workspace/texture/{workspace_id}"

    job = env["scheduler"].scheduled_jobs[payload["job_id"]]
    assert job.inputs["workspace_id"] == workspace_id
    assert job.inputs["operation_id"] == payload["operation_id"]
    operation = db.get_operation(payload["operation_id"])
    assert operation is not None
    assert operation.workspace_id == workspace_id
    assert operation.operation_type == "texture"


def test_b4_t2_job_history_uses_scheduler_job_ids_not_operation_ids(batch4_app_client):
    """Job history must show real scheduler job IDs, never operation IDs as fake jobs."""
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    scheduler = batch4_app_client["scheduler"]
    scheduler.job_queue = SimpleNamespace(db_manager=db)

    workspace_id = "ws_history_contract"
    operation_id = "op_internal_history_contract"
    job_id = "retopology_job_history_contract"

    db.enqueue_operation(
        operation_id=operation_id,
        workspace_id=workspace_id,
        operation_type="retopology",
        settings={"model_preference": "test_model"},
    )
    job = JobRequest(
        feature="mesh_retopology",
        inputs={"workspace_id": workspace_id, "operation_id": operation_id},
        metadata={"workspace_id": workspace_id, "operation_id": operation_id},
    )
    job.job_id = job_id
    assert db.save_job(job) is True

    response = client.get("/api/v1/system/jobs/history", params={"feature": "retopology"})
    assert response.status_code == 200, response.text
    jobs = response.json()["jobs"]

    assert len(jobs) == 1
    assert jobs[0]["job_id"] == job_id
    assert jobs[0].get("operation_id") is None


def test_source_scoped_workspace_outputs_are_lineage_and_persistence_aware(batch4_app_client):
    env = batch4_app_client
    client, db, ws_manager = env["client"], env["db"], env["ws_manager"]
    workspace_id = generate_workspace_id("outputs-source")
    workspace_dir = ws_manager.create_workspace_tree(workspace_id)
    db.create_workspace(workspace_id, "Outputs Source", settings_json="{}")

    def add_mesh_asset(filename: str, folder: str = "mesh", operation_id: Optional[str] = None,
                       operation_type: Optional[str] = None, source_asset_id: Optional[str] = None,
                       create_file: bool = True, file_type: str = "mesh"):
        relative_path = f"{folder}/{filename}"
        path = workspace_dir / relative_path
        if create_file:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"workspace mesh fixture")
        asset_id = generate_asset_id()
        db.add_asset(
            asset_id=asset_id,
            workspace_id=workspace_id,
            file_type=file_type,
            relative_path=relative_path,
            original_filename=filename,
            byte_size=path.stat().st_size if create_file else 0,
            sha256=hashlib.sha256(b"workspace mesh fixture").hexdigest(),
            operation_id=operation_id,
            operation_type=operation_type,
            source_asset_id=source_asset_id,
            is_retained=True,
        )
        return asset_id

    source_id = add_mesh_asset("source.glb")
    other_source_id = add_mesh_asset("other-source.glb")
    db.create_workspace(
        workspace_id, "Outputs Source", active_mesh_asset_id=source_id,
        source_asset_id=source_id, settings_json="{}",
    )
    source_echo_id = generate_operation_id()
    db.enqueue_operation(
        operation_id=source_echo_id,
        workspace_id=workspace_id,
        operation_type="retopology",
        input_asset_id=source_id,
    )
    with db.get_session() as session:
        source_record = session.query(AssetModel).filter_by(asset_id=source_id).one()
        source_record.operation_id = source_echo_id
        source_record.operation_type = "retopology"
        session.commit()
    db.update_operation_execution_status(
        source_echo_id, ExecutionStatus.COMPLETED, progress=1.0, result={"asset_id": source_id}
    )
    db.update_operation_persistence_status(source_echo_id, PersistenceStatus.SAVING)
    db.update_operation_persistence_status(source_echo_id, PersistenceStatus.SAVED)
    source_thumbnail = workspace_dir / "mesh" / "mesh_thumb.png"
    source_thumbnail.write_bytes(b"primary-source-thumbnail")

    def add_operation(operation_type: str, input_asset_id: str, filename: str,
                      parent_operation_id: Optional[str] = None, create_file: bool = True,
                      complete: bool = True, save: bool = True, fail: bool = False,
                      file_type: str = "mesh"):
        operation_id = generate_operation_id()
        db.enqueue_operation(
            operation_id=operation_id,
            workspace_id=workspace_id,
            operation_type=operation_type,
            input_asset_id=input_asset_id,
            parent_operation_id=parent_operation_id,
        )
        asset_id = add_mesh_asset(
            filename,
            folder={"retopology": "retopology", "rigging": "rigging",
                    "segmentation": "segmentation", "texture": "texture/pbr"}.get(operation_type, "mesh"),
            operation_id=operation_id,
            operation_type=operation_type,
            source_asset_id=input_asset_id,
            create_file=create_file,
            file_type=file_type,
        )
        db.update_operation_execution_status(operation_id, ExecutionStatus.PROCESSING)
        if fail:
            db.update_operation_execution_status(
                operation_id, ExecutionStatus.FAILED, error="fixture failure"
            )
        elif complete:
            db.update_operation_execution_status(
                operation_id, ExecutionStatus.COMPLETED, progress=1.0, result={"asset_id": asset_id}
            )
            if save:
                db.update_operation_persistence_status(operation_id, PersistenceStatus.SAVING)
                db.update_operation_persistence_status(operation_id, PersistenceStatus.SAVED)
        return operation_id, asset_id

    retopo_id, retopo_asset_id = add_operation("retopology", source_id, "retopo.glb")
    gltf_id, _ = add_operation("retopology", source_id, "retopo.gltf")
    db.create_workspace(
        workspace_id, "Outputs Source", active_mesh_asset_id=retopo_asset_id,
        source_asset_id=source_id, settings_json="{}",
    )
    rigging_id, _ = add_operation("rigging", retopo_asset_id, "rigged.glb", retopo_id)
    add_operation("segmentation", other_source_id, "other-segment.glb")
    add_operation("retopology", source_id, "missing.glb", create_file=False)
    add_operation("retopology", source_id, "failed.glb", fail=True)
    add_operation("texture", source_id, "painted.png", file_type="image")
    add_operation("texture", source_id, "processing.glb", complete=False)

    unregistered_id = generate_operation_id()
    db.enqueue_operation(
        operation_id=unregistered_id,
        workspace_id=workspace_id,
        operation_type="retopology",
        input_asset_id=source_id,
    )
    db.update_operation_execution_status(unregistered_id, ExecutionStatus.PROCESSING)
    db.update_operation_execution_status(
        unregistered_id, ExecutionStatus.COMPLETED, progress=1.0,
        result={"asset_id": "ast_unregistered_fixture"},
    )
    db.update_operation_persistence_status(unregistered_id, PersistenceStatus.SAVING)
    db.update_operation_persistence_status(unregistered_id, PersistenceStatus.SAVED)

    retopo = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "retopology"},
    )
    assert retopo.status_code == 200, retopo.text
    retopo_data = retopo.json()
    assert {item["operation_id"] for item in retopo_data["operations"]} == {gltf_id, retopo_id}
    outputs_by_operation = {item["operation_id"]: item["outputs"][0] for item in retopo_data["operations"]}
    output = outputs_by_operation[retopo_id]
    assert output["asset_id"] == retopo_asset_id
    assert output["can_load_in_viewer"] is True
    assert output["download_url"].endswith(f"/{retopo_asset_id}/download")
    gltf_output = outputs_by_operation[gltf_id]
    assert gltf_output["format"] == "GLTF"
    assert gltf_output["can_load_in_viewer"] is True
    assert gltf_output["download_url"].endswith("?artifact_format=glb")
    assert output["thumbnail_url"].endswith(f"/{retopo_asset_id}/thumbnail")
    source_thumb_response = client.get(f"/api/v1/system/jobs/{source_id}/thumbnail")
    assert source_thumb_response.content == b"primary-source-thumbnail"
    derived_thumb_response = client.get(f"/api/v1/system/jobs/{retopo_asset_id}/thumbnail")
    assert derived_thumb_response.headers.get("X-Thumbnail-Generated") == "placeholder"

    rigging = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "rigging"},
    )
    assert [item["operation_id"] for item in rigging.json()["operations"]] == [rigging_id]

    texture = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "texture"},
    )
    assert texture.status_code == 200, texture.text
    texture_output = texture.json()["operations"][0]["outputs"][0]
    assert texture_output["file_type"] == "image"
    assert texture_output["can_load_in_viewer"] is False
    assert texture_output["thumbnail_url"] == texture_output["download_url"]

    unrelated = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "segment"},
    )
    assert unrelated.status_code == 200
    assert unrelated.json()["operations"] == []

    other_source = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{other_source_id}/outputs",
        params={"category": "segment"},
    )
    assert len(other_source.json()["operations"]) == 1

    assert client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "unknown"},
    ).status_code == 422
    assert client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{generate_asset_id()}/outputs",
        params={"category": "retopology"},
    ).status_code == 404


def test_texture_operation_resolves_workspace_input_and_surfaces_in_outputs(batch4_app_client):
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage = batch4_app_client["storage_root"]
    from api.routers.mesh_generation import _create_workspace_texture_operation

    workspace_id = generate_workspace_id("tex-lineage")
    ws_dir = storage / workspace_id
    (ws_dir / "mesh").mkdir(parents=True, exist_ok=True)
    (ws_dir / "texture" / "pbr").mkdir(parents=True, exist_ok=True)

    base_path = ws_dir / "mesh" / f"{workspace_id}.glb"
    base_path.write_bytes(b"glTF-base")
    tex_path = ws_dir / "texture" / "pbr" / f"{workspace_id}_texture.glb"
    tex_path.write_bytes(b"glTF-textured")

    source_id = generate_asset_id()
    db.create_workspace(workspace_id, name="tex-lineage")
    db.add_asset(
        asset_id=source_id,
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path=f"mesh/{workspace_id}.glb",
        original_filename=f"{workspace_id}.glb",
        byte_size=base_path.stat().st_size,
        sha256="1" * 64,
        operation_type="upload",
        is_retained=1,
    )
    db.update_workspace_active_mesh(workspace_id, source_id)

    # Passing an upload UUID (not ast_*) must fall back to the workspace active mesh asset.
    target_ws, tex_op_id = _create_workspace_texture_operation(
        workspace_id,
        "upload-uuid-not-asset-id",
        {"model_preference": "hunyuan3d_paint_v21_image_mesh_painting"},
    )
    assert target_ws == workspace_id
    assert tex_op_id is not None

    tex_op = db.get_operation(tex_op_id)
    assert tex_op is not None
    assert tex_op.input_asset_id == source_id

    tex_asset_id = generate_asset_id()
    db.add_asset(
        asset_id=tex_asset_id,
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path=f"texture/pbr/{workspace_id}_texture.glb",
        original_filename=f"{workspace_id}_texture.glb",
        byte_size=tex_path.stat().st_size,
        sha256="2" * 64,
        operation_id=tex_op_id,
        operation_type="texture",
        is_retained=1,
    )
    db.update_operation_execution_status(tex_op_id, ExecutionStatus.PROCESSING)
    db.update_operation_execution_status(tex_op_id, ExecutionStatus.COMPLETED, progress=1.0)
    db.update_operation_persistence_status(tex_op_id, PersistenceStatus.SAVING)
    db.update_operation_persistence_status(tex_op_id, PersistenceStatus.SAVED)

    res = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{source_id}/outputs",
        params={"category": "texture"},
    )
    assert res.status_code == 200, res.text
    ops = res.json()["operations"]
    assert len(ops) == 1
    assert ops[0]["operation_id"] == tex_op_id
    out = ops[0]["outputs"][0]
    assert out["asset_id"] == tex_asset_id
    assert out["can_load_in_viewer"] is True
    assert out["format"] == "GLB"


def test_single_root_orphan_operation_surfaces_and_multi_root_stays_isolated(batch4_app_client):
    client = batch4_app_client["client"]
    db = batch4_app_client["db"]
    storage = batch4_app_client["storage_root"]

    workspace_id = generate_workspace_id("orphan-lineage")
    ws_dir = storage / workspace_id
    (ws_dir / "mesh").mkdir(parents=True, exist_ok=True)
    (ws_dir / "texture" / "pbr").mkdir(parents=True, exist_ok=True)

    root_a_path = ws_dir / "mesh" / "root_a.glb"
    root_a_path.write_bytes(b"glTF-a")
    tex_path = ws_dir / "texture" / "pbr" / "orphan_texture.glb"
    tex_path.write_bytes(b"glTF-orphan-tex")

    root_a_id = generate_asset_id()
    db.create_workspace(workspace_id, name="orphan-lineage")
    db.add_asset(
        asset_id=root_a_id,
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path="mesh/root_a.glb",
        original_filename="root_a.glb",
        byte_size=root_a_path.stat().st_size,
        sha256="3" * 64,
        operation_type="generate",
        is_retained=1,
    )

    orphan_op_id = generate_operation_id()
    db.enqueue_operation(
        operation_id=orphan_op_id,
        workspace_id=workspace_id,
        operation_type="texture",
        input_asset_id=None,
        parent_operation_id=None,
    )
    orphan_asset_id = generate_asset_id()
    db.add_asset(
        asset_id=orphan_asset_id,
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path="texture/pbr/orphan_texture.glb",
        original_filename="orphan_texture.glb",
        byte_size=tex_path.stat().st_size,
        sha256="4" * 64,
        operation_id=orphan_op_id,
        operation_type="texture",
        is_retained=1,
    )
    db.update_operation_execution_status(orphan_op_id, ExecutionStatus.PROCESSING)
    db.update_operation_execution_status(orphan_op_id, ExecutionStatus.COMPLETED, progress=1.0)
    db.update_operation_persistence_status(orphan_op_id, PersistenceStatus.SAVING)
    db.update_operation_persistence_status(orphan_op_id, PersistenceStatus.SAVED)

    # Single-root workspace rescues legacy orphan texture operation under root_a_id.
    res_single = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{root_a_id}/outputs",
        params={"category": "texture"},
    )
    assert res_single.status_code == 200, res_single.text
    assert [op["operation_id"] for op in res_single.json()["operations"]] == [orphan_op_id]

    # Once a second root mesh exists, orphan operations must stay hidden instead of leaking across roots.
    root_b_path = ws_dir / "mesh" / "root_b.glb"
    root_b_path.write_bytes(b"glTF-b")
    db.add_asset(
        asset_id=generate_asset_id(),
        workspace_id=workspace_id,
        file_type="mesh",
        relative_path="mesh/root_b.glb",
        original_filename="root_b.glb",
        byte_size=root_b_path.stat().st_size,
        sha256="5" * 64,
        operation_type="upload",
        is_retained=1,
    )
    res_multi = client.get(
        f"/api/v1/system/workspace/{workspace_id}/assets/{root_a_id}/outputs",
        params={"category": "texture"},
    )
    assert res_multi.status_code == 200, res_multi.text
    assert res_multi.json()["operations"] == []



"""Input-image downloads must stay within the job workspace or its identified upload."""

import asyncio
from pathlib import Path

import pytest
from fastapi import HTTPException

from api.routers import system
from core.utils.file_utils import WorkspaceStorageManager


def _install_scheduler(monkeypatch, storage, manager, status):
    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

    async def fake_get_scheduler(_request):
        return Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)


def test_input_download_rejects_external_path(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_input")
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"private")
    status = {
        "workspace_id": "workspace_input",
        "inputs": {"workspace_id": "workspace_input", "image_path": str(outside)},
        "result": {"asset_root": str(workspace)},
    }
    _install_scheduler(monkeypatch, storage, manager, status)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(system.download_job_input("workspace_input", None, format=None, filename=None))

    assert exc_info.value.status_code == 404
    assert outside.read_bytes() == b"private"


def test_input_download_accepts_workspace_image_even_with_asset_id(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_input")
    input_path = workspace / "input" / "source.png"
    input_path.write_bytes(b"workspace-image")
    status = {
        "workspace_id": "workspace_input",
        "inputs": {
            "workspace_id": "workspace_input",
            "image_file_id": "ast_123456789abc",
            "image_path": str(input_path),
        },
        "result": {"asset_root": str(workspace)},
    }
    _install_scheduler(monkeypatch, storage, manager, status)

    response = asyncio.run(system.download_job_input("workspace_input", None, format=None, filename=None))

    assert Path(response.path) == input_path


def test_input_download_rejects_upload_path_without_asset_id(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_input")
    asset_id = "ast_123456789abc"
    upload_dir = storage / "uploads" / asset_id
    upload_dir.mkdir(parents=True)
    input_path = upload_dir / "source.png"
    input_path.write_bytes(b"uploaded-image")
    status = {
        "workspace_id": "workspace_input",
        "inputs": {"workspace_id": "workspace_input", "image_path": str(input_path)},
        "result": {"asset_root": str(workspace)},
    }
    _install_scheduler(monkeypatch, storage, manager, status)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(system.download_job_input("workspace_input", None, format=None, filename=None))

    assert exc_info.value.status_code == 404
    assert input_path.read_bytes() == b"uploaded-image"


def test_input_download_accepts_upload_path_with_matching_asset_id(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_input")
    asset_id = "ast_123456789abc"
    upload_dir = storage / "uploads" / asset_id
    upload_dir.mkdir(parents=True)
    input_path = upload_dir / "source.png"
    input_path.write_bytes(b"uploaded-image")
    status = {
        "workspace_id": "workspace_input",
        "inputs": {
            "workspace_id": "workspace_input",
            "image_file_id": asset_id,
            "image_path": str(input_path),
        },
        "result": {"asset_root": str(workspace)},
    }
    _install_scheduler(monkeypatch, storage, manager, status)

    response = asyncio.run(system.download_job_input("workspace_input", None, format=None, filename=None))

    assert Path(response.path) == input_path


def test_job_status_without_input_image_does_not_fail(monkeypatch, tmp_path):
    from starlette.requests import Request
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    status = {
        "job_id": "job_mesh_only",
        "status": "processing",
        "workspace_id": "workspace_input",
        "inputs": {"workspace_id": "workspace_input"},
        "result": {},
    }
    _install_scheduler(monkeypatch, storage, manager, status)

    class EmptyDatabase:
        def get_workspace(self, _workspace_id):
            return None

        def get_operation(self, _operation_id):
            return None

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", EmptyDatabase)
    request = Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/",
            "raw_path": b"/",
            "query_string": b"",
            "headers": [],
            "client": ("test", 1),
            "server": ("test", 80),
            "root_path": "",
        }
    )

    job_status = asyncio.run(system.get_job_status("job_mesh_only", request))

    assert job_status["job_id"] == "job_mesh_only"
    assert "input_image_file_info" not in job_status

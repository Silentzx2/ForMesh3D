"""Workspace archive API contracts."""

import shutil
import tarfile
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api.dependencies import get_current_settings
from api.routers import system
import core.scheduler.database_manager as database_manager


def test_archive_rejects_workspace_directory_without_sqlite_record(monkeypatch, tmp_path):
    workspace_id = "ws_orphaned"
    (tmp_path / workspace_id / "mesh").mkdir(parents=True)

    class MissingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            assert requested_id == workspace_id
            return None

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", MissingWorkspaceDatabase)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: tmp_path)

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 404


def test_archive_includes_only_selected_category_for_registered_workspace(monkeypatch, tmp_path):
    workspace_id = "ws_registered"
    mesh_dir = tmp_path / workspace_id / "mesh"
    mesh_dir.mkdir(parents=True)
    (mesh_dir / "model.glb").write_bytes(b"mesh-data")
    texture_dir = tmp_path / workspace_id / "texture" / "pbr"
    texture_dir.mkdir(parents=True)
    (texture_dir / "albedo.png").write_bytes(b"texture-data")

    class ExistingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            assert requested_id == workspace_id
            return object()

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", ExistingWorkspaceDatabase)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: tmp_path)

    response = system.download_workspace_archive(workspace_id, include="mesh")
    archive_path = Path(response.path)
    try:
        with tarfile.open(archive_path, "r:gz") as archive:
            assert archive.getnames() == ["mesh/model.glb"]
    finally:
        shutil.rmtree(archive_path.parent, ignore_errors=True)


def test_archive_requires_configured_bearer_key(monkeypatch):
    class SecuritySettings:
        api_key_required = True
        api_key = "test-secret"

    class Settings:
        security = SecuritySettings()

    class MissingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            return None

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", MissingWorkspaceDatabase)
    app = FastAPI()
    app.include_router(system.router, prefix="/api/v1/system")
    app.dependency_overrides[get_current_settings] = lambda: Settings()
    client = TestClient(app)

    unauthorized = client.get("/api/v1/system/workspaces/ws_auth/archive?include=mesh")
    assert unauthorized.status_code == 401

    authenticated = client.get(
        "/api/v1/system/workspaces/ws_auth/archive?include=mesh",
        headers={"Authorization": "Bearer test-secret"},
    )
    assert authenticated.status_code == 404

"""Workspace archive API contracts."""

import shutil
import tarfile
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api.dependencies import get_current_settings
from api.routers import system
from core.utils.file_utils import WorkspaceStorageManager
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
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: WorkspaceStorageManager(tmp_path))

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


def test_archive_rejects_workspace_root_symlink(monkeypatch, tmp_path):
    workspace_id = "ws_symlink"
    storage_root = tmp_path / "storage"
    storage_root.mkdir()
    outside = tmp_path / "outside"
    (outside / "mesh").mkdir(parents=True)
    (outside / "mesh" / "secret.glb").write_bytes(b"private")
    (storage_root / workspace_id).symlink_to(outside, target_is_directory=True)

    class ExistingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            assert requested_id == workspace_id
            return object()

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", ExistingWorkspaceDatabase)
    monkeypatch.setattr(
        system, "get_workspace_storage_manager",
        lambda: WorkspaceStorageManager(storage_root),
    )

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 404
    assert (outside / "mesh" / "secret.glb").read_bytes() == b"private"


def test_archive_does_not_follow_category_symlink_to_sibling_workspace(monkeypatch, tmp_path):
    storage_root = tmp_path / "storage"
    workspace_id = "ws_archive"
    other_id = "ws_other"
    workspace_dir = storage_root / workspace_id
    other_mesh = storage_root / other_id / "mesh"
    workspace_dir.mkdir(parents=True)
    other_mesh.mkdir(parents=True)
    (other_mesh / "private.glb").write_bytes(b"private")
    (workspace_dir / "mesh").symlink_to(other_mesh, target_is_directory=True)

    class ExistingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            assert requested_id == workspace_id
            return object()

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", ExistingWorkspaceDatabase)
    monkeypatch.setattr(
        system, "get_workspace_storage_manager",
        lambda: WorkspaceStorageManager(storage_root),
    )

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 404
    assert (other_mesh / "private.glb").read_bytes() == b"private"


def _register_archive_workspace(monkeypatch, tmp_path, workspace_id):
    class ExistingWorkspaceDatabase:
        def get_workspace(self, requested_id):
            assert requested_id == workspace_id
            return object()

        def close(self):
            pass

    monkeypatch.setattr(database_manager, "DatabaseManager", ExistingWorkspaceDatabase)
    monkeypatch.setattr(
        system, "get_workspace_storage_manager", lambda: WorkspaceStorageManager(tmp_path)
    )


def test_archive_skips_symlinked_files(monkeypatch, tmp_path):
    workspace_id = "ws_symlink"
    mesh_dir = tmp_path / workspace_id / "mesh"
    mesh_dir.mkdir(parents=True)
    (mesh_dir / "safe.glb").write_bytes(b"safe")
    outside = tmp_path / "outside.glb"
    outside.write_bytes(b"private")
    (mesh_dir / "linked.glb").symlink_to(outside)
    _register_archive_workspace(monkeypatch, tmp_path, workspace_id)

    response = system.download_workspace_archive(workspace_id, include="mesh")
    archive_path = Path(response.path)
    try:
        with tarfile.open(archive_path, "r:gz") as archive:
            assert archive.getnames() == ["mesh/safe.glb"]
    finally:
        shutil.rmtree(archive_path.parent, ignore_errors=True)


def test_archive_rejects_hardlinked_files(monkeypatch, tmp_path):
    import os

    workspace_id = "ws_hardlink"
    mesh_dir = tmp_path / workspace_id / "mesh"
    mesh_dir.mkdir(parents=True)
    outside = tmp_path / "outside.glb"
    outside.write_bytes(b"private")
    os.link(outside, mesh_dir / "hardlink.glb")
    _register_archive_workspace(monkeypatch, tmp_path, workspace_id)

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 400
    assert outside.read_bytes() == b"private"


def test_archive_enforces_uncompressed_size_limit(monkeypatch, tmp_path):
    workspace_id = "ws_size_limit"
    mesh_dir = tmp_path / workspace_id / "mesh"
    mesh_dir.mkdir(parents=True)
    (mesh_dir / "large.glb").write_bytes(b"1234")
    _register_archive_workspace(monkeypatch, tmp_path, workspace_id)
    monkeypatch.setattr(system, "MAX_WORKSPACE_ARCHIVE_BYTES", 3)

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 413


def test_archive_enforces_file_count_limit(monkeypatch, tmp_path):
    workspace_id = "ws_file_limit"
    mesh_dir = tmp_path / workspace_id / "mesh"
    mesh_dir.mkdir(parents=True)
    (mesh_dir / "one.glb").write_bytes(b"1")
    (mesh_dir / "two.glb").write_bytes(b"2")
    _register_archive_workspace(monkeypatch, tmp_path, workspace_id)
    monkeypatch.setattr(system, "MAX_WORKSPACE_ARCHIVE_FILES", 1)

    with pytest.raises(HTTPException) as exc_info:
        system.download_workspace_archive(workspace_id, include="mesh")

    assert exc_info.value.status_code == 413

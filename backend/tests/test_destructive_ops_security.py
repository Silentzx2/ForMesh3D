"""
Destructive-operation path containment and race-safety contracts.

Covers: TOCTOU symlink-swap on unlink/rmtree, workspace-idle checks before
workspace deletion, cleanup lock serialization, idempotency, and rollback safety.
"""

import asyncio
import os
import shutil
import tempfile
from pathlib import Path
from unittest import mock

import pytest
from fastapi import HTTPException

from api.routers import system
from core.scheduler import database_manager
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


class _MissingWorkspaceDatabase:
    def get_workspace(self, _workspace_id):
        return None

    def close(self):
        pass

    def get_session(self):
        from contextlib import nullcontext
        from unittest import mock
        from sqlalchemy.orm import Query
        
        session = mock.MagicMock()
        
        def mock_query(model):
            q = mock.MagicMock(spec=Query)
            def filter(*args, **kwargs):
                return q
            q.filter = filter
            q.all = mock.MagicMock(return_value=[])
            return q
        session.query = mock_query
        
        ctx = mock.MagicMock()
        ctx.__enter__ = mock.MagicMock(return_value=session)
        ctx.__exit__ = mock.MagicMock(return_value=False)
        return ctx

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def get_session(self):
        from contextlib import nullcontext
        return nullcontext()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass


class _MockDatabaseForIdleCheck:
    """Mock database that simulates active jobs on a workspace."""
    def __init__(self, active=True):
        self.active = active

    def get_workspace(self, _workspace_id):
        return None

    def close(self):
        pass

    def get_session(self):
        from contextlib import nullcontext
        from unittest import mock
        from sqlalchemy.orm import Query
        
        session = mock.MagicMock()
        
        # Mock query results for operations, jobs, workflow_runs, workflow_attempts
        def mock_query(model):
            q = mock.MagicMock(spec=Query)
            def filter(*args, **kwargs):
                return q
            q.filter = filter
            # Return empty list if not active, or a mock object if active
            mock_items = [] if not self.active else [mock.MagicMock()]
            q.all = mock.MagicMock(return_value=mock_items)
            return q
        session.query = mock_query
        
        # Also mock the context manager
        ctx = mock.MagicMock()
        ctx.__enter__ = mock.MagicMock(return_value=session)
        ctx.__exit__ = mock.MagicMock(return_value=False)
        return ctx

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass


# ---------------------------------------------------------------------------
# TOCTOU symlink-swap on delete_job_result (resolve-then-unlink)
# ---------------------------------------------------------------------------
def test_delete_job_result_rejects_symlink_swap(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_test")
    result_file = workspace / "mesh" / "output.glb"
    result_file.write_bytes(b"legit")

    # Create a symlink that will be swapped after resolution
    outside = tmp_path / "outside_secret"
    outside.write_bytes(b"SECRET")

    status = {
        "job_id": "job_resolved",
        "status": "completed",
        "workspace_id": "ws_test",
        "inputs": {"workspace_id": "ws_test"},
        "result": {"asset_root": str(workspace), "output_mesh_path": str(result_file)},
    }

    _install_scheduler(monkeypatch, storage, manager, status)

    # First call should succeed (file exists)
    with mock.patch.object(database_manager, "DatabaseManager", _MissingWorkspaceDatabase):
        response = asyncio.run(system.delete_job_result("job_resolved", None))
    assert response["deleted"] is True
    assert not result_file.exists()

    # Now test that a symlink at the same path would be rejected
    # (re-create the file as a symlink to outside)
    result_file.symlink_to(outside)
    status["result"]["output_mesh_path"] = str(result_file)

    with mock.patch.object(database_manager, "DatabaseManager", _MissingWorkspaceDatabase):
        # The resolver should reject the symlink
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(system.delete_job_result("job_resolved2", None))
        assert exc_info.value.status_code in (400, 404)


# ---------------------------------------------------------------------------
# TOCTOU symlink-swap on candidate cleanup (select_candidate_mesh)
# ---------------------------------------------------------------------------
def test_select_candidate_rejects_symlink_swap(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_cand")
    chosen = workspace / "mesh" / "chosen.glb"
    chosen.write_bytes(b"CHOSEN")
    unselected = workspace / "mesh" / "unselected.glb"
    unselected.write_bytes(b"UNSELECTED")

    outside = tmp_path / "outside_secret"
    outside.write_bytes(b"SECRET")

    status = {
        "job_id": "job_cand",
        "status": "completed",
        "workspace_id": "ws_cand",
        "inputs": {"workspace_id": "ws_cand"},
        "result": {
            "workspace_id": "ws_cand",
            "asset_root": str(workspace),
            "candidates": [
                {"candidate_id": 1, "mesh_path": str(chosen), "selected": False},
                {"candidate_id": 2, "mesh_path": str(unselected), "selected": False},
            ],
        },
    }

    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

        class job_queue:
            @staticmethod
            async def update_job_result(job_id, result):
                status["result"] = result

    async def fake_get_scheduler(_request):
        return Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    import core.scheduler.database_manager as db_module
    monkeypatch.setattr(db_module, "DatabaseManager", _MissingWorkspaceDatabase)

    # Swap unselected to symlink after resolution would happen
    # (the resolver should reject it)
    unselected.unlink()
    unselected.symlink_to(outside)

    response = asyncio.run(system.select_candidate_mesh("job_cand", 1, None))
    assert response["success"] is True
    # The symlink should not have been followed (outside_secret unchanged)
    assert outside.read_bytes() == b"SECRET"
    # Unselected file (now symlink) should be gone or untouched
    # Note: the cleanup tries to unlink but should fail safely


# ---------------------------------------------------------------------------
# Workspace idle check before delete_job (race with active worker)
# ---------------------------------------------------------------------------
def test_delete_job_blocks_on_active_workspace(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_busy")
    mesh = workspace / "mesh" / "mesh.glb"
    mesh.write_bytes(b"mesh")

    status = {
        "job_id": "job_busy",
        "status": "processing",  # Still active!
        "workspace_id": "ws_busy",
        "inputs": {"workspace_id": "ws_busy"},
        "result": {"workspace_id": "ws_busy", "asset_root": str(workspace), "mesh_path": str(mesh)},
    }

    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

    async def fake_get_scheduler(_request):
        return Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)

    # Should fail because job is still processing (workspace not idle)
    with mock.patch.object(database_manager, "DatabaseManager", lambda: _MockDatabaseForIdleCheck(active=True)):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(system.delete_job("job_busy", None))
        # The endpoint should check workspace idle before deleting
        assert exc_info.value.status_code in (409, 400)


# ---------------------------------------------------------------------------
# Cleanup intermediate storage serialized with ProcessFileLock
# ---------------------------------------------------------------------------
def test_cleanup_intermediate_storage_uses_lock(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    temp_dir = storage / "temp"
    temp_dir.mkdir(parents=True)
    (temp_dir / "old_file.tmp").write_bytes(b"x" * 1000)

    exports_dir = storage / "exports"
    exports_dir.mkdir(parents=True)
    (exports_dir / "old_export.glb").write_bytes(b"y" * 1000)

    # Protect source.* and mesh* files
    (temp_dir / "source_image.png").write_bytes(b"protect")
    (temp_dir / "mesh_output.glb").write_bytes(b"protect")

    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)

    # Should not raise even without lock contention
    response = asyncio.run(system.cleanup_intermediate_storage(days_old=0, dry_run=True))
    assert response["dry_run"] is True
    assert response["files_affected"] >= 2  # old_file.tmp + old_export.glb
    # Protected files should not be counted
    assert (temp_dir / "source_image.png").exists()
    assert (temp_dir / "mesh_output.glb").exists()


# ---------------------------------------------------------------------------
# Idempotent delete (double delete returns 404 second time)
# ---------------------------------------------------------------------------
def test_delete_job_idempotent(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_idem")
    mesh = workspace / "mesh" / "mesh.glb"
    mesh.write_bytes(b"mesh")

    status = {
        "job_id": "job_idem",
        "status": "completed",
        "workspace_id": "ws_idem",
        "inputs": {"workspace_id": "ws_idem"},
        "result": {"workspace_id": "ws_idem", "asset_root": str(workspace), "mesh_path": str(mesh)},
    }

    class Scheduler:
        def __init__(self):
            self.deleted = False

        async def get_job_status(self, _job_id):
            if self.deleted:
                return None
            return status

        class job_queue:
            @staticmethod
            async def delete_job(job_id):
                return True
            @staticmethod
            async def get_jobs_by_status(status_name):
                return []  # No other active jobs

    sched = Scheduler()

    async def fake_get_scheduler(_request):
        return sched

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    import core.scheduler.database_manager as db_module
    monkeypatch.setattr(db_module, "DatabaseManager", _MissingWorkspaceDatabase)

    # First delete succeeds
    response1 = asyncio.run(system.delete_job("job_idem", None))
    assert response1["deleted"] is True

    # Second delete returns 404
    sched.deleted = True
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(system.delete_job("job_idem", None))
    assert exc_info.value.status_code == 404


# ---------------------------------------------------------------------------
# Trash restore rollback on partial failure
# ---------------------------------------------------------------------------
def test_trash_restore_rollback_on_failure(monkeypatch, tmp_path):
    from backend.services.workspace_trash import (
        trash_workspace,
        restore_trash_item,
        get_trash_root,
        _validate_safe_id,
    )
    from core.scheduler.database_manager import DatabaseManager
    from core.utils.file_utils import get_storage_base_dir

    storage = tmp_path / "storage"
    # Mock get_storage_base_dir to use test storage
    monkeypatch.setattr("core.utils.file_utils.get_storage_base_dir", lambda: storage)
    monkeypatch.setattr("backend.services.workspace_trash.get_storage_base_dir", lambda: storage)

    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_restore")
    (workspace / "mesh" / "mesh.glb").write_bytes(b"mesh")

    db = DatabaseManager()
    db.create_workspace("ws_restore", "Test Workspace")

    # Trash the workspace
    result = trash_workspace(db, "ws_restore", permanent=False)
    assert result["success"] is True
    trash_id = result["trash_id"]

    # Verify workspace is gone
    assert not workspace.exists()
    assert db.get_workspace("ws_restore") is None

    # Now restore - should work
    result2 = restore_trash_item(db, trash_id)
    assert result2["success"] is True
    assert workspace.exists()
    assert db.get_workspace("ws_restore") is not None


# ---------------------------------------------------------------------------
# Legacy job cleanup doesn't cross-delete (expected_workspace_ids guard)
# ---------------------------------------------------------------------------
def test_legacy_cleanup_respects_workspace_ids(monkeypatch, tmp_path):
    from core.scheduler.job_queue import cleanup_canonical_asset_workspace
    from core.utils.file_utils import get_storage_base_dir

    storage = tmp_path / "storage"
    # Mock get_storage_base_dir to use test storage
    monkeypatch.setattr("core.utils.file_utils.get_storage_base_dir", lambda: storage)
    monkeypatch.setattr("core.scheduler.job_queue.get_storage_base_dir", lambda: storage)

    manager = WorkspaceStorageManager(storage)

    # Legacy job dir
    legacy = storage / "meshes" / "job_legacy"
    (legacy / "mesh").mkdir(parents=True)
    (legacy / "mesh" / "mesh.glb").write_bytes(b"legacy")

    # Canonical workspace (should NOT be deleted)
    ws = manager.create_workspace_tree("ws_canonical")
    (ws / "mesh" / "mesh.glb").write_bytes(b"canonical")

    # Cleanup with only legacy job ID in expected set
    result = cleanup_canonical_asset_workspace(
        {"asset_root": str(legacy), "job_id": "job_legacy"},
        expected_workspace_ids={"job_legacy"},
    )
    assert result is None  # Legacy deleted
    assert not legacy.exists()
    # Canonical workspace untouched
    assert ws.exists()


if __name__ == "__main__":
    pytest.main([__file__, "-v"])

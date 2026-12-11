"""Job artifact and destructive-operation path containment contracts."""

import asyncio
import os
from pathlib import Path

import pytest
from fastapi import HTTPException

from api.routers import system
from core.scheduler import job_queue
from core.utils.file_utils import SUPPORTED_MESH_FORMATS, WorkspaceStorageManager


def test_job_asset_root_rejects_workspace_symlink(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")
    (storage / "workspace_a").symlink_to(workspace_b, target_is_directory=True)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)

    with pytest.raises(HTTPException) as exc_info:
        system._resolve_job_asset_root(
            "workspace_a",
            {"inputs": {"workspace_id": "workspace_a"}},
            {"asset_root": str(storage / "workspace_a")},
        )

    assert exc_info.value.status_code == 400
    assert secret.read_bytes() == b"private"


def test_job_artifact_resolver_rejects_sibling_workspace_file(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace_a = manager.create_workspace_tree("workspace_a")
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)

    with pytest.raises(HTTPException) as exc_info:
        system._resolve_job_asset_file(
            "workspace_a",
            {"inputs": {"workspace_id": "workspace_a"}},
            {"asset_root": str(workspace_a)},
            secret,
        )

    assert exc_info.value.status_code == 404
    assert secret.read_bytes() == b"private"


def test_retention_cleanup_does_not_follow_workspace_symlink(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")
    (storage / "workspace_a").symlink_to(workspace_b, target_is_directory=True)
    monkeypatch.setattr(job_queue, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(job_queue, "get_workspace_storage_manager", lambda: manager)

    error = job_queue.cleanup_canonical_asset_workspace(
        {"asset_root": str(storage / "workspace_a")},
        {"workspace_a"},
    )

    assert error == "invalid_asset_workspace"
    assert secret.read_bytes() == b"private"


def test_storage_cleanup_refuses_symlinked_temp_root(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    storage.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    secret = outside / "keep.txt"
    secret.write_text("keep")
    (storage / "temp").symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(system.cleanup_intermediate_storage(days_old=0, dry_run=False, _=True))

    assert exc_info.value.status_code == 400
    assert secret.read_text() == "keep"


def test_delete_job_result_refuses_external_output_path(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_a")
    outside = tmp_path / "outside.glb"
    outside.write_bytes(b"must remain")
    status = {
        "result": {
            "asset_root": str(workspace),
            "output_mesh_path": str(outside),
        },
        "inputs": {"workspace_id": "workspace_a"},
    }

    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

    async def fake_get_scheduler(_request):
        return Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(system.delete_job_result("workspace_a", None, _=True))

    assert exc_info.value.status_code == 404
    assert outside.read_bytes() == b"must remain"


def test_candidate_promotion_keeps_master_and_out_of_workspace_candidate(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("job_candidate")
    mesh_dir = workspace / "mesh"
    master = mesh_dir / "master.glb"
    chosen = mesh_dir / "candidate_2.glb"
    removable = mesh_dir / "candidate_1.glb"
    outside = tmp_path / "outside_candidate.glb"
    master.write_bytes(b"master")
    chosen.write_bytes(b"chosen")
    removable.write_bytes(b"remove")
    outside.write_bytes(b"outside")

    status = {
        "workspace_id": "job_candidate",
        "inputs": {"workspace_id": "job_candidate"},
        "result": {
            "asset_root": str(workspace),
            "output_mesh_path": str(master),
            "candidates": [
                {"candidate_id": 1, "mesh_path": str(removable)},
                {"candidate_id": 2, "mesh_path": str(chosen)},
                {"candidate_id": 3, "mesh_path": str(outside)},
            ],
        },
    }

    class JobQueue:
        result = None

        async def update_job_result(self, _job_id, result):
            self.result = result

    class Scheduler:
        def __init__(self):
            self.job_queue = JobQueue()

        async def get_job_status(self, _job_id):
            return status

    scheduler = Scheduler()

    async def fake_get_scheduler(_request):
        return scheduler

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)

    response = asyncio.run(
        system.select_candidate_mesh("job_candidate", 2, None, _=True)
    )

    assert response["success"] is True
    assert master.read_bytes() == b"master"
    assert not removable.exists()
    assert chosen.exists()
    assert outside.read_bytes() == b"outside"
    assert Path(response["output_mesh_path"]).read_bytes() == b"chosen"
    assert scheduler.job_queue.result["selected_candidate_id"] == 2


def test_existing_storage_and_postprocess_routes_remain_registered():
    assert callable(system.get_storage_breakdown)
    assert callable(system.retry_job_postprocess)


def test_storage_breakdown_counts_lod_files(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    lod_dir = storage / "meshes" / "lods"
    lod_dir.mkdir(parents=True)
    (lod_dir / "lod0.glb").write_bytes(b"lod")
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)

    result = asyncio.run(system.get_storage_breakdown())

    assert result["data"]["categories"]["lod"]["count"] == 1



def test_canonical_asset_workspace_uses_workspace_id_not_job_id(monkeypatch, tmp_path):
    from core.utils import artifact_utils

    monkeypatch.setattr(artifact_utils, "get_storage_base_dir", lambda: tmp_path)
    root = artifact_utils.canonical_asset_workspace(
        "job_123",
        {},
        {"workspace_id": "workspace_123"},
    )

    assert root == tmp_path / "workspace_123"


def test_canonical_asset_workspace_rejects_unsafe_workspace_id(monkeypatch, tmp_path):
    from core.utils import artifact_utils

    monkeypatch.setattr(artifact_utils, "get_storage_base_dir", lambda: tmp_path)

    with pytest.raises(ValueError, match="Invalid workspace identifier"):
        artifact_utils.canonical_asset_workspace(
            "job_123",
            {},
            {"workspace_id": "../workspace_123"},
        )


def test_canonical_asset_workspace_uses_job_id_only_for_legacy_jobs(monkeypatch, tmp_path):
    from core.utils import artifact_utils

    monkeypatch.setattr(artifact_utils, "get_storage_base_dir", lambda: tmp_path)
    root = artifact_utils.canonical_asset_workspace("job_123", {}, {})

    assert root == tmp_path / "job_123"


def test_retention_cleanup_preserves_canonical_workspace_on_job_eviction(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_retained")
    mesh = workspace / "mesh" / "retained.glb"
    mesh.write_bytes(b"retained")
    monkeypatch.setattr(job_queue, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(job_queue, "get_workspace_storage_manager", lambda: manager)

    error = job_queue.cleanup_canonical_asset_workspace(
        {"asset_root": str(workspace), "workspace_id": "workspace_retained"},
        {"workspace_retained"},
    )

    assert error is None
    assert mesh.read_bytes() == b"retained"


def test_retention_cleanup_removes_legacy_job_owned_workspace(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    legacy = storage / "meshes" / "legacy_job_123"
    legacy.mkdir(parents=True)
    artifact = legacy / "mesh.glb"
    artifact.write_bytes(b"legacy")
    monkeypatch.setattr(job_queue, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(job_queue, "get_workspace_storage_manager", lambda: manager)

    error = job_queue.cleanup_canonical_asset_workspace(
        {"asset_root": str(legacy), "job_id": "legacy_job_123"},
        {"legacy_job_123"},
    )

    assert error is None
    assert not legacy.exists()



def test_scheduler_registers_and_cleans_nested_mesh_gen_input_dir(monkeypatch, tmp_path):
    from types import SimpleNamespace

    from core.scheduler import multiprocess_scheduler

    scheduler = multiprocess_scheduler.MultiprocessModelScheduler.__new__(
        multiprocess_scheduler.MultiprocessModelScheduler
    )
    monkeypatch.setattr(
        multiprocess_scheduler.tempfile,
        "gettempdir",
        lambda: str(tmp_path),
    )
    input_dir = tmp_path / "mesh_gen_nested"
    source = input_dir / "nested" / "source.png"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"source")
    job = SimpleNamespace(
        inputs={"nested": {"image_path": str(source)}},
        metadata={},
    )

    scheduler._register_temporary_input_dirs(job)
    assert input_dir.resolve() in scheduler._managed_temp_input_dirs

    scheduler._cleanup_temporary_inputs(job)
    assert not input_dir.exists()


def test_scheduler_skips_stale_input_cleanup_while_jobs_are_active(monkeypatch, tmp_path):
    import time

    from core.scheduler import multiprocess_scheduler

    scheduler = multiprocess_scheduler.MultiprocessModelScheduler.__new__(
        multiprocess_scheduler.MultiprocessModelScheduler
    )
    monkeypatch.setattr(
        multiprocess_scheduler.tempfile,
        "gettempdir",
        lambda: str(tmp_path),
    )
    stale_dir = tmp_path / "mesh_gen_active"
    stale_dir.mkdir()
    old_time = time.time() - (7 * 60 * 60)
    os.utime(stale_dir, (old_time, old_time))

    scheduler._cleanup_stale_input_dirs(has_active_jobs=True)

    assert stale_dir.exists()


def test_scheduler_removes_stale_input_dirs_when_queue_is_idle(monkeypatch, tmp_path):
    import time

    from core.scheduler import multiprocess_scheduler

    scheduler = multiprocess_scheduler.MultiprocessModelScheduler.__new__(
        multiprocess_scheduler.MultiprocessModelScheduler
    )
    monkeypatch.setattr(
        multiprocess_scheduler.tempfile,
        "gettempdir",
        lambda: str(tmp_path),
    )
    stale_dir = tmp_path / "mesh_gen_orphan"
    stale_dir.mkdir()
    old_time = time.time() - (7 * 60 * 60)
    os.utime(stale_dir, (old_time, old_time))

    scheduler._cleanup_stale_input_dirs(has_active_jobs=False)

    assert not stale_dir.exists()



def test_scheduler_checks_persisted_active_jobs_before_stale_cleanup():
    from types import SimpleNamespace

    from core.scheduler import multiprocess_scheduler

    class FakeQuery:
        def __init__(self, active):
            self.active = active

        def filter(self, *_conditions):
            return self

        def first(self):
            return object() if self.active else None

    class FakeSession:
        def __init__(self, active):
            self.active = active

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def query(self, _model):
            return FakeQuery(self.active)

    class FakeDatabase:
        def __init__(self, active):
            self.active = active

        def get_session(self):
            return FakeSession(self.active)

    scheduler = multiprocess_scheduler.MultiprocessModelScheduler.__new__(
        multiprocess_scheduler.MultiprocessModelScheduler
    )
    scheduler.job_queue = SimpleNamespace(db_manager=FakeDatabase(active=True))
    assert scheduler._has_active_database_jobs() is True

    scheduler.job_queue = SimpleNamespace(db_manager=FakeDatabase(active=False))
    assert scheduler._has_active_database_jobs() is False


def _legacy_job_scheduler(status):
    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

    async def fake_get_scheduler(_request):
        return Scheduler()

    return fake_get_scheduler


class _MissingWorkspaceDatabase:
    def get_workspace(self, _workspace_id):
        return None

    def close(self):
        pass


def test_job_download_serves_legacy_meshes_root(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    mesh_ext = SUPPORTED_MESH_FORMATS[0]
    legacy = storage / "meshes" / "job_legacy"
    mesh = legacy / "mesh" / f"mesh{mesh_ext}"
    mesh.parent.mkdir(parents=True)
    mesh.write_bytes(b"legacy-mesh")
    status = {
        "status": "completed",
        "result": {"asset_root": str(legacy), "output_mesh_path": str(mesh)},
        "inputs": {},
    }
    manager = WorkspaceStorageManager(storage)
    monkeypatch.setattr(system, "get_scheduler", _legacy_job_scheduler(status))
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    monkeypatch.setattr(database_manager, "DatabaseManager", _MissingWorkspaceDatabase)

    response = asyncio.run(
        system.download_job_result(
            "job_legacy", None, format="file", artifact_format=mesh_ext.lstrip("."), filename=None
        )
    )

    assert Path(response.path) == mesh.resolve()


def test_job_download_serves_legacy_storage_root(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    mesh_ext = SUPPORTED_MESH_FORMATS[0]
    legacy = storage / "job_legacy_root"
    mesh = legacy / "mesh" / f"mesh{mesh_ext}"
    mesh.parent.mkdir(parents=True)
    mesh.write_bytes(b"legacy-root-mesh")
    status = {
        "status": "completed",
        "result": {"asset_root": str(legacy), "output_mesh_path": str(mesh)},
        "inputs": {},
    }
    manager = WorkspaceStorageManager(storage)
    monkeypatch.setattr(system, "get_scheduler", _legacy_job_scheduler(status))
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    monkeypatch.setattr(database_manager, "DatabaseManager", _MissingWorkspaceDatabase)

    response = asyncio.run(
        system.download_job_result(
            "job_legacy_root",
            None,
            format="file",
            artifact_format=mesh_ext.lstrip("."),
            filename=None,
        )
    )

    assert Path(response.path) == mesh.resolve()


def test_job_download_rejects_unregistered_canonical_workspace(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("ws_orphaned")
    mesh = workspace / "mesh" / "mesh.glb"
    mesh.write_bytes(b"orphan")
    status = {
        "status": "completed",
        "result": {"workspace_id": "ws_orphaned", "asset_root": str(workspace), "output_mesh_path": str(mesh)},
        "inputs": {},
    }
    monkeypatch.setattr(system, "get_scheduler", _legacy_job_scheduler(status))
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    monkeypatch.setattr(database_manager, "DatabaseManager", _MissingWorkspaceDatabase)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            system.download_job_result(
                "job_orphaned", None, format="file", artifact_format=None, filename=None
            )
        )

    assert exc_info.value.status_code == 404
    assert mesh.read_bytes() == b"orphan"


def test_job_thumbnail_serves_legacy_meshes_thumbnail(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    mesh_ext = SUPPORTED_MESH_FORMATS[0]
    legacy = storage / "meshes" / "job_legacy"
    mesh = legacy / "mesh" / f"mesh{mesh_ext}"
    thumb = legacy / "mesh" / "mesh_thumb.png"
    mesh.parent.mkdir(parents=True)
    mesh.write_bytes(b"legacy-mesh")
    thumb.write_bytes(b"legacy-thumb")
    status = {
        "status": "completed",
        "result": {"asset_root": str(legacy), "mesh_path": str(mesh)},
        "inputs": {},
    }
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(database_manager, "DatabaseManager", _MissingWorkspaceDatabase)

    scheduler = type("Scheduler", (), {"get_job_status": lambda self, _job_id: status})()

    response = asyncio.run(
        system.download_job_thumbnail(
            "job_legacy", format="file", filename=None, scheduler=scheduler
        )
    )

    assert Path(response.path) == thumb.resolve()


def test_job_thumbnail_does_not_read_sibling_workspace_for_legacy_job(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    legacy = storage / "meshes" / "job_legacy"
    (legacy / "mesh").mkdir(parents=True)
    sibling = storage / "ws_sibling" / "mesh"
    sibling.mkdir(parents=True)
    secret = sibling / "private.glb"
    secret.write_bytes(b"SECRET")
    (sibling / "private_thumb.png").write_bytes(b"SECRET-THUMB")
    status = {
        "status": "completed",
        "result": {"asset_root": str(legacy), "mesh_path": str(secret)},
        "inputs": {},
    }
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(database_manager, "DatabaseManager", _MissingWorkspaceDatabase)

    scheduler = type("Scheduler", (), {"get_job_status": lambda self, _job_id: status})()

    response = asyncio.run(
        system.download_job_thumbnail(
            "job_legacy", format="file", filename=None, scheduler=scheduler
        )
    )

    assert response.media_type == "image/svg+xml"
    assert b"SECRET" not in response.body
    assert secret.read_bytes() == b"SECRET"


def test_job_download_master_falls_back_to_workspace_mesh(monkeypatch, tmp_path):
    from core.scheduler import database_manager

    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = manager.create_workspace_tree("workspace_master")
    mesh = workspace / "mesh" / f"mesh{SUPPORTED_MESH_FORMATS[0]}"
    mesh.write_bytes(b"master-mesh")
    status = {
        "status": "completed",
        "workspace_id": "workspace_master",
        "inputs": {"workspace_id": "workspace_master"},
        "result": {"workspace_id": "workspace_master", "asset_root": str(workspace)},
    }

    class ExistingWorkspaceDatabase:
        def get_workspace(self, _workspace_id):
            return object()

        def close(self):
            pass

    class Scheduler:
        async def get_job_status(self, _job_id):
            return status

    async def fake_get_scheduler(_request):
        return Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_get_scheduler)
    monkeypatch.setattr(system, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(system, "get_workspace_storage_manager", lambda: manager)
    monkeypatch.setattr(database_manager, "DatabaseManager", ExistingWorkspaceDatabase)

    response = asyncio.run(
        system.download_job_result(
            "job_master", None, format="file", artifact_format="master", filename=None
        )
    )

    assert Path(response.path) == mesh.resolve()

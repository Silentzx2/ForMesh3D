"""Legacy job workspaces retain candidate-selection behavior under containment checks."""

import asyncio
from pathlib import Path

from api.routers import system
from core.utils.file_utils import WorkspaceStorageManager


def test_candidate_promotion_supports_legacy_job_workspace(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    workspace = storage / "meshes" / "job_legacy"
    mesh_dir = workspace / "mesh"
    mesh_dir.mkdir(parents=True)
    master = mesh_dir / "master.glb"
    chosen = mesh_dir / "candidate_2.glb"
    removable = mesh_dir / "candidate_1.glb"
    master.write_bytes(b"master")
    chosen.write_bytes(b"chosen")
    removable.write_bytes(b"remove")

    status = {
        "inputs": {},
        "result": {
            "asset_root": str(workspace),
            "output_mesh_path": str(master),
            "candidates": [
                {"candidate_id": 1, "mesh_path": str(removable)},
                {"candidate_id": 2, "mesh_path": str(chosen)},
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
        system.select_candidate_mesh("job_legacy", 2, None, _=True)
    )

    assert response["success"] is True
    assert master.read_bytes() == b"master"
    assert not removable.exists()
    assert chosen.exists()
    assert Path(response["output_mesh_path"]).read_bytes() == b"chosen"

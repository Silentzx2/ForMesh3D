from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from backend.core.models.base import BaseModel, ModelStatus
from backend.core.scheduler.multiprocess_scheduler import MultiprocessModelScheduler
from core.utils.file_utils import WorkspaceStorageManager


class _TemporaryOutputAdapter(BaseModel):
    def __init__(self, *, fail: bool = False):
        super().__init__(vram_requirement=0, model_id="temp-test")
        self.status = ModelStatus.LOADED
        self.fail = fail
        self.created_dir = None

    def _load_model(self):
        return None

    def _unload_model(self):
        return None

    def _process_request(self, _inputs):
        workspace_id = _inputs.get("workspace_id")
        operation_type = _inputs.get("operation_type")
        if workspace_id and operation_type:
            out = self.get_versioned_output_path(workspace_id, operation_type, ".glb")
            out.parent.mkdir(parents=True, exist_ok=True)
            (out.parent / "mesh.glb").write_bytes(b"glTF")
            self.created_dir = out.parent
            self.output_path = out
        else:
            self.created_dir = self._create_temporary_output_dir("temp_test")
            (self.created_dir / "mesh.glb").write_bytes(b"glTF")
            self.output_path = self.created_dir / "mesh.glb"
        if self.fail:
            raise RuntimeError("simulated adapter failure")
        return {"success": True, "output_mesh_path": str(self.output_path)}

    def get_supported_formats(self):
        return {"input": [], "output": ["glb"]}

    def get_parameter_schema(self):
        return {"parameters": {}}


def test_successful_output_is_cleaned_by_scheduler_after_persistence():
    adapter = _TemporaryOutputAdapter()
    result = adapter.process({})
    output_dir = adapter.created_dir

    assert output_dir.is_dir()
    assert result["_temporary_output_dirs"] == [str(output_dir)]

    scheduler = object.__new__(MultiprocessModelScheduler)
    scheduler._cleanup_adapter_temporary_output(result, nested=False)

    assert not output_dir.exists()
    assert "_temporary_output_dirs" not in result


def test_failed_adapter_call_cleans_its_temp_dir_immediately():
    adapter = _TemporaryOutputAdapter(fail=True)

    with pytest.raises(RuntimeError, match="simulated adapter failure"):
        adapter.process({})

    assert adapter.created_dir is not None
    assert not adapter.created_dir.exists()


def test_scheduler_refuses_symlinked_temp_output(tmp_path):
    target = tmp_path / "user-output"
    target.mkdir()
    link = Path(__import__("tempfile").gettempdir()) / "formesh3d_test_link"
    if link.exists() or link.is_symlink():
        if link.is_dir() and not link.is_symlink():
            shutil.rmtree(link)
        else:
            link.unlink()
    link.symlink_to(target, target_is_directory=True)
    result = {"_temporary_output_dirs": [str(link)]}

    try:
        scheduler = object.__new__(MultiprocessModelScheduler)
        scheduler._cleanup_adapter_temporary_output(result, nested=False)
        assert target.exists()
        assert link.is_symlink()
    finally:
        link.unlink(missing_ok=True)


def test_workspace_operation_writes_output_inside_workspace(tmp_path, monkeypatch):
    storage = WorkspaceStorageManager(storage_root=tmp_path / "storage")
    workspace_id = "rabbit_abcdef"
    operation_id = "op_123456789abc"
    workspace_dir = storage.create_workspace_tree(workspace_id)
    monkeypatch.setattr(
        "core.utils.file_utils.get_workspace_storage_manager",
        lambda: storage,
    )

    adapter = _TemporaryOutputAdapter()
    result = adapter.process({"workspace_id": workspace_id, "operation_type": "generate"})
    output_dir = adapter.created_dir

    assert output_dir.is_dir()
    # Writes directly into workspace mesh subdir, never .operations/
    assert output_dir.parent == workspace_dir / "mesh"
    assert output_dir.parent.parent == workspace_dir
    assert not (workspace_dir / ".operations").exists()
    assert not storage.temp_root.exists()

    # Versioned output file exists in workspace subdir
    mesh_files = list(output_dir.glob("*.glb"))
    assert len(mesh_files) == 1
    assert mesh_files[0].is_file()

    # Cleanup only touches system-temp dirs, never workspace output
    scheduler = object.__new__(MultiprocessModelScheduler)
    scheduler._cleanup_adapter_temporary_output(
        result,
        nested=False,
        workspace_id=workspace_id,
        operation_id=operation_id,
    )

    assert output_dir.exists()
    assert (workspace_dir / "mesh").exists()


def test_base_mesh_publication_uses_immutable_workspace_versions(tmp_path):
    storage = WorkspaceStorageManager(storage_root=tmp_path / "storage")
    workspace_id = "rabbit_abcdef"
    storage.create_workspace_tree(workspace_id)

    first_source = tmp_path / "base_v1.glb"
    first_source.write_bytes(b"base mesh version one")
    first = storage.publish_derived_mesh(
        workspace_id=workspace_id,
        operation_type="generate",
        temp_mesh_path=first_source,
    )

    second_source = tmp_path / "base_v2.glb"
    second_source.write_bytes(b"base mesh version two")
    second = storage.publish_derived_mesh(
        workspace_id=workspace_id,
        operation_type="generate",
        temp_mesh_path=second_source,
    )

    assert first["mesh_path"].name == f"{workspace_id}.glb"
    assert second["mesh_path"].name == f"{workspace_id}_v002.glb"
    assert first["mesh_path"].read_bytes() == b"base mesh version one"
    assert second["mesh_path"].read_bytes() == b"base mesh version two"

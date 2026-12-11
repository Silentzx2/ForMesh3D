from contextlib import contextmanager
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.core.scheduler.database_models import (
    AssetModel,
    Base,
    JobModel,
    OperationModel,
    WorkflowDefinitionModel,
    WorkflowNodeAttemptModel,
    WorkflowRunModel,
    WorkspaceModel,
)
from backend.services import workspace_delete


class _Database:
    def __init__(self, factory):
        self.factory = factory

    @contextmanager
    def get_session(self):
        session = self.factory()
        try:
            yield session
        finally:
            session.close()


@pytest.fixture
def delete_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    delete_root = tmp_path / "delete"
    storage.mkdir()
    delete_root.mkdir()
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "locks"))
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(workspace_delete, "get_storage_base_dir", lambda: storage)
    monkeypatch.setattr(workspace_delete, "get_delete_root", lambda: delete_root)
    return _Database(factory), storage, delete_root, factory


def _asset(asset_id: str, workspace_id: str, path: str, operation_type: str, operation_id=None):
    return AssetModel(
        asset_id=asset_id,
        workspace_id=workspace_id,
        operation_id=operation_id,
        operation_type=operation_type,
        asset_type="mesh",
        file_type="mesh",
        relative_path=path,
        original_filename=f"{asset_id}.glb",
        byte_size=4,
        sha256="a" * 64,
    )


def test_delete_workspace_removes_files_and_db_rows(delete_env):
    db, storage, delete_root, factory = delete_env
    workspace_id = "fox_abc123"
    workspace_dir = storage / workspace_id
    mesh_dir = workspace_dir / "mesh"
    mesh_dir.mkdir(parents=True)
    (mesh_dir / "fox.glb").write_bytes(b"mesh")

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Fox", active_mesh_asset_id="ast_base"))
        session.add(_asset("ast_base", workspace_id, "mesh/fox.glb", "generate"))
        session.add(OperationModel(
            operation_id="op_texture",
            workspace_id=workspace_id,
            operation_type="texture",
            execution_status="completed",
        ))
        session.add(WorkflowDefinitionModel(
            workflow_id="wf_fox",
            name="Fox workflow",
            workspace_id=workspace_id,
            current_revision=1,
            definition_json={"nodes": []},
        ))
        session.add(WorkflowRunModel(
            run_id="wfrun_fox",
            workflow_id="wf_fox",
            workspace_id=workspace_id,
            status="completed",
            snapshot_json={"definition": {"nodes": []}},
        ))
        session.add(WorkflowNodeAttemptModel(
            attempt_id="wfn_fox",
            run_id="wfrun_fox",
            node_id="n1",
            node_type="image_input",
            status="completed",
        ))
        session.add(JobModel(
            job_id=workspace_id,
            feature="generation",
            inputs={"workspace_id": workspace_id},
            status="completed",
            progress=1.0,
        ))
        session.commit()

    result = workspace_delete.delete_workspace(db, workspace_id)
    assert result["success"] is True
    assert not workspace_dir.exists()
    assert list(delete_root.iterdir()) == []

    with factory() as session:
        assert session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first() is None
        assert session.query(AssetModel).filter_by(workspace_id=workspace_id).count() == 0
        assert session.query(OperationModel).filter_by(workspace_id=workspace_id).count() == 0
        assert session.query(JobModel).filter_by(job_id=workspace_id).first() is None
        assert session.query(WorkflowRunModel).filter_by(run_id="wfrun_fox").first() is None
        assert session.query(WorkflowNodeAttemptModel).filter_by(attempt_id="wfn_fox").first() is None
        workflow = session.query(WorkflowDefinitionModel).filter_by(workflow_id="wf_fox").first()
        assert workflow is not None and workflow.deleted_at is not None


def test_delete_derived_asset_removes_file_and_row(delete_env):
    db, storage, delete_root, factory = delete_env
    workspace_id = "fox_abc123"
    workspace_dir = storage / workspace_id
    (workspace_dir / "mesh").mkdir(parents=True)
    (workspace_dir / "texture").mkdir()
    (workspace_dir / "mesh" / "base.glb").write_bytes(b"base")
    (workspace_dir / "texture" / "one.glb").write_bytes(b"one")
    (workspace_dir / "texture" / "two.glb").write_bytes(b"two")

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Fox", active_mesh_asset_id="ast_base"))
        session.add(_asset("ast_base", workspace_id, "mesh/base.glb", "generate"))
        session.add(_asset("ast_one", workspace_id, "texture/one.glb", "texture", "op_shared"))
        session.add(_asset("ast_two", workspace_id, "texture/two.glb", "texture", "op_shared"))
        session.add(OperationModel(
            operation_id="op_shared",
            workspace_id=workspace_id,
            operation_type="texture",
            execution_status="completed",
        ))
        session.commit()

    result = workspace_delete.delete_workspace_asset(db, workspace_id, "ast_one")
    assert result["success"] is True
    assert not (workspace_dir / "texture" / "one.glb").exists()
    assert list(delete_root.iterdir()) == []
    with factory() as session:
        assert session.query(AssetModel).filter_by(asset_id="ast_one").first() is None
        assert session.query(AssetModel).filter_by(asset_id="ast_two").first() is not None
        assert session.query(OperationModel).filter_by(operation_id="op_shared").first() is not None


def test_base_mesh_cannot_be_deleted_as_a_single_version(delete_env):
    db, storage, delete_root, factory = delete_env
    workspace_id = "fox_abc123"
    workspace_dir = storage / workspace_id
    (workspace_dir / "mesh").mkdir(parents=True)
    (workspace_dir / "mesh" / "base.glb").write_bytes(b"base")
    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Fox"))
        session.add(_asset("ast_base", workspace_id, "mesh/base.glb", "generate"))
        session.commit()

    with pytest.raises(ValueError, match="Base mesh"):
        workspace_delete.delete_workspace_asset(db, workspace_id, "ast_base")
    assert (workspace_dir / "mesh" / "base.glb").exists()


def test_delete_rejects_dot_ids_and_workspace_symlinks(delete_env, tmp_path):
    db, storage, delete_root, factory = delete_env
    with pytest.raises(ValueError, match="Invalid workspace_id"):
        workspace_delete.delete_workspace(db, ".")

    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.glb").write_bytes(b"keep")
    (storage / "fox_abc123").symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="Symlink paths"):
        workspace_delete.delete_workspace(db, "fox_abc123")
    assert (outside / "keep.glb").read_bytes() == b"keep"


def test_derived_asset_symlink_is_rejected(delete_env, tmp_path):
    db, storage, delete_root, factory = delete_env
    workspace_id = "fox_abc123"
    workspace_dir = storage / workspace_id
    (workspace_dir / "texture").mkdir(parents=True)
    outside = tmp_path / "outside.glb"
    outside.write_bytes(b"keep")
    (workspace_dir / "texture" / "linked.glb").symlink_to(outside)

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Fox"))
        session.add(_asset("ast_derived", workspace_id, "texture/linked.glb", "texture"))
        session.commit()

    with pytest.raises(ValueError, match="Symlink paths"):
        workspace_delete.delete_workspace_asset(db, workspace_id, "ast_derived")
    assert outside.read_bytes() == b"keep"


def test_asset_delete_cannot_target_workspace_root(delete_env):
    db, storage, _delete_root, factory = delete_env
    workspace_id = "fox_root"
    workspace_dir = storage / workspace_id
    (workspace_dir / "mesh").mkdir(parents=True)

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Fox"))
        session.add(_asset("ast_root", workspace_id, ".", "texture"))
        session.commit()

    with pytest.raises(ValueError, match="workspace root"):
        workspace_delete.delete_workspace_asset(db, workspace_id, "ast_root")

    assert workspace_dir.is_dir()


def test_delete_workspace_rejects_active_operation_without_moving_data(delete_env):
    db, storage, _delete_root, factory = delete_env
    workspace_id = "fox_active"
    workspace_dir = storage / workspace_id
    (workspace_dir / "mesh").mkdir(parents=True)
    mesh = workspace_dir / "mesh" / "active.glb"
    mesh.write_bytes(b"active")

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Active Fox"))
        session.add(OperationModel(
            operation_id="op_active",
            workspace_id=workspace_id,
            operation_type="texture",
            execution_status="processing",
        ))
        session.commit()

    with pytest.raises(workspace_delete.WorkspaceBusyError):
        workspace_delete.delete_workspace(db, workspace_id)

    assert mesh.read_bytes() == b"active"
    with factory() as session:
        assert session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first() is not None
        assert session.query(OperationModel).filter_by(operation_id="op_active").first() is not None


def test_asset_delete_rejects_active_workflow_run(delete_env):
    db, storage, _delete_root, factory = delete_env
    workspace_id = "fox_active_run"
    workspace_dir = storage / workspace_id
    (workspace_dir / "texture").mkdir(parents=True)
    asset_path = workspace_dir / "texture" / "out.glb"
    asset_path.write_bytes(b"asset")

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Active Run"))
        session.add(_asset("ast_active", workspace_id, "texture/out.glb", "texture"))
        session.add(WorkflowRunModel(
            run_id="wfrun_active",
            workspace_id=workspace_id,
            status="running",
            snapshot_json={"definition": {}},
        ))
        session.add(WorkflowNodeAttemptModel(
            attempt_id="wfn_active",
            run_id="wfrun_active",
            node_id="n1",
            node_type="texture",
            status="running",
        ))
        session.commit()

    with pytest.raises(workspace_delete.WorkspaceBusyError):
        workspace_delete.delete_workspace_asset(db, workspace_id, "ast_active")

    assert asset_path.read_bytes() == b"asset"


def test_delete_workspace_rejects_active_persistence_operation(delete_env):
    db, storage, _delete_root, factory = delete_env
    workspace_id = "fox_saving"
    workspace_dir = storage / workspace_id
    (workspace_dir / "mesh").mkdir(parents=True)
    mesh = workspace_dir / "mesh" / "saving.glb"
    mesh.write_bytes(b"saving")

    with factory() as session:
        session.add(WorkspaceModel(workspace_id=workspace_id, name="Saving Fox"))
        session.add(OperationModel(
            operation_id="op_saving",
            workspace_id=workspace_id,
            operation_type="animation",
            execution_status="completed",
            persistence_status="saving",
        ))
        session.commit()

    with pytest.raises(workspace_delete.WorkspaceBusyError):
        workspace_delete.delete_workspace(db, workspace_id)

    assert mesh.read_bytes() == b"saving"

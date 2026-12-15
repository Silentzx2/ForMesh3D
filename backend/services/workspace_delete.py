"""Permanent workspace and derived-asset deletion with crash-safe staging."""

from __future__ import annotations

import re
import shutil
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, List

from core.utils.file_utils import get_storage_base_dir
from core.scheduler.database_manager import ProcessFileLock
from core.scheduler.database_models import (
    AssetModel,
    JobModel,
    OperationModel,
    WorkflowDefinitionModel,
    WorkflowNodeAttemptModel,
    WorkflowRunModel,
    WorkspaceModel,
)

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_BASE_OPERATION_TYPES = {"generate", "generation", "image_to_mesh", "upload", "import"}


class WorkspaceBusyError(RuntimeError):
    """Raised when workspace data is still in active use by a worker."""


def get_delete_root() -> Path:
    root = Path(tempfile.gettempdir()).resolve() / "formesh3d_delete"
    if root.is_symlink():
        raise ValueError("Delete root cannot be a symlink")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.resolve() != root:
        raise ValueError("Delete root must be canonical")
    root.chmod(0o700)
    return root


def _validate_safe_id(value: str, label: str) -> str:
    if not value or value in {".", ".."} or value.startswith(".") or not _SAFE_ID_RE.fullmatch(value) or ".." in value:
        raise ValueError(f"Invalid {label}: {value!r}")
    return value


def _ensure_contained(target: Path, root: Path) -> Path:
    try:
        root_path = Path(root).resolve()
        candidate = Path(target)
        try:
            relative = candidate.relative_to(Path(root))
        except ValueError:
            relative = candidate.resolve().relative_to(root_path)
        if any(part in {".", ".."} for part in relative.parts):
            raise ValueError("Path traversal is not allowed")
        current = Path(root)
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                raise ValueError("Symlink paths are not allowed")
        resolved_target = candidate.resolve()
        resolved_target.relative_to(root_path)
        return resolved_target
    except (OSError, RuntimeError) as exc:
        raise ValueError("Workspace asset path cannot be resolved") from exc


def _workspace_jobs(session: Any, workspace_id: str) -> List[Any]:
    """JobModel has no operation foreign key; resolve ownership from its persisted payload."""
    matches = []
    for job in session.query(JobModel).all():
        metadata = job.job_metadata if isinstance(job.job_metadata, dict) else {}
        inputs = job.inputs if isinstance(job.inputs, dict) else {}
        if (
            job.job_id == workspace_id
            or metadata.get("workspace_id") == workspace_id
            or inputs.get("workspace_id") == workspace_id
        ):
            matches.append(job)
    return matches


def _operation_jobs(session: Any, operation_id: str) -> List[Any]:
    matches = []
    for job in session.query(JobModel).all():
        metadata = job.job_metadata if isinstance(job.job_metadata, dict) else {}
        inputs = job.inputs if isinstance(job.inputs, dict) else {}
        if metadata.get("operation_id") == operation_id or inputs.get("operation_id") == operation_id:
            matches.append(job)
    return matches


def _assert_workspace_idle(
    operations: List[Any],
    jobs: List[Any],
    workflow_runs: List[Any],
    workflow_attempts: List[Any],
) -> None:
    def status_value(row: Any, field: str) -> str:
        value = getattr(row, field, "")
        return str(getattr(value, "value", value)).lower()

    active = (
        any(status_value(row, "execution_status") in {"queued", "processing"} for row in operations)
        or any(status_value(row, "persistence_status") == "saving" for row in operations)
        or any(status_value(row, "status") in {"queued", "processing", "running"} for row in jobs)
        or any(status_value(row, "status") in {"queued", "running"} for row in workflow_runs)
        or any(status_value(row, "status") in {"pending", "running"} for row in workflow_attempts)
    )
    if active:
        raise WorkspaceBusyError(
            "Workspace has active jobs or operations; wait for them to finish before deleting."
        )


def _stage_directory() -> Path:
    directory = get_delete_root() / f".purge_{uuid.uuid4().hex[:12]}"
    directory.mkdir(parents=True, exist_ok=False)
    return directory


def _rollback_payload(stage_dir: Path, original_path: Path) -> None:
    payload = stage_dir / "payload"
    if payload.exists() and not original_path.exists():
        original_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(payload), str(original_path))
    shutil.rmtree(stage_dir, ignore_errors=True)


def delete_workspace(db_manager: Any, workspace_id: str) -> dict:
    with ProcessFileLock():
        return _delete_workspace_locked(db_manager, workspace_id)


def _delete_workspace_locked(db_manager: Any, workspace_id: str) -> dict:
    """Permanently remove a workspace, its DB rows and its storage directory."""
    _validate_safe_id(workspace_id, "workspace_id")
    storage_root = get_storage_base_dir().resolve()
    workspace_dir = _ensure_contained(storage_root / workspace_id, storage_root)

    with db_manager.get_session() as session:
        workspace = session.query(WorkspaceModel).filter(
            WorkspaceModel.workspace_id == workspace_id
        ).first()
        assets = session.query(AssetModel).filter(AssetModel.workspace_id == workspace_id).all()
        operations = session.query(OperationModel).filter(
            OperationModel.workspace_id == workspace_id
        ).all()
        jobs = _workspace_jobs(session, workspace_id)
        workflow_definitions = session.query(WorkflowDefinitionModel).filter(
            WorkflowDefinitionModel.workspace_id == workspace_id
        ).all()
        workflow_runs = session.query(WorkflowRunModel).filter(
            WorkflowRunModel.workspace_id == workspace_id
        ).all()
        workflow_run_ids = [row.run_id for row in workflow_runs]
        workflow_attempts = (
            session.query(WorkflowNodeAttemptModel)
            .filter(WorkflowNodeAttemptModel.run_id.in_(workflow_run_ids))
            .all()
            if workflow_run_ids else []
        )
        _assert_workspace_idle(operations, jobs, workflow_runs, workflow_attempts)
        if (
            workspace is None
            and not assets
            and not operations
            and not jobs
            and not workflow_runs
            and not workflow_definitions
            and not workspace_dir.exists()
        ):
            raise FileNotFoundError(f"Workspace not found: {workspace_id}")

        stage_dir = _stage_directory()
        try:
            if workspace_dir.exists():
                shutil.move(str(workspace_dir), str(stage_dir / "payload"))

            for workflow in workflow_definitions:
                workflow.deleted_at = datetime.utcnow()
            for attempt in workflow_attempts:
                session.delete(attempt)
            for run in workflow_runs:
                session.delete(run)
            session.query(AssetModel).filter(
                AssetModel.workspace_id == workspace_id
            ).delete(synchronize_session=False)
            session.query(OperationModel).filter(
                OperationModel.workspace_id == workspace_id
            ).delete(synchronize_session=False)
            for job in jobs:
                session.delete(job)
            if workspace is not None:
                session.delete(workspace)
            session.commit()
        except Exception:
            session.rollback()
            _rollback_payload(stage_dir, workspace_dir)
            raise

    shutil.rmtree(stage_dir, ignore_errors=True)
    return {
        "success": True,
        "kind": "workspace",
        "workspace_id": workspace_id,
        "cleanup_pending": stage_dir.exists(),
    }


def delete_workspace_asset(db_manager: Any, workspace_id: str, asset_id: str) -> dict:
    with ProcessFileLock():
        return _delete_workspace_asset_locked(db_manager, workspace_id, asset_id)


def _delete_workspace_asset_locked(db_manager: Any, workspace_id: str, asset_id: str) -> dict:
    """Permanently remove one derived asset while preserving shared operation lineage."""
    _validate_safe_id(workspace_id, "workspace_id")
    _validate_safe_id(asset_id, "asset_id")
    storage_root = get_storage_base_dir().resolve()
    workspace_dir = _ensure_contained(storage_root / workspace_id, storage_root)

    with db_manager.get_session() as session:
        asset = session.query(AssetModel).filter(
            AssetModel.workspace_id == workspace_id,
            AssetModel.asset_id == asset_id,
        ).first()
        if asset is None:
            raise FileNotFoundError(f"Asset {asset_id} not found in workspace {workspace_id}")

        workspace_operations = session.query(OperationModel).filter(
            OperationModel.workspace_id == workspace_id
        ).all()
        workspace_jobs = _workspace_jobs(session, workspace_id)
        workspace_runs = session.query(WorkflowRunModel).filter(
            WorkflowRunModel.workspace_id == workspace_id
        ).all()
        workspace_run_ids = [row.run_id for row in workspace_runs]
        workspace_attempts = (
            session.query(WorkflowNodeAttemptModel)
            .filter(WorkflowNodeAttemptModel.run_id.in_(workspace_run_ids))
            .all()
            if workspace_run_ids else []
        )
        _assert_workspace_idle(
            workspace_operations, workspace_jobs, workspace_runs, workspace_attempts
        )

        operation_type = (asset.operation_type or "").strip().lower()
        if (
            asset.asset_type in {"base_mesh", "source_mesh"}
            or operation_type in _BASE_OPERATION_TYPES
            or not operation_type
        ):
            raise ValueError("Base mesh cannot be deleted individually; delete the workspace instead.")

        relative_path = (asset.relative_path or "").lstrip("/")
        if not relative_path:
            raise ValueError("Asset has no retained relative path")
        target = _ensure_contained(workspace_dir / relative_path, workspace_dir)
        if target == workspace_dir:
            raise ValueError("Asset path cannot target the workspace root")
        if not target.exists():
            raise FileNotFoundError(f"Asset file not found: {asset_id}")

        move_target = target
        parts = Path(relative_path).parts
        if (
            (asset.asset_type == "animated_mesh" and len(parts) >= 3 and parts[0] == "animation")
            or (asset.asset_type == "collision_glb" and len(parts) >= 3 and parts[0] == "collision")
            or (asset.asset_type == "baked_glb" and len(parts) >= 3 and parts[0] == "bake")
        ):
            move_target = _ensure_contained(workspace_dir / parts[0] / parts[1], workspace_dir)

        operation = None
        delete_operation = False
        jobs: List[Any] = []
        if asset.operation_id:
            operation = session.query(OperationModel).filter(
                OperationModel.operation_id == asset.operation_id
            ).first()
            if operation is not None:
                sibling = session.query(AssetModel).filter(
                    AssetModel.operation_id == asset.operation_id,
                    AssetModel.asset_id != asset_id,
                ).first()
                child = session.query(OperationModel).filter(
                    OperationModel.parent_operation_id == asset.operation_id
                ).first()
                delete_operation = sibling is None and child is None
                if delete_operation:
                    jobs = _operation_jobs(session, asset.operation_id)

        stage_dir = _stage_directory()
        try:
            shutil.move(str(move_target), str(stage_dir / "payload"))
            session.delete(asset)
            if operation is not None and delete_operation:
                session.delete(operation)
            for job in jobs:
                session.delete(job)
            session.commit()
        except Exception:
            session.rollback()
            _rollback_payload(stage_dir, move_target)
            raise

    shutil.rmtree(stage_dir, ignore_errors=True)
    return {
        "success": True,
        "kind": "asset",
        "workspace_id": workspace_id,
        "asset_id": asset_id,
        "cleanup_pending": stage_dir.exists(),
    }

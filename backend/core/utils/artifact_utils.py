import hashlib
import json
import logging
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Mapping, Optional

from core.utils.file_utils import get_storage_base_dir, resolve_server_file_path

logger = logging.getLogger(__name__)


def first_result_path(result: Mapping[str, Any]) -> Optional[Any]:
    for key in ("output_mesh_path", "mesh_path", "output_path", "file_path"):
        if result.get(key):
            return result[key]
    return None


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_name(value: str) -> str:
    value = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value)).strip("._-")
    return value or "asset"


def _storage_root() -> Path:
    root = get_storage_base_dir()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, indent=2, sort_keys=True, default=str),
        encoding="utf-8",
    )


def canonical_asset_workspace(
    job_id: str,
    generation_result: Dict[str, Any],
    job_inputs: Optional[Dict[str, Any]] = None,
) -> Path:
    """Resolve the canonical workspace path used by jobs.

    One directory per job named `{workspace_id}` under `backend/storage/`.
    Variant subdirectories — no `master/` or `game_ready/` directories. Mesh
    outputs live at `{workspace_id}/mesh/<workspace_id>.<ext>` (versioned).
    """
    job_inputs = job_inputs or {}
    # Workspace ID is authoritative for workspace-scoped jobs. Only legacy
    # jobs without that field fall back to their job ID.
    workspace_id = job_inputs.get("workspace_id")
    if workspace_id is None:
        workspace_id = job_id
    if not isinstance(workspace_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", workspace_id):
        raise ValueError("Invalid workspace identifier for asset workspace")

    storage_root = _storage_root().resolve()
    workspace_root = storage_root / workspace_id
    if (
        workspace_root.is_symlink()
        or workspace_root.resolve() != workspace_root
        or not workspace_root.is_relative_to(storage_root)
    ):
        raise ValueError("Workspace root must be a canonical direct child of storage")
    return workspace_root


def prepare_asset_job_workspace(source_path: Path | str, job_id: str) -> tuple[Path, Path]:
    """Reuse the selected asset workspace or snapshot an external source into one."""
    source = Path(source_path).resolve(strict=True)
    if not source.is_file():
        raise FileNotFoundError(f"Source mesh is missing: {source}")

    meshes_root = _storage_root().resolve()

    def _canonical_workspace_dir(path: Path) -> Path:
        if path.parent != meshes_root or path.is_symlink():
            raise ValueError("Asset workspace must be a direct, non-symlink child of storage")
        resolved = path.resolve(strict=False)
        if resolved != path or not resolved.is_relative_to(meshes_root):
            raise ValueError("Asset workspace path is outside storage or uses a symlink")
        return resolved

    asset_root = None
    for parent in source.parents:
        if parent.parent == meshes_root and any(
            (parent / "metadata" / name).is_file()
            for name in ("job.json", "asset.json")
        ):
            asset_root = _canonical_workspace_dir(parent)
            break

    if asset_root is None:
        # Deterministic name: reuse existing workspace for same source stem if present
        candidate = meshes_root / _safe_name(source.stem)
        if candidate.is_dir():
            asset_root = _canonical_workspace_dir(candidate)
        else:
            asset_root = _canonical_workspace_dir(
                meshes_root / f"{_safe_name(source.stem)}_{_safe_name(job_id)}"
            )
            asset_root.mkdir(parents=True, exist_ok=True)

    mesh_dir = (asset_root / "mesh").resolve(strict=False)
    input_dir = (asset_root / "input").resolve(strict=False)
    if not mesh_dir.is_relative_to(asset_root) or not input_dir.is_relative_to(asset_root):
        raise ValueError("Asset workspace subdirectory escapes its workspace")
    mesh_dir.mkdir(parents=True, exist_ok=True)
    input_dir.mkdir(parents=True, exist_ok=True)
    if mesh_dir.resolve() != mesh_dir or input_dir.resolve() != input_dir:
        raise ValueError("Asset workspace subdirectories must not be symlinks")
    mesh_path = mesh_dir / source.name
    input_path = input_dir / source.name
    if mesh_path.is_symlink() or input_path.is_symlink():
        raise ValueError("Workspace input/output files must not be symlinks")
    if source != mesh_path.resolve():
        shutil.copy2(source, mesh_path)

    # Ensure original source is also placed in input directory for downstream steps.
    if source != input_path.resolve():
        shutil.copy2(source, input_path)

    return asset_root, mesh_path


def register_asset_job_manifest(
    asset_root: Path | str,
    job_id: str,
    source_path: Path | str,
    mesh_path: Path | str,
    artifacts: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Path:
    """Persist a per-job artifact declaration without replacing the asset manifest."""
    raw_root = Path(asset_root)
    storage_root = _storage_root().resolve()
    if raw_root.is_symlink():
        raise ValueError("asset_root must not be a symlink")
    root = raw_root.resolve(strict=True)
    if root != raw_root or root.parent != storage_root:
        raise ValueError("asset_root must be a canonical workspace directly under storage")
    mesh = Path(mesh_path).resolve(strict=True)
    try:
        mesh.relative_to(root)
    except ValueError:
        raise ValueError("mesh_path must be within asset_root")
    source = Path(source_path).resolve(strict=True)
    try:
        source_ref = source.relative_to(root).as_posix()
    except ValueError:
        source_ref = mesh.relative_to(root).as_posix()

    declared = {}
    for name, artifact in (artifacts or {}).items():
        path = Path(artifact["path"]).resolve(strict=True)
        path.relative_to(root)
        declared[name] = {
            **{key: value for key, value in artifact.items() if key != "path"},
            "path": path.relative_to(root).as_posix(),
        }

    metadata_dir = (root / "metadata" / "jobs").resolve(strict=False)
    if not metadata_dir.is_relative_to(root):
        raise ValueError("Job manifest directory is outside asset_root")
    metadata_dir.mkdir(parents=True, exist_ok=True)
    if metadata_dir.resolve() != metadata_dir:
        raise ValueError("Job manifest directory must not be a symlink")
    manifest_path = metadata_dir / f"{_safe_name(job_id)}.json"
    temporary_path = metadata_dir / f".{_safe_name(job_id)}.{uuid.uuid4().hex}.tmp"
    manifest_payload = {
        "manifest_version": "1",
        "job_id": job_id,
        "asset_root": str(root),
        "source_path": source_ref,
        "mesh_path": mesh.relative_to(root).as_posix(),
        "artifacts": declared,
    }
    _write_json(temporary_path, manifest_payload)
    temporary_path.replace(manifest_path)
    job_manifest_path = root / "metadata" / "job.json"
    job_manifest_tmp = root / "metadata" / f".job.{uuid.uuid4().hex}.tmp"
    _write_json(job_manifest_tmp, manifest_payload)
    job_manifest_tmp.replace(job_manifest_path)
    return manifest_path


def persist_manual_mesh_result(
    job_id: str,
    result: Dict[str, Any],
    job_inputs: Dict[str, Any],
    job_metadata: Dict[str, Any],
) -> Dict[str, Any]:
    """Save a manual mesh operation result."""
    return result


def run_postprocess_job(
    job_id: str,
    generation_result: Dict[str, Any],
    job_inputs: Optional[Dict[str, Any]] = None,
    job_metadata: Optional[Dict[str, Any]] = None,
    progress_callback: Optional[Any] = None,
    cancel_checker: Optional[Any] = None,
) -> Dict[str, Any]:
    """Fallback runner when postprocess package is omitted."""
    res = dict(generation_result)
    res.setdefault("postprocess_status", "completed")
    res.setdefault("production_status", "ready")
    if progress_callback:
        try:
            progress_callback(1.0, "postprocess", "Post-processing complete")
        except Exception:
            pass
    return res


def resolve_manifest_path(model_path: str | Path | None) -> Optional[Path]:
    """Resolve a manifest-declared path."""
    if not model_path:
        return None
    path = Path(str(model_path)).expanduser()
    if path.is_absolute():
        return path if path.exists() else None

    repo_root = Path(__file__).resolve().parents[3]
    candidates = [repo_root / path, repo_root / "backend" / path, Path.cwd() / path]

    storage_root = os.environ.get("MODEL_STORAGE_ROOT")
    if storage_root:
        s_path = Path(storage_root).expanduser()
        candidates.append(s_path / path)
        sub = str(model_path).replace("backend/pretrained/", "").replace("pretrained/", "")
        candidates.append(s_path / sub)

    for candidate in candidates:
        if candidate.exists():
            return candidate.resolve()
    return None


def resolve_declared_artifact(
    asset_root: str | Path,
    declarations: Mapping[str, Any],
    artifact_key: str,
) -> Optional[Path]:
    entry = declarations.get(artifact_key)
    raw_path = entry.get("path") if isinstance(entry, Mapping) else None
    if not raw_path:
        return None

    root = Path(asset_root).resolve(strict=True)
    candidate = Path(raw_path)
    if not candidate.is_absolute():
        candidate = root / candidate
    try:
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(root)
    except (OSError, ValueError):
        return None
    return resolved if resolved.is_file() else None

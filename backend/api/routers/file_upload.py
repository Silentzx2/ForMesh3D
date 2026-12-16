"""
File upload API endpoints.

Provides endpoints for uploading images and meshes with unique identifiers
that can be used in other API endpoints.

Supports two deployment modes:
- Single-worker mode: Uses in-memory storage (fast, but not shared across workers)
- Multi-worker mode: Uses Redis-backed FileStore (shared across all workers)
"""

import hashlib
import json
import logging
import mimetypes
import os
import re
import secrets
import shutil
import tempfile
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import parse_qs, unquote, urlparse

import anyio
import aiofiles
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from pydantic import BaseModel, Field

try:
    import trimesh
except ImportError:
    trimesh = None

from api.dependencies import get_file_store, verify_api_key
from core.file_store import FileStore
from core.scheduler.database_manager import DatabaseManager, ProcessFileLock
from core.scheduler.database_models import (
    AssetModel, OperationModel, WorkspaceModel, generate_workspace_id, generate_asset_id,
)
from core.utils.artifact_utils import resolve_declared_artifact
from core.utils.file_utils import (
    MAX_MESH_FACES,
    MAX_MESH_VERTICES,
    SUPPORTED_IMAGE_FORMATS,
    SUPPORTED_MESH_FORMATS,
    FileUploadError,
    get_storage_base_dir,
    get_workspace_storage_manager,
    save_upload_file,
    validate_image_file,
    validate_mesh_file,
    get_file_type_from_extension,
    WorkspaceStorageManager,
    resolve_workspace_asset_path,
)
from core.utils.thumbnail_utils import generate_image_thumbnail, generate_mesh_thumbnail

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/file-upload", tags=["file_upload"])

# Configuration: store uploaded files under canonical backend/storage
UPLOAD_BASE_DIR = get_storage_base_dir() / "uploads"
# Thumbnails are stored alongside the mesh file – no separate thumbnail directory is created.
MAX_IMAGE_UPLOAD_SIZE_MB = 50
MAX_MESH_UPLOAD_SIZE_MB = 200
MESH_VALIDATION_CONCURRENCY = 2
_MESH_VALIDATION_LIMITER = anyio.CapacityLimiter(MESH_VALIDATION_CONCURRENCY)


class FileUploadResponse(BaseModel):
    """Response for file upload requests"""

    file_id: str = Field(..., description="Unique identifier for the uploaded file")
    filename: str = Field(..., description="Original filename")
    file_type: str = Field(..., description="Type of file (image/mesh)")
    file_size_mb: float = Field(..., description="File size in MB")
    upload_time: datetime = Field(..., description="Upload timestamp")
    expires_at: Optional[datetime] = Field(None, description="File expiration time")
    url: Optional[str] = Field(None, description="Direct download/view URL for the uploaded file")
    thumbnail_url: Optional[str] = Field(None, description="URL to the generated thumbnail image (meshes only)")
    mesh_stats: Optional[Dict] = Field(None, description="Mesh statistics (vertices, faces, etc.)")
    workspace_id: Optional[str] = Field(None, description="Workspace ID")
    asset_id: Optional[str] = Field(None, description="Asset ID")


class DirectUploadTicketRequest(BaseModel):
    """Metadata used to authorize one direct HTTPS file transfer."""

    filename: str = Field(..., min_length=1, max_length=255)
    file_type: str
    file_size_bytes: int = Field(..., gt=0)
    workspace_id: Optional[str] = None


class FileMetadataResponse(BaseModel):
    """Response for file metadata requests"""

    file_id: str = Field(..., description="Unique identifier for the file")
    filename: str = Field(..., description="Original filename")
    file_type: str = Field(..., description="Type of file (image/mesh)")
    file_size_mb: float = Field(..., description="File size in MB")
    file_size_bytes: Optional[int] = Field(None, description="Exact file size in bytes")
    sha256: Optional[str] = Field(None, description="SHA-256 digest of the file contents")
    upload_time: datetime = Field(..., description="Upload timestamp")
    expires_at: Optional[datetime] = Field(None, description="File expiration time")
    is_available: bool = Field(..., description="Whether the file is still available")
    thumbnail_url: Optional[str] = Field(None, description="Thumbnail URL for the file")
    workspace_id: Optional[str] = Field(None, description="Workspace ID")
    asset_id: Optional[str] = Field(None, description="Asset ID")


def validate_file_type(filename: str, allowed_types: List[str]) -> bool:
    """Validate file type based on extension"""
    file_ext = Path(filename).suffix.lower()
    return file_ext in allowed_types


def generate_file_id() -> str:
    """Generate unique file identifier"""
    return str(uuid.uuid4())


# ============================================================================
# Storage Layer Abstraction
# ============================================================================

async def store_file_metadata_impl(
    file_store: Optional[FileStore],
    file_id: str,
    file_info: Dict,
) -> bool:
    """
    Store file metadata using Redis (multi-worker) or in-memory (single-worker).
    """
    if file_store is None:
        return False

    durable = bool(file_info.get("durable", False))
    upload_time = file_info.get("upload_time", datetime.now().isoformat())
    metadata = {
        "file_id": file_id,
        "filename": file_info["original_filename"],
        "file_path": file_info["file_path"],
        "file_type": file_info["file_type"],
        "file_size_mb": file_info["file_size_mb"],
        "file_size_bytes": file_info.get("file_size_bytes"),
        "sha256": file_info.get("sha256"),
        "original_format": file_info.get("original_format"),
        "durable": durable,
        "upload_time": upload_time,
        "expires_at": None if durable else (datetime.now() + timedelta(hours=24)).isoformat(),
        "is_available": True,
        "workspace_id": file_info.get("workspace_id"),
        "asset_id": file_info.get("asset_id"),
    }

    return await file_store.store_file_metadata(file_id, metadata) is True


def _storage_path(path: str | Path) -> Optional[Path]:
    """Resolve an existing canonical file and reject symlinks in its storage path."""
    try:
        storage_root = get_storage_base_dir().resolve()
        raw_path = Path(path)
        candidate = raw_path if raw_path.is_absolute() else storage_root / raw_path
        relative = candidate.relative_to(storage_root)
        if any(part in {".", ".."} for part in relative.parts):
            return None
        current = storage_root
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                return None
        resolved = candidate.resolve(strict=True)
        if resolved != candidate or not resolved.is_relative_to(storage_root):
            return None
        return resolved if resolved.is_file() else None
    except (OSError, RuntimeError, TypeError, ValueError):
        return None


def _is_uploaded_source(
    file_id: str,
    file_type: str,
    file_path: Path,
    workspace_id: Optional[str] = None,
    asset_id: Optional[str] = None,
) -> bool:
    if not (
        re.fullmatch(r"[0-9a-fA-F-]{36}", file_id)
        or re.fullmatch(r"ast_[0-9a-fA-F]{12}", file_id)
        or re.fullmatch(r"[A-Za-z0-9_-]{1,128}", file_id)
    ):
        return False

    if workspace_id and asset_id:
        try:
            resolved = resolve_workspace_asset_path(
                workspace_id, file_path, asset_id=asset_id, file_type=file_type
            )
            return resolved == file_path.resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            return False

    # Legacy uploads have exact, file-ID-derived locations. Do not treat any
    # arbitrary file under storage/ as an uploaded asset.
    uploads_root = UPLOAD_BASE_DIR / file_type / file_id[:2]
    allowed_extensions = (
        SUPPORTED_IMAGE_FORMATS if file_type == "image"
        else SUPPORTED_MESH_FORMATS if file_type == "mesh"
        else ()
    )
    if file_path.parent == uploads_root:
        try:
            if uploads_root.is_symlink() or uploads_root.resolve() != uploads_root:
                return False
            resolved = _storage_path(file_path)
            return (
                resolved is not None
                and resolved.parent == uploads_root
                and file_path.stem == f"upload_{file_id}"
                and file_path.suffix.lower() in allowed_extensions
            )
        except (OSError, RuntimeError, ValueError):
            return False
    if file_type == "mesh":
        legacy_workspace = get_storage_base_dir() / f"upload_{file_id}"
        legacy_mesh_dir = legacy_workspace / "mesh"
        try:
            if (
                legacy_workspace.is_symlink()
                or legacy_mesh_dir.is_symlink()
                or legacy_workspace.resolve() != legacy_workspace
                or legacy_mesh_dir.resolve() != legacy_mesh_dir
            ):
                return False
            resolved = _storage_path(file_path)
            return (
                file_path.parent == legacy_mesh_dir
                and resolved is not None
                and resolved.parent == legacy_mesh_dir
                and file_path.suffix.lower() in SUPPORTED_MESH_FORMATS
            )
        except (OSError, RuntimeError, ValueError):
            return False
    return False


def _resolve_metadata_file_path(metadata: Dict) -> Optional[Path]:
    """Resolve cached upload metadata within its owning workspace or legacy upload slot."""
    file_path = metadata.get("file_path")
    if not file_path:
        return None
    workspace_id = metadata.get("workspace_id")
    asset_id = metadata.get("asset_id")
    file_type = metadata.get("file_type", "")
    if workspace_id and asset_id:
        try:
            return resolve_workspace_asset_path(
                workspace_id, file_path, asset_id=asset_id, file_type=file_type
            )
        except (OSError, RuntimeError, ValueError):
            return None
    file_id = str(metadata.get("file_id", ""))
    if file_id.startswith("job-"):
        job_id = file_id.removeprefix("job-")
        if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", job_id):
            workspace = _find_job_workspace(job_id, file_id, metadata)
            candidate = _storage_path(file_path)
            if candidate and workspace and candidate.is_relative_to(workspace):
                return candidate
            return None
    candidate = _storage_path(file_path)
    if candidate and file_type in {"image", "mesh"} and not _is_uploaded_source(
        str(metadata.get("file_id", "")), file_type, candidate
    ):
        return None
    return candidate


def _upload_manifest_path(file_id: str, file_type: str) -> Path:
    storage_base = get_storage_base_dir()
    # Flat manifest at storage root — no uploads/ images/ thumbnails/
    # subdirectories are created at storage root.
    return storage_base / f"upload_{file_id}.json"


def _read_upload_manifest(file_id: str) -> Optional[Dict]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", file_id):
        return None
    storage_base = get_storage_base_dir().resolve()
    candidates = (
        ("mesh", _upload_manifest_path(file_id, "mesh")),
        ("image", _upload_manifest_path(file_id, "image")),
    )
    for expected_type, manifest_path in candidates:
        try:
            safe_manifest_path = _storage_path(manifest_path)
            if safe_manifest_path is None or safe_manifest_path != manifest_path.absolute():
                continue
            manifest = json.loads(safe_manifest_path.read_text(encoding="utf-8"))
            file_type = manifest["file_type"]
            source_path_str = manifest["source_path"]
            if (
                manifest.get("manifest_version") != "1"
                or manifest.get("asset_id") != file_id
                or manifest.get("file_id") != file_id
                or manifest.get("durable") is not True
                or file_type != expected_type
            ):
                continue
            # source_path can be absolute (system temp during upload) or relative
            # (under storage root). Resolve accordingly.
            if Path(source_path_str).is_absolute():
                source_path = Path(source_path_str).resolve(strict=True)
            else:
                source_relative = Path(source_path_str)
                source_path = (storage_base / source_relative).resolve(strict=True)
                source_path.relative_to(storage_base)
            if not source_path.is_file():
                continue
            file_size_bytes = manifest["file_size_bytes"]
            original_format = manifest["original_format"]
            sha256 = manifest["sha256"]
            # _is_uploaded_source requires paths under storage root; absolute temp
            # paths (system temp during upload) are intentionally outside storage.
            source_is_under_storage = (
                not Path(source_path_str).is_absolute()
                or source_path.is_relative_to(storage_base)
            )
            if (
                source_is_under_storage
                and not _is_uploaded_source(file_id, file_type, source_path)
                or isinstance(file_size_bytes, bool)
                or not isinstance(file_size_bytes, int)
                or file_size_bytes < 0
                or source_path.stat().st_size != file_size_bytes
                or not isinstance(original_format, str)
                or original_format.lower() != source_path.suffix.lower()
                or not isinstance(sha256, str)
                or not re.fullmatch(r"[0-9a-f]{64}", sha256)
            ):
                continue
            return {
                "file_id": file_id,
                "filename": manifest["original_filename"],
                "file_path": str(source_path),
                "file_type": file_type,
                "durable": True,
                "file_size_mb": manifest["file_size_mb"],
                "file_size_bytes": file_size_bytes,
                "sha256": sha256,
                "original_format": original_format,
                "upload_time": manifest["upload_time"],
                "expires_at": None,
                "is_available": True,
            }
        except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
            continue

    # Pre-manifest uploads used an exact UUID filename in this directory layout.
    uploads_root = get_storage_base_dir() / "uploads"
    legacy_matches = []
    for file_type in ("image", "mesh"):
        directory = uploads_root / file_type / file_id[:2]
        if not directory.is_dir():
            continue
        for candidate in directory.iterdir():
            if candidate.stem == f"upload_{file_id}" and candidate.is_file():
                safe_path = _storage_path(candidate)
                if safe_path:
                    legacy_matches.append((safe_path, file_type))
    if len(legacy_matches) == 1:
        source_path, file_type = legacy_matches[0]
        stat = source_path.stat()
        return {
            "file_id": file_id,
            "filename": source_path.name.removeprefix(f"upload_{file_id}"),
            "file_path": str(source_path),
            "file_type": file_type,
            "durable": True,
            "file_size_mb": stat.st_size / (1024 * 1024),
            "file_size_bytes": stat.st_size,
            "upload_time": datetime.fromtimestamp(stat.st_mtime).isoformat(),
            "expires_at": None,
            "is_available": True,
        }
    return None


def _list_upload_manifests(file_type: Optional[str] = None) -> List[Dict]:
    """Read only canonical upload manifests; never infer assets from broad globs."""
    manifest_ids = set()
    if file_type in (None, "mesh"):
        mesh_root = get_storage_base_dir()
        if mesh_root.is_dir():
            for manifest_path in mesh_root.glob("upload_*/metadata/asset.json"):
                match = re.fullmatch(
                    r"upload_([0-9a-fA-F-]{36})", manifest_path.parents[1].name
                )
                if match:
                    manifest_ids.add(match.group(1))
    if file_type in (None, "image"):
        image_root = UPLOAD_BASE_DIR / "image"
        if image_root.is_dir():
            for manifest_path in image_root.glob("*/*.json"):
                match = re.fullmatch(
                    r"upload_([0-9a-fA-F-]{36})\.json", manifest_path.name
                )
                if match:
                    manifest_ids.add(match.group(1))

    return [
        metadata
        for file_id in manifest_ids
        if (metadata := _read_upload_manifest(file_id)) is not None
        and (file_type is None or metadata["file_type"] == file_type)
    ]


def _upload_thumbnail_path(file_id: str) -> Optional[Path]:
    """Return a legacy thumbnail only when every storage component is canonical."""
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", file_id):
        return None
    storage_root = get_storage_base_dir().resolve()
    thumb_path = storage_root / f"upload_{file_id}" / "mesh" / "thumbnail.png"
    try:
        relative = thumb_path.relative_to(storage_root)
        current = storage_root
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                return None
        resolved = thumb_path.resolve(strict=True)
        if resolved != thumb_path or not resolved.is_relative_to(storage_root):
            return None
        return resolved if resolved.is_file() else None
    except (OSError, RuntimeError, ValueError):
        return None


async def get_file_metadata_impl(
    file_store: Optional[FileStore],
    file_id: str,
) -> Optional[Dict]:
    """
    Get file metadata from Redis (multi-worker) or in-memory (single-worker).
    """
    if file_store is not None:
        metadata = await file_store.get_file_metadata(file_id)
        if metadata:
            return metadata
    return _read_upload_manifest(file_id)


async def delete_file_metadata_impl(
    file_store: Optional[FileStore],
    file_id: str,
) -> bool:
    """
    Delete file metadata from Redis (multi-worker) or in-memory (single-worker).
    """
    if file_store is not None:
        return await file_store.delete_file_metadata(file_id)
    else:
        return False


async def list_file_metadata_impl(
    file_store: Optional[FileStore],
    file_type: Optional[str] = None,
    limit: int = 100,
) -> List[Dict]:
    """
    List file metadata from Redis (multi-worker) or in-memory (single-worker).
    """
    cached = (
        await file_store.list_file_metadata(file_type=file_type, limit=limit)
        if file_store is not None
        else []
    )
    metadata_by_id = {
        item["file_id"]: item
        for item in cached
        if item.get("file_id") and not str(item["file_id"]).startswith("job-")
    }
    for item in _list_upload_manifests(file_type):
        metadata_by_id.setdefault(item["file_id"], item)

    def upload_timestamp(metadata: Dict) -> float:
        value = metadata.get("upload_time")
        try:
            timestamp = datetime.fromisoformat(value) if isinstance(value, str) else value
            return timestamp.timestamp() if timestamp else 0.0
        except (TypeError, ValueError, OverflowError):
            return 0.0

    return sorted(
        metadata_by_id.values(), key=upload_timestamp, reverse=True
    )[:max(0, limit)]


async def count_files_impl(
    file_store: Optional[FileStore],
    file_type: Optional[str] = None,
) -> int:
    """
    Count files from Redis (multi-worker) or in-memory (single-worker).
    """
    cached_count = (
        await file_store.count_files(file_type=file_type) if file_store is not None else 0
    )
    return max(cached_count, len(_list_upload_manifests(file_type)))


async def get_file_path_impl(
    file_store: Optional[FileStore],
    file_id: str,
    artifact_format: Optional[str] = None,
) -> Optional[str]:
    """
    Get file path by ID, checking if file exists on disk.
    """
    metadata = await get_file_metadata_impl(file_store, file_id)
    if metadata and metadata.get("is_available", True):
        file_path = _resolve_metadata_file_path(metadata)
        if file_path:
            if artifact_format is None:
                return str(file_path)
            resolved = _resolve_job_artifact(file_id, file_path, artifact_format)
            if resolved:
                return str(resolved)

    disk_metadata = _read_upload_manifest(file_id)
    if disk_metadata and artifact_format is None:
        return disk_metadata.get("source_path") or disk_metadata.get("file_path")

    # SQLite fallback: asset row stores relative_path (absolute path under storage/uploads/<asset_id>/)
    clean_id = file_id.removeprefix("job-")
    if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", clean_id):
        workspace = _find_job_workspace(clean_id, file_id, metadata)
        if workspace:
            resolved = _artifact_path(workspace, artifact_format or "glb", clean_id)
            if resolved:
                return str(resolved)

    # Last resort: direct asset lookup from SQLite
    try:
        from core.scheduler.database_manager import DatabaseManager
        db = DatabaseManager()
        storage_base = get_storage_base_dir().resolve()

        asset = db.get_asset(clean_id)
        if asset and asset.relative_path and asset.workspace_id:
            try:
                candidate = resolve_workspace_asset_path(
                    asset.workspace_id, asset.relative_path,
                    asset_id=asset.asset_id, file_type=asset.file_type,
                )
                return str(candidate)
            except (OSError, RuntimeError, ValueError):
                pass

        op = db.get_operation(clean_id)
        if op:
            if op.result_json:
                try:
                    op_res = json.loads(op.result_json)
                    if isinstance(op_res, dict):
                        out_p = op_res.get("output_path")
                        if out_p and op.workspace_id:
                            try:
                                cand = resolve_workspace_asset_path(op.workspace_id, out_p)
                                return str(cand)
                            except (OSError, RuntimeError, ValueError):
                                pass
                        rel_p = op_res.get("relative_mesh_path")
                        if rel_p and op.workspace_id:
                            try:
                                cand = resolve_workspace_asset_path(op.workspace_id, rel_p)
                                return str(cand)
                            except (OSError, RuntimeError, ValueError):
                                pass
                        op_ast_id = op_res.get("asset_id")
                        if op_ast_id:
                            op_ast = db.get_asset(op_ast_id)
                            if op_ast and op_ast.relative_path and op_ast.workspace_id:
                                try:
                                    cand = resolve_workspace_asset_path(
                                        op_ast.workspace_id, op_ast.relative_path,
                                        asset_id=op_ast.asset_id, file_type=op_ast.file_type,
                                    )
                                    return str(cand)
                                except (OSError, RuntimeError, ValueError):
                                    pass
                except Exception:
                    pass
            if op.workspace_id:
                ws = db.get_workspace(op.workspace_id)
                if ws and ws.active_mesh_asset_id:
                    act_ast = db.get_asset(ws.active_mesh_asset_id)
                    if act_ast and act_ast.relative_path:
                        try:
                            cand = resolve_workspace_asset_path(
                                ws.workspace_id, act_ast.relative_path,
                                asset_id=act_ast.asset_id, file_type=act_ast.file_type,
                            )
                            return str(cand)
                        except (OSError, RuntimeError, ValueError):
                            pass

        ws = db.get_workspace(clean_id)
        if ws and ws.active_mesh_asset_id:
            act_ast = db.get_asset(ws.active_mesh_asset_id)
            if act_ast and act_ast.relative_path:
                try:
                    cand = resolve_workspace_asset_path(
                        ws.workspace_id, act_ast.relative_path,
                        asset_id=act_ast.asset_id, file_type=act_ast.file_type,
                    )
                    return str(cand)
                except (OSError, RuntimeError, ValueError):
                    pass
    except Exception:
        pass

    if artifact_format is not None:
        return None

    disk_metadata = disk_metadata or _read_upload_manifest(clean_id)
    return disk_metadata.get("file_path") if disk_metadata else None


_JOB_ARTIFACT_FORMATS = {
    "master", "glb", "gltf", "fbx", "obj", "stl", "ply", "quad_obj", "usdz",
    "lod0", "lod1", "lod2", "lod3", "textured", "rigged", "rigged_fbx", "derived", "collision",
    "thumbnail", "qa_report", "job_json", "asset_json", "physics_json",
    "texture_base_color", "texture_normal", "texture_ao", "texture_roughness",
    "texture_metallic", "texture_orm",
}


def _find_job_workspace(job_id: str, raw_id: str, metadata: Optional[Dict]) -> Optional[Path]:
    models_root = get_storage_base_dir().resolve()
    possible_roots = []
    if metadata:
        metadata_path = metadata.get("file_path")
        safe_path = _storage_path(metadata_path) if metadata_path else None
        if safe_path:
            for parent in safe_path.parents:
                manifest_files = (
                    parent / "metadata" / "job.json",
                    parent / "metadata" / "asset.json",
                    parent / "metadata" / "jobs" / f"{job_id}.json",
                    parent / "metadata" / "jobs" / f"{raw_id}.json",
                )
                if any(m.is_file() for m in manifest_files):
                    possible_roots.append(parent)
                    break

    # Canonical workspace mesh storage is keyed by workspace/job ID.
    # Accept only exact safe IDs and require any mesh artifact to exist.
    for identifier in (job_id, raw_id):
        if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", identifier):
            workspace_root = models_root / identifier
            if re.fullmatch(r"[a-zA-Z0-9_-]+", identifier):
                try:
                    mgr = get_workspace_storage_manager()
                    if mgr.find_artifact_in_workspace(identifier, "generate", ".glb"):
                        possible_roots.append(workspace_root)
                    elif mgr.find_artifact_in_workspace(identifier, "generate", ".obj"):
                        possible_roots.append(workspace_root)
                except Exception:
                    pass

    meshes_root = models_root / "meshes"
    if not meshes_root.is_symlink() and meshes_root.resolve() == meshes_root and meshes_root.is_dir():
        for child in meshes_root.iterdir():
            if child.is_symlink():
                continue
            if child.is_dir() and any(
                child.name == identifier or child.name.endswith(f"_{identifier}")
                for identifier in (job_id, raw_id)
            ):
                possible_roots.append(child)

    matching_roots = []
    for root in possible_roots:
        try:
            raw_root = Path(root)
            relative_root = raw_root.relative_to(models_root)
            current = models_root
            for part in relative_root.parts:
                current = current / part
                if current.is_symlink():
                    raise ValueError("Job workspace path contains a symlink")
            resolved_root = raw_root.resolve(strict=True)
            if resolved_root != raw_root:
                raise ValueError("Job workspace path is not canonical")
            resolved_root.relative_to(models_root)
            if any(
                _storage_path(resolved_root / "metadata" / "jobs" / f"{id_val}.json") is not None
                for id_val in (job_id, raw_id)
            ):
                matching_roots.append(resolved_root)
                continue
            try:
                mgr = get_workspace_storage_manager()
                if mgr.find_artifact_in_workspace(resolved_root.name, "generate", ".glb"):
                    matching_roots.append(resolved_root)
                    continue
            except Exception:
                pass
            manifest_file = _storage_path(resolved_root / "metadata" / "job.json")
            if manifest_file is not None:
                manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
                if isinstance(manifest, dict) and (
                    manifest.get("job_id") == job_id
                    or manifest.get("job_id") == raw_id
                ):
                    matching_roots.append(resolved_root)
                    continue
            asset_manifest = _storage_path(resolved_root / "metadata" / "asset.json")
            if asset_manifest is not None:
                manifest = json.loads(asset_manifest.read_text(encoding="utf-8"))
                if isinstance(manifest, dict) and (
                    manifest.get("asset_id") == job_id
                    or manifest.get("asset_id") == raw_id
                    or manifest.get("file_id") == job_id
                    or manifest.get("file_id") == raw_id
                    or manifest.get("job_id") == job_id
                    or manifest.get("job_id") == raw_id
                ):
                    matching_roots.append(resolved_root)
                    continue
        except (OSError, RuntimeError, TypeError, ValueError, json.JSONDecodeError):
            continue
    return matching_roots[0] if len(set(matching_roots)) == 1 else None


def _artifact_path(workspace: Path, artifact_format: str, job_id: str) -> Optional[Path]:
    selector = (artifact_format or "").strip().lower()
    if selector not in _JOB_ARTIFACT_FORMATS:
        return None

    # Check job-specific manifest first
    job_manifest_path = workspace / "metadata" / "jobs" / f"{job_id}.json"
    if not job_manifest_path.is_file():
        job_manifest_path = workspace / "metadata" / "job.json"

    if job_manifest_path.is_file():
        try:
            manifest_data = json.loads(job_manifest_path.read_text(encoding="utf-8"))
            declared = manifest_data.get("artifacts") or {}
            if selector in declared:
                resolved = resolve_declared_artifact(workspace, declared, selector)
                if resolved:
                    return resolved
            if selector == "fbx" and "rigged_fbx" in declared:
                resolved = resolve_declared_artifact(workspace, declared, "rigged_fbx")
                if resolved:
                    return resolved
            if selector in {"fbx", "rigged_fbx"} and "fbx" in declared:
                resolved = resolve_declared_artifact(workspace, declared, "fbx")
                if resolved:
                    return resolved
            if selector in {"glb", "rigged"} and "rigged" in declared:
                resolved = resolve_declared_artifact(workspace, declared, "rigged")
                if resolved:
                    return resolved
            if selector == "master":
                try:
                    mgr = get_workspace_storage_manager()
                    cand = mgr.find_artifact_in_workspace(workspace.name, "generate", ".glb")
                    if cand:
                        safe = _storage_path(cand)
                        if safe:
                            return safe
                except Exception:
                    pass
        except (OSError, json.JSONDecodeError):
            pass

    try:
        manifest = json.loads((workspace / "metadata" / "job.json").read_text(encoding="utf-8"))
        asset_name = manifest.get("asset_id")
    except (OSError, json.JSONDecodeError):
        asset_name = None

    # Fallback: smart directory-agnostic + format-agnostic search.
    # Search every known output subdirectory for any file matching the
    # workspace name or asset name with a compatible mesh extension.
    output_subdirs = [
        "mesh",
        "texture/pbr",
        "segmentation",
        "retopology",
        "uv",
        "rigging",
        "animation",
    ]

    # Extensions accepted for this selector; None means any mesh format.
    selector_exts: Optional[set[str]] = None
    if selector in {"glb", "gltf"}:
        selector_exts = {".glb", ".gltf"}
    elif selector == "fbx":
        selector_exts = {".fbx"}
    elif selector == "obj":
        selector_exts = {".obj"}
    elif selector == "stl":
        selector_exts = {".stl"}
    elif selector == "ply":
        selector_exts = {".ply"}
    elif selector == "usdz":
        selector_exts = {".usdz"}
    elif selector == "master":
        selector_exts = {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz"}
    elif selector == "derived":
        return None
    elif selector == "textured":
        selector_exts = {".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz"}

    stems = [s for s in {asset_name, workspace.name} if s]
    best_match: Optional[Path] = None
    for subdir in output_subdirs:
        subdir_path = workspace / subdir
        if not subdir_path.is_dir():
            continue
        for stem in stems:
            for pattern in (f"{stem}*.*", f"*{stem}*.*"):
                for candidate in subdir_path.glob(pattern):
                    if not candidate.is_file():
                        continue
                    if selector_exts is not None and candidate.suffix.lower() not in selector_exts:
                        continue
                    # Prefer exact-stem matches (workspace_id.ext) over versioned ones.
                    score = 0
                    if candidate.stem == stem:
                        score += 2
                    if candidate.stem.startswith(stem + "_"):
                        score += 1
                    if best_match is None or score > getattr(best_match, "_score", -1):
                        candidate._score = score  # type: ignore[attr-defined]
                        best_match = candidate
    if best_match is not None:
        safe = _storage_path(best_match)
        if safe:
            return safe
    return None


def _resolve_job_artifact(job_id: str, file_path: Path, artifact_format: str) -> Optional[Path]:
    clean_id = job_id.removeprefix("job-")
    workspace = _find_job_workspace(clean_id, job_id, {"file_path": str(file_path)})
    if workspace:
        return _artifact_path(workspace, artifact_format, clean_id)

    selector = (artifact_format or "").strip().lower()
    expected_suffix = {"glb": ".glb", "gltf": ".gltf", "fbx": ".fbx", "obj": ".obj", "stl": ".stl", "ply": ".ply", "usdz": ".usdz"}.get(selector)
    models_root = get_storage_base_dir().resolve()
    if expected_suffix and file_path.suffix.lower() == expected_suffix:
        try:
            file_path.relative_to(models_root)
            return file_path
        except ValueError:
            pass
    return None


# ============================================================================
# File Upload Logic
# ============================================================================

# Removed legacy thumbnail directory handling – thumbnails are stored alongside mesh files.
# _THUMBNAIL_DIR = UPLOAD_BASE_DIR / "thumbnails"



def _generate_thumbnail_for_mesh(file_path: str, file_id: str) -> Optional[str]:
    """Generate a thumbnail PNG for a mesh file. Returns thumbnail path or None on failure."""
    try:
        thumbnail_path = Path(file_path).parent / "thumbnail.png"
        success = generate_mesh_thumbnail(file_path, str(thumbnail_path))
        if success and thumbnail_path.exists():
            return str(thumbnail_path)
    except Exception as exc:
        logger.warning(f"Thumbnail generation failed for {file_id}: {exc}")
    return None


async def upload_file_with_validation(
    file: UploadFile,
    file_type: str,
    allowed_extensions: List[str],
    file_store: Optional[FileStore],
    max_size_mb: int = 100,
) -> Dict:
    """Upload file with validation and return metadata"""

    # Validate file type
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename is required")

    if not validate_file_type(file.filename, allowed_extensions):
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type. Allowed extensions: {allowed_extensions}",
        )

    # Mesh assets live in an immutable per-upload workspace. Other uploads retain
    # the legacy UUID directory layout for compatibility.
    file_id = generate_file_id()
    workspace = None
    if file_type == "mesh":
        workspace = get_storage_base_dir() / f"upload_{file_id}"
        upload_dir = workspace / "mesh"
    else:
        upload_dir = UPLOAD_BASE_DIR / file_type / file_id[:2]
    file_path = None
    registered = False
    try:
        upload_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{Path(file.filename).stem}{Path(file.filename).suffix or '.glb'}" if file_type == "mesh" else f"upload_{file_id}{Path(file.filename).suffix}"
        file_path = upload_dir / filename

        max_size_bytes = max_size_mb * 1024 * 1024
        total_bytes = 0
        digest = hashlib.sha256()
        async with aiofiles.open(file_path, "wb") as handle:
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > max_size_bytes:
                    raise FileUploadError(
                        file.filename,
                        f"File size exceeds limit ({max_size_bytes} bytes / {max_size_mb} MiB)",
                    )
                digest.update(chunk)
                await handle.write(chunk)
        file_size_mb = total_bytes / (1024 * 1024)

        # Validate content if requested
        validation_info = {}
        if file.filename:
            file_type_detected = get_file_type_from_extension(file.filename)
            if file_type_detected == "image":
                validation_info = validate_image_file(str(file_path), optimize_large=False)
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        file.filename or "unknown",
                        validation_info.get("error", "Invalid image file"),
                    )
            elif file_type_detected == "mesh":
                validation_info = await anyio.to_thread.run_sync(
                    validate_mesh_file,
                    str(file_path),
                    limiter=_MESH_VALIDATION_LIMITER,
                )
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        file.filename or "unknown",
                        validation_info.get("error", "Invalid mesh file"),
                    )

        file_info = {
            "file_path": str(file_path),
            "original_filename": file.filename or "unknown",
            "saved_filename": filename,
            "file_size_mb": file_size_mb,
            "content_type": file.content_type or "application/octet-stream",
            "file_type": file_type,
            "validation_info": validation_info,
            "file_size_bytes": total_bytes,
            "sha256": digest.hexdigest(),
            "original_format": Path(file.filename).suffix,
            "upload_time": datetime.now().isoformat(),
            "durable": True,
        }

        if not await store_file_metadata_impl(file_store, file_id, file_info):
            raise HTTPException(status_code=503, detail="File metadata could not be registered")
        registered = True

        logger.info(f"Uploaded {file_type} file {file_id}: {file.filename}")

        mesh_stats = None
        if file_type == "mesh" and validation_info:
            mesh_stats = {
                "vertex_count": validation_info.get("vertex_count", 0),
                "polygon_count": validation_info.get("face_count", 0),
                "is_watertight": validation_info.get("is_watertight", False),
            }

        return {
            "file_id": file_id,
            "file_path": str(file_path),
            "filename": file.filename,
            "file_type": file_type,
            "file_size_mb": file_info["file_size_mb"],
            "upload_time": datetime.now(),
            "expires_at": None,
            "url": f"/api/v1/file-upload/download/{file_id}",
            "mesh_stats": mesh_stats,
        }
    except HTTPException:
        raise
    except FileUploadError as e:
        logger.error(f"Failed to upload {file_type} file {file.filename}: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))

    except Exception as e:
        logger.error(f"Failed to upload {file_type} file {file.filename}: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to upload file: {str(e)}")
    finally:
        if not registered:
            if file_store is not None:
                try:
                    await file_store.delete_file_metadata(file_id)
                except Exception:
                    logger.warning("Failed to remove partial metadata for upload %s", file_id)
            if file_path:
                file_path.unlink(missing_ok=True)
            if workspace:
                for directory in (workspace / "metadata", workspace):
                    try:
                        directory.rmdir()
                    except OSError:
                        pass


# ============================================================================
# API Endpoints
# ============================================================================


def _direct_upload_ticket_dir() -> Path:
    storage_root = get_storage_base_dir().resolve()
    directory = storage_root / ".mcp_upload_tickets"
    if directory.is_symlink():
        raise ValueError("Direct-upload ticket directory cannot be a symlink")
    directory.mkdir(parents=True, exist_ok=True)
    if directory.resolve() != directory or not directory.is_relative_to(storage_root):
        raise ValueError("Direct-upload ticket directory is not canonical")
    try:
        directory.chmod(0o700)
    except OSError:
        logger.warning("Could not restrict direct-upload ticket directory permissions")
    stale_before = datetime.now().timestamp() - 600
    for stale in directory.iterdir():
        if stale.suffix not in {".json", ".claimed"}:
            continue
        try:
            if stale.stat().st_mtime < stale_before:
                stale.unlink(missing_ok=True)
        except OSError:
            logger.debug("Could not prune an expired direct-upload ticket record")
    return directory


@router.post("/direct-ticket")
async def create_direct_upload_ticket(
    payload: DirectUploadTicketRequest,
    _: bool = Depends(verify_api_key),
):
    """Issue a short-lived, single-use token for a direct HTTPS upload."""
    filename = payload.filename
    if (
        Path(filename).name != filename
        or "/" in filename
        or "\\" in filename
        or any(ord(char) < 32 or ord(char) == 127 for char in filename)
    ):
        raise HTTPException(status_code=400, detail="filename must be a plain filename")

    if payload.file_type == "image":
        allowed_extensions = SUPPORTED_IMAGE_FORMATS
        max_size_bytes = MAX_IMAGE_UPLOAD_SIZE_MB * 1024 * 1024
        limit_label = f"{MAX_IMAGE_UPLOAD_SIZE_MB} MiB image"
    elif payload.file_type == "mesh":
        allowed_extensions = SUPPORTED_MESH_FORMATS
        max_size_bytes = MAX_MESH_UPLOAD_SIZE_MB * 1024 * 1024
        limit_label = f"{MAX_MESH_UPLOAD_SIZE_MB} MiB mesh"
    else:
        raise HTTPException(status_code=400, detail="file_type must be image or mesh")

    if Path(filename).suffix.lower() not in allowed_extensions:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Unsupported {payload.file_type} format. "
                f"Allowed extensions: {allowed_extensions}"
            ),
        )
    if payload.file_size_bytes > max_size_bytes:
        action = (
            "Compress the image or reduce its resolution"
            if payload.file_type == "image"
            else "Compress the mesh or reduce its geometry"
        )
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds the backend limit of {limit_label}. {action} and try again.",
        )
    if payload.workspace_id is not None and not re.fullmatch(
        r"[A-Za-z0-9_-]{1,128}", payload.workspace_id
    ):
        raise HTTPException(status_code=400, detail="workspace_id has an invalid format")

    ticket_id = uuid.uuid4().hex
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now() + timedelta(minutes=5)
    record = {
        "ticket_id": ticket_id,
        "token_sha256": hashlib.sha256(token.encode("utf-8")).hexdigest(),
        "filename": filename,
        "file_type": payload.file_type,
        "file_size_bytes": payload.file_size_bytes,
        "workspace_id": payload.workspace_id,
        "expires_at": expires_at.timestamp(),
    }
    ticket_path = _direct_upload_ticket_dir() / f"{ticket_id}.json"
    descriptor = os.open(ticket_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(record, handle, separators=(",", ":"))
        handle.flush()
        os.fsync(handle.fileno())

    return {
        "upload_path": f"/api/v1/file-upload/direct/{ticket_id}",
        "upload_token": token,
        "expires_at": expires_at.isoformat(),
        "file_size_bytes": payload.file_size_bytes,
    }


@router.put("/direct/{ticket_id}")
async def upload_direct_file(ticket_id: str, request: Request):
    """Stream a single-use ticket body through the canonical image or mesh upload handler."""
    if not re.fullmatch(r"[0-9a-f]{32}", ticket_id):
        raise HTTPException(status_code=404, detail="Upload ticket not found")

    authorization = request.headers.get("authorization", "")
    parts = authorization.split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(status_code=401, detail="A valid upload ticket is required")

    ticket_path = _direct_upload_ticket_dir() / f"{ticket_id}.json"
    try:
        record = json.loads(ticket_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Upload ticket not found") from None

    supplied_hash = hashlib.sha256(parts[1].encode("utf-8")).hexdigest()
    if not secrets.compare_digest(supplied_hash, str(record.get("token_sha256", ""))):
        raise HTTPException(status_code=401, detail="Invalid upload ticket")
    if (
        record.get("ticket_id") != ticket_id
        or float(record.get("expires_at", 0)) < datetime.now().timestamp()
    ):
        ticket_path.unlink(missing_ok=True)
        raise HTTPException(status_code=410, detail="Upload ticket expired")

    claim_path = ticket_path.with_suffix(".claimed")
    try:
        descriptor = os.open(claim_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(descriptor)
    except FileExistsError:
        raise HTTPException(status_code=409, detail="Upload ticket is already in use") from None

    upload_file = None
    spool = tempfile.SpooledTemporaryFile(
        max_size=1024 * 1024,
        mode="w+b",
        dir=get_storage_base_dir(),
    )
    try:
        expected_size = int(record["file_size_bytes"])
        content_length = request.headers.get("content-length")
        if (
            content_length is None
            or not content_length.isdecimal()
            or int(content_length) != expected_size
        ):
            raise HTTPException(
                status_code=400,
                detail="Content-Length does not match the authorized file size",
            )

        total_bytes = 0
        async for chunk in request.stream():
            if not chunk:
                continue
            total_bytes += len(chunk)
            if total_bytes > expected_size:
                raise HTTPException(
                    status_code=413,
                    detail="Uploaded bytes exceed the authorized file size",
                )
            await anyio.to_thread.run_sync(spool.write, chunk)

        if total_bytes != expected_size:
            raise HTTPException(
                status_code=400,
                detail="Uploaded bytes do not match the authorized file size",
            )

        spool.seek(0)
        upload_file = UploadFile(filename=record["filename"], file=spool, size=total_bytes)
        file_store = await get_file_store(request)
        if record["file_type"] == "image":
            return await upload_image(
                file=upload_file,
                workspace_id=record.get("workspace_id"),
                file_store=file_store,
                _=True,
            )
        return await upload_mesh(
            file=upload_file,
            file_store=file_store,
            workspace_id=record.get("workspace_id"),
            asset_id=None,
            background_tasks=None,
            _=True,
        )
    finally:
        if upload_file is not None:
            await upload_file.close()
        else:
            spool.close()
        ticket_path.unlink(missing_ok=True)
        claim_path.unlink(missing_ok=True)


@router.post("/image", response_model=FileUploadResponse)
async def upload_image(
    file: UploadFile = File(..., description="Image file to upload"),
    workspace_id: Optional[str] = Form(None, description="Target workspace ID (optional)"),
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """
    Upload an image file.

    Saves a durable source under backend/storage/uploads/<asset_id>/source_image.<ext>.
    The Asset row binds that source to its owning workspace; the path resolver
    permits only this exact asset's upload directory. Returns workspace_id,
    asset_id, and backward-compatible file_id.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename required")

    allowed_extensions = SUPPORTED_IMAGE_FORMATS
    file_ext = Path(file.filename).suffix.lower()
    if file_ext not in allowed_extensions:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type. Allowed extensions: {allowed_extensions}",
        )

    stem = Path(file.filename).stem or "image"
    ws_manager = get_workspace_storage_manager()
    # MCP-24: allow targeting an existing workspace; otherwise mint a new one
    if workspace_id:
        safe_ws_id = workspace_id
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", safe_ws_id):
            raise HTTPException(status_code=400, detail="Invalid workspace identifier")
        workspace_id = safe_ws_id
        # Ensure storage tree exists for the target workspace
        ws_manager.create_workspace_tree(workspace_id)
    else:
        workspace_id = ws_manager.mint_workspace_id(stem)
    asset_id = generate_asset_id()

    # Keep the durable source in its asset-scoped upload directory.
    # The Asset row binds it to workspace_id; generation resolves it by asset_id.
    storage_root = get_storage_base_dir().resolve()
    uploads_root = storage_root / "uploads"
    if uploads_root.is_symlink():
        raise HTTPException(status_code=500, detail="Upload storage path is unsafe")
    uploads_root.mkdir(parents=True, exist_ok=True)
    upload_dir = uploads_root / asset_id
    if upload_dir.is_symlink():
        raise HTTPException(status_code=500, detail="Upload destination is unsafe")
    upload_dir.mkdir(parents=True, exist_ok=True)
    if upload_dir.resolve() != upload_dir:
        raise HTTPException(status_code=500, detail="Upload destination is not canonical")
    target_path = upload_dir / f"source_image{file_ext}"

    max_size_bytes = MAX_IMAGE_UPLOAD_SIZE_MB * 1024 * 1024
    total_bytes = 0
    digest = hashlib.sha256()

    staging_path = upload_dir / f".staging_{uuid.uuid4().hex}{file_ext}"
    target_published = False
    asset_registered = False
    db = None

    def cleanup_failed_upload() -> None:
        staging_path.unlink(missing_ok=True)
        if not target_published or asset_registered:
            return
        try:
            persisted_asset = db.get_asset(asset_id) if db is not None else None
        except Exception as cleanup_error:
            logger.error(
                "Could not verify failed image upload cleanup for asset %s: %s",
                asset_id,
                cleanup_error,
                exc_info=True,
            )
            return
        if persisted_asset is None:
            target_path.unlink(missing_ok=True)

    try:
        async with aiofiles.open(staging_path, "wb") as handle:
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > max_size_bytes:
                    raise FileUploadError(
                        file.filename,
                        f"File size exceeds limit ({max_size_bytes} bytes / {MAX_IMAGE_UPLOAD_SIZE_MB} MiB)",
                    )
                digest.update(chunk)
                await handle.write(chunk)

        # Validate image
        validation_info = validate_image_file(str(staging_path), optimize_large=False)
        if not validation_info.get("valid", False):
            raise FileUploadError(
                file.filename,
                validation_info.get("error", "Invalid image file"),
            )

        # Atomic move to the durable asset-scoped source path.
        staging_path.replace(target_path)
        target_published = True

        file_size_mb = total_bytes / (1024 * 1024)
        sha256 = digest.hexdigest()

        db = DatabaseManager()
        existing_workspace = db.get_workspace(workspace_id)
        workspace_created = existing_workspace is None
        try:
            # Serialize workspace creation with delete/operation submission.
            with ProcessFileLock():
                db.create_workspace(
                    workspace_id=workspace_id,
                    name=existing_workspace.name if existing_workspace else stem,
                    source_asset_id=asset_id,
                    active_mesh_asset_id=(
                        existing_workspace.active_mesh_asset_id
                        if existing_workspace
                        else asset_id
                    ),
                )
                db.add_asset(
                    asset_id=asset_id,
                    workspace_id=workspace_id,
                    file_type="image",
                    relative_path=str(target_path),  # durable path; resolver validates asset-scoped uploads
                    original_filename=file.filename,
                    byte_size=total_bytes,
                    sha256=sha256,
                )
                asset_registered = True
        except Exception:
            try:
                if db.get_asset(asset_id) is not None:
                    db.clear_workspace_asset_references(asset_id)
                    db.delete_asset(asset_id)
                if workspace_created:
                    with db.get_session() as session:
                        workspace = session.query(WorkspaceModel).filter_by(
                            workspace_id=workspace_id
                        ).first()
                        has_assets = session.query(AssetModel).filter_by(
                            workspace_id=workspace_id
                        ).first()
                        has_operations = session.query(OperationModel).filter_by(
                            workspace_id=workspace_id
                        ).first()
                        if workspace is not None and has_assets is None and has_operations is None:
                            session.delete(workspace)
                            session.commit()
            except Exception as cleanup_error:
                logger.error(
                    "Failed to roll back image upload records for %s: %s",
                    asset_id,
                    cleanup_error,
                    exc_info=True,
                )
            raise

        # Register in file_store and manifest for backward compatibility
        file_info = {
            "file_path": str(target_path),
            "original_filename": file.filename,
            "saved_filename": f"source_image{file_ext}",
            "file_size_mb": file_size_mb,
            "content_type": file.content_type or "image/png",
            "file_type": "image",
            "file_size_bytes": total_bytes,
            "sha256": sha256,
            "original_format": file_ext,
            "upload_time": datetime.now().isoformat(),
            "durable": True,
            "workspace_id": workspace_id,
            "asset_id": asset_id,
        }
        if file_store is not None:
            try:
                metadata_stored = await store_file_metadata_impl(file_store, asset_id, file_info)
                if not metadata_stored:
                    logger.warning(
                        "Redis metadata cache unavailable for image asset %s; SQLite remains authoritative",
                        asset_id,
                    )
            except Exception as metadata_error:
                logger.warning(
                    "Redis metadata cache failed for image asset %s; SQLite remains authoritative: %s",
                    asset_id,
                    metadata_error,
                )

        return {
            "file_id": asset_id,
            "workspace_id": workspace_id,
            "asset_id": asset_id,
            "filename": file.filename,
            "file_type": "image",
            "file_size_mb": file_size_mb,
            "upload_time": datetime.now(),
            "expires_at": None,
            "url": f"/api/v1/file-upload/download/{asset_id}",
        }

    except HTTPException:
        cleanup_failed_upload()
        raise
    except FileUploadError as e:
        cleanup_failed_upload()
        logger.error(f"Failed to upload image file {file.filename}: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        cleanup_failed_upload()
        logger.error(f"Failed to upload image file {file.filename}: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to upload file: {str(e)}")


def _replace_workspace_mesh_asset(
    db: DatabaseManager,
    storage_manager: WorkspaceStorageManager,
    workspace_id: str,
    asset_id: str,
    temp_mesh_path: Path,
    temp_thumbnail_path: Optional[Path],
    byte_size: int,
    sha256: str,
) -> Dict:
    """Replace one retained workspace mesh in place without creating a new asset/version."""
    storage_manager.assert_safe_id(workspace_id)
    storage_manager.assert_safe_id(asset_id)
    workspace_dir = storage_manager.get_workspace_dir(workspace_id).resolve()
    if Path(temp_mesh_path).suffix.lower() != ".glb":
        raise ValueError("The orientation editor must provide a binary .glb mesh")

    old_mesh_path = old_thumbnail_path = new_mesh_path = new_thumbnail_path = None
    backup_mesh_path = backup_thumbnail_path = staging_mesh_path = staging_thumbnail_path = None

    with ProcessFileLock(lock_path=storage_manager.storage_root / ".worker_claim.lock"):
        with db.get_session() as session:
            workspace = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
            asset = session.query(AssetModel).filter_by(asset_id=asset_id, workspace_id=workspace_id).first()
            if not workspace or not asset:
                raise ValueError("Workspace mesh was not found in this workspace")
            if workspace.status != "active":
                raise ValueError("Cannot orient a deleted or inactive workspace")
            if asset.file_type != "mesh" or not asset.is_retained or asset.status != "available":
                raise ValueError("Only retained, available workspace meshes can be oriented")

            active_operations = session.query(OperationModel).filter(
                OperationModel.workspace_id == workspace_id,
                OperationModel.execution_status.in_(("queued", "processing")),
            ).count()
            if active_operations:
                raise ValueError("Wait for the running workspace operation to finish before orienting its mesh")

            old_mesh_path = (workspace_dir / asset.relative_path).resolve()
            if not old_mesh_path.is_relative_to(workspace_dir) or not old_mesh_path.is_file():
                raise FileNotFoundError("The selected workspace mesh is missing or outside its workspace")

            new_mesh_path = old_mesh_path if old_mesh_path.suffix.lower() == ".glb" else old_mesh_path.with_suffix(".glb")
            if new_mesh_path != old_mesh_path and new_mesh_path.exists():
                raise FileExistsError("A GLB mesh already exists at the replacement path")

            if asset.thumbnail_path:
                old_thumbnail_path = (workspace_dir / asset.thumbnail_path).resolve()
                if not old_thumbnail_path.is_relative_to(workspace_dir):
                    raise ValueError("The mesh thumbnail path is outside its workspace")
            has_new_thumbnail = bool(temp_thumbnail_path and Path(temp_thumbnail_path).is_file())
            new_thumbnail_path = (
                old_thumbnail_path if has_new_thumbnail and old_thumbnail_path
                else (
                    new_mesh_path.with_name(f"{new_mesh_path.stem}_thumbnail.png")
                    if has_new_thumbnail else old_thumbnail_path
                )
            )
            if (
                has_new_thumbnail
                and new_thumbnail_path
                and new_thumbnail_path != old_thumbnail_path
                and new_thumbnail_path.exists()
            ):
                raise FileExistsError("A thumbnail already exists at the replacement path")

            token = uuid.uuid4().hex
            staging_mesh_path = new_mesh_path.with_name(f".orientation_{token}.glb")
            backup_mesh_path = old_mesh_path.with_name(f".orientation_backup_{token}.glb") if new_mesh_path == old_mesh_path else None
            if new_thumbnail_path:
                staging_thumbnail_path = new_thumbnail_path.with_name(f".orientation_{token}.png")
                if new_thumbnail_path == old_thumbnail_path and old_thumbnail_path and old_thumbnail_path.exists():
                    backup_thumbnail_path = old_thumbnail_path.with_name(f".orientation_backup_{token}.png")

            try:
                shutil.copy2(temp_mesh_path, staging_mesh_path)
                if backup_mesh_path:
                    shutil.copy2(old_mesh_path, backup_mesh_path)
                if backup_thumbnail_path and old_thumbnail_path:
                    shutil.copy2(old_thumbnail_path, backup_thumbnail_path)

                os.replace(staging_mesh_path, new_mesh_path)
                if new_thumbnail_path and temp_thumbnail_path:
                    shutil.copy2(temp_thumbnail_path, staging_thumbnail_path)
                    os.replace(staging_thumbnail_path, new_thumbnail_path)

                asset.relative_path = str(new_mesh_path.relative_to(workspace_dir))
                asset.original_filename = f"{Path(asset.original_filename or new_mesh_path.name).stem}.glb"
                asset.byte_size = int(byte_size)
                asset.sha256 = sha256
                asset.thumbnail_path = str(new_thumbnail_path.relative_to(workspace_dir)) if new_thumbnail_path else None
                asset.status = "available"
                workspace.active_mesh_asset_id = asset_id
                workspace.updated_at = datetime.utcnow()
                session.flush()
                asset_data = asset.to_dict()
                session.commit()
            except Exception:
                session.rollback()
                if backup_mesh_path and backup_mesh_path.exists():
                    os.replace(backup_mesh_path, old_mesh_path)
                elif new_mesh_path != old_mesh_path:
                    new_mesh_path.unlink(missing_ok=True)
                if backup_thumbnail_path and old_thumbnail_path and backup_thumbnail_path.exists():
                    os.replace(backup_thumbnail_path, old_thumbnail_path)
                elif new_thumbnail_path and new_thumbnail_path != old_thumbnail_path:
                    new_thumbnail_path.unlink(missing_ok=True)
                raise
            finally:
                for temporary_path in (staging_mesh_path, staging_thumbnail_path, backup_mesh_path, backup_thumbnail_path):
                    if temporary_path:
                        temporary_path.unlink(missing_ok=True)

        if old_mesh_path and new_mesh_path and old_mesh_path != new_mesh_path:
            try:
                old_mesh_path.unlink(missing_ok=True)
            except OSError as cleanup_error:
                logger.warning("Could not remove replaced source mesh %s: %s", old_mesh_path, cleanup_error)
        if old_thumbnail_path and old_thumbnail_path != new_thumbnail_path:
            try:
                old_thumbnail_path.unlink(missing_ok=True)
            except OSError as cleanup_error:
                logger.warning("Could not remove replaced mesh thumbnail %s: %s", old_thumbnail_path, cleanup_error)
        try:
            storage_manager.build_manifest_projection(workspace_id, db)
        except Exception as exc:
            logger.warning("Could not refresh workspace manifest after mesh orientation: %s", exc)

    return {
        "success": True, "workspace_id": workspace_id, "asset_id": asset_id,
        "asset": asset_data, "mesh_path": str(new_mesh_path),
        "thumbnail_path": str(new_thumbnail_path) if new_thumbnail_path else None,
    }


@router.post("/mesh", response_model=FileUploadResponse)
async def upload_mesh(
    file: UploadFile = File(..., description="Mesh file to upload"),
    file_store: Optional[FileStore] = Depends(get_file_store),
    workspace_id: Optional[str] = Form(None, description="Existing workspace to update in place"),
    asset_id: Optional[str] = Form(None, description="Existing mesh asset to replace in place"),
    background_tasks: BackgroundTasks = None,
    _: bool = Depends(verify_api_key),
):
    """
    Upload a mesh file.

    Standalone upload creates independent workspace,
    saves to backend/storage/<workspace_id>/mesh/source_mesh.<ext>,
    sets active_mesh_asset_id, generates thumbnail, and returns workspace_id, asset_id, thumbnail_url.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename required")

    allowed_extensions = SUPPORTED_MESH_FORMATS
    file_ext = Path(file.filename).suffix.lower()
    if file_ext not in allowed_extensions:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type. Allowed extensions: {allowed_extensions}",
        )

    if asset_id and not workspace_id:
        raise HTTPException(status_code=400, detail="asset_id requires workspace_id")

    # Existing-workspace orientation save: replace the same retained mesh asset.
    # Normal uploads omit both fields and continue through the unchanged new-workspace flow below.
    if workspace_id and asset_id:
        if file_ext != ".glb":
            raise HTTPException(status_code=400, detail="Workspace orientation saves must be binary .glb files")

        ws_manager = get_workspace_storage_manager()
        workspace_dir = ws_manager.get_workspace_dir(workspace_id)
        if not workspace_dir.is_dir():
            raise HTTPException(status_code=404, detail="Workspace not found")
        upload_token = uuid.uuid4().hex
        temp_mesh_path = workspace_dir / f".orientation_upload_{upload_token}.glb"
        temp_thumbnail_path = workspace_dir / f".orientation_upload_{upload_token}.png"
        total_bytes = 0
        digest = hashlib.sha256()
        max_size_bytes = MAX_MESH_UPLOAD_SIZE_MB * 1024 * 1024
        try:
            async with aiofiles.open(temp_mesh_path, "wb") as handle:
                while chunk := await file.read(1024 * 1024):
                    total_bytes += len(chunk)
                    if total_bytes > max_size_bytes:
                        raise HTTPException(status_code=413, detail="File size exceeds the 200 MiB mesh limit")
                    digest.update(chunk)
                    await handle.write(chunk)
            if total_bytes == 0:
                raise HTTPException(status_code=400, detail="Mesh file is empty")

            validation_info = await anyio.to_thread.run_sync(
                validate_mesh_file, str(temp_mesh_path), limiter=_MESH_VALIDATION_LIMITER
            )
            if not validation_info.get("valid", False):
                raise HTTPException(status_code=400, detail=validation_info.get("error", "Invalid oriented mesh"))

            try:
                has_thumbnail = await anyio.to_thread.run_sync(
                    generate_mesh_thumbnail, str(temp_mesh_path), str(temp_thumbnail_path)
                )
            except Exception as thumbnail_error:
                logger.warning("Could not regenerate orientation thumbnail: %s", thumbnail_error)
                has_thumbnail = False

            result = _replace_workspace_mesh_asset(
                db=DatabaseManager(), storage_manager=ws_manager,
                workspace_id=workspace_id, asset_id=asset_id,
                temp_mesh_path=temp_mesh_path,
                temp_thumbnail_path=temp_thumbnail_path if has_thumbnail and temp_thumbnail_path.is_file() else None,
                byte_size=total_bytes, sha256=digest.hexdigest(),
            )
            filename = result["asset"]["original_filename"]
            file_size_mb = total_bytes / (1024 * 1024)
            file_info = {
                "file_path": result["mesh_path"], "original_filename": filename,
                "saved_filename": Path(result["mesh_path"]).name,
                "file_size_mb": file_size_mb, "content_type": "model/gltf-binary",
                "file_type": "mesh", "file_size_bytes": total_bytes,
                "sha256": digest.hexdigest(), "original_format": ".glb",
                "upload_time": datetime.now().isoformat(), "durable": True,
                "workspace_id": workspace_id, "asset_id": asset_id,
            }
            if file_store is not None:
                try:
                    await store_file_metadata_impl(file_store, asset_id, file_info)
                except Exception as store_error:
                    # The workspace DB and verified file are authoritative; legacy cache failure
                    # must not turn a committed replacement into a false SAVE_FAILED response.
                    logger.warning("Could not refresh legacy file-store metadata for %s: %s", asset_id, store_error)

            return {
                "file_id": asset_id, "workspace_id": workspace_id, "asset_id": asset_id,
                "filename": filename, "file_type": "mesh", "file_size_mb": file_size_mb,
                "upload_time": datetime.now(), "expires_at": None,
                "url": f"/api/v1/system/jobs/{asset_id}/download",
                "thumbnail_url": f"/api/v1/system/jobs/{asset_id}/thumbnail" if result["thumbnail_path"] else None,
                "mesh_stats": {
                    "vertex_count": validation_info.get("vertex_count", 0),
                    "polygon_count": validation_info.get("face_count", 0),
                    "is_watertight": validation_info.get("is_watertight", False),
                },
            }
        except HTTPException:
            raise
        except (ValueError, FileExistsError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:
            logger.error("Failed to replace workspace mesh %s: %s", asset_id, exc, exc_info=True)
            raise HTTPException(status_code=500, detail="Failed to save mesh orientation") from exc
        finally:
            await file.close()
            temp_mesh_path.unlink(missing_ok=True)
            temp_thumbnail_path.unlink(missing_ok=True)

    stem = Path(file.filename).stem or "mesh"
    ws_manager = get_workspace_storage_manager()
    attach_to_workspace = bool(workspace_id)
    asset_id = generate_asset_id()

    if attach_to_workspace:
        db = DatabaseManager()
        workspace = db.get_workspace(workspace_id)
        if not workspace or workspace.status == "deleted":
            raise HTTPException(status_code=404, detail="Workspace not found")
        ws_dir = ws_manager.get_workspace_dir(workspace_id)
        if not ws_dir.is_dir():
            raise HTTPException(status_code=404, detail="Workspace storage not found")
        mesh_dir = ws_manager.resolve_workspace_path(
            workspace_id, "mesh/uploads", strict=False
        )
        mesh_dir.mkdir(parents=True, exist_ok=True)
        mesh_filename = f"{asset_id}{file_ext}"
        thumbnail_filename = f"{asset_id}.png"
        relative_path = f"mesh/uploads/{mesh_filename}"
        relative_thumbnail_path = f"mesh/uploads/{thumbnail_filename}"
    else:
        workspace_id = ws_manager.mint_workspace_id(stem)
        ws_dir = ws_manager.create_workspace_tree(workspace_id)
        mesh_dir = ws_dir / "mesh"
        mesh_dir.mkdir(parents=True, exist_ok=True)
        mesh_filename = f"source_mesh{file_ext}"
        thumbnail_filename = "thumbnail.png"
        relative_path = f"mesh/{mesh_filename}"
        relative_thumbnail_path = f"mesh/{thumbnail_filename}"

    mesh_target_path = mesh_dir / mesh_filename

    max_size_bytes = MAX_MESH_UPLOAD_SIZE_MB * 1024 * 1024
    total_bytes = 0
    digest = hashlib.sha256()

    staging_path = mesh_dir / f".staging_{uuid.uuid4().hex}{file_ext}"
    try:
        async with aiofiles.open(staging_path, "wb") as handle:
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > max_size_bytes:
                    raise FileUploadError(
                        file.filename,
                        f"File size exceeds limit ({max_size_bytes} bytes / {MAX_MESH_UPLOAD_SIZE_MB} MiB)",
                    )
                digest.update(chunk)
                await handle.write(chunk)

        # Validate mesh
        validation_info = await anyio.to_thread.run_sync(
            validate_mesh_file,
            str(staging_path),
            limiter=_MESH_VALIDATION_LIMITER,
        )
        if not validation_info.get("valid", False):
            raise FileUploadError(
                file.filename,
                validation_info.get("error", "Invalid mesh file"),
            )

        # Atomic move to mesh target path
        staging_path.replace(mesh_target_path)

        file_size_mb = total_bytes / (1024 * 1024)
        sha256 = digest.hexdigest()

        # Generate thumbnail
        thumb_path = mesh_dir / thumbnail_filename
        try:
            generate_mesh_thumbnail(str(mesh_target_path), str(thumb_path))
        except Exception as thumb_err:
            logger.warning("Thumbnail generation error for mesh %s: %s", asset_id, thumb_err)

        # Database records
        if not attach_to_workspace:
            db = DatabaseManager()
            db.create_workspace(
                workspace_id=workspace_id,
                name=stem,
                active_mesh_asset_id=asset_id,
                source_asset_id=asset_id,
            )
        rel_thumb = relative_thumbnail_path if thumb_path.exists() else None
        db.add_asset(
            asset_id=asset_id,
            workspace_id=workspace_id,
            file_type="mesh",
            relative_path=relative_path,
            original_filename=file.filename,
            byte_size=total_bytes,
            sha256=sha256,
            thumbnail_path=rel_thumb,
        )

        # Manifest projection
        ws_manager.build_manifest_projection(workspace_id, db)

        # Legacy store registration for backward compatibility
        file_info = {
            "file_path": str(mesh_target_path),
            "original_filename": file.filename,
            "saved_filename": mesh_filename,
            "file_size_mb": file_size_mb,
            "content_type": file.content_type or "model/gltf-binary",
            "file_type": "mesh",
            "file_size_bytes": total_bytes,
            "sha256": sha256,
            "original_format": file_ext,
            "upload_time": datetime.now().isoformat(),
            "durable": True,
            "workspace_id": workspace_id,
            "asset_id": asset_id,
        }
        if file_store is not None:
            await store_file_metadata_impl(file_store, asset_id, file_info)

        mesh_stats = {
            "vertex_count": validation_info.get("vertex_count", 0),
            "polygon_count": validation_info.get("face_count", 0),
            "is_watertight": validation_info.get("is_watertight", False),
        }

        return {
            "file_id": asset_id,
            "workspace_id": workspace_id,
            "asset_id": asset_id,
            "filename": file.filename,
            "file_type": "mesh",
            "file_size_mb": file_size_mb,
            "upload_time": datetime.now(),
            "expires_at": None,
            "url": f"/api/v1/file-upload/download/{asset_id}",
            "thumbnail_url": f"/api/v1/file-upload/thumbnail/{asset_id}",
            "mesh_stats": mesh_stats,
        }

    except HTTPException:
        staging_path.unlink(missing_ok=True)
        raise
    except FileUploadError as e:
        staging_path.unlink(missing_ok=True)
        logger.error(f"Failed to upload mesh file {file.filename}: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        staging_path.unlink(missing_ok=True)
        logger.error(f"Failed to upload mesh file {file.filename}: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to upload file: {str(e)}")


@router.get("/metadata/{file_id}", response_model=FileMetadataResponse)
async def get_file_metadata_endpoint(
    file_id: str,
    _: bool = Depends(verify_api_key),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Get metadata for an uploaded file.

    Args:
        file_id: Unique file identifier

    Returns:
        File metadata including availability status
    """
    cached_metadata = (
        await file_store.get_file_metadata(file_id) if file_store is not None else None
    )
    metadata = cached_metadata or _read_upload_manifest(file_id)

    if not metadata:
        db = DatabaseManager()
        asset = db.get_asset(file_id)
        if asset:
            try:
                full_path = resolve_workspace_asset_path(
                    asset.workspace_id, asset.relative_path,
                    asset_id=asset.asset_id, file_type=asset.file_type,
                )
                is_avail = full_path.is_file()
            except (OSError, RuntimeError, ValueError):
                is_avail = False
            thumb_url = f"/api/v1/file-upload/thumbnail/{asset.asset_id}" if asset.thumbnail_path or asset.file_type == "image" else None
            return FileMetadataResponse(
                file_id=asset.asset_id,
                filename=asset.original_filename,
                file_type=asset.file_type,
                file_size_mb=asset.byte_size / (1024 * 1024),
                file_size_bytes=asset.byte_size,
                sha256=getattr(asset, "sha256", None),
                upload_time=asset.created_at,
                expires_at=None,
                is_available=is_avail,
                thumbnail_url=thumb_url,
                workspace_id=asset.workspace_id,
                asset_id=asset.asset_id,
            )
        raise HTTPException(status_code=404, detail="File not found")

    # Older metadata records may predate workspace/asset linkage.
    if not metadata.get("workspace_id"):
        asset = DatabaseManager().get_asset(metadata["file_id"])
        if asset:
            metadata = {
                **metadata,
                "workspace_id": asset.workspace_id,
                "asset_id": asset.asset_id,
            }

    # Check the file only after attaching authoritative SQLite workspace identity.
    is_available = metadata.get("is_available", True) and _resolve_metadata_file_path(metadata) is not None
    thumbnail_url = (
        f"/api/v1/file-upload/thumbnail/{metadata['file_id']}"
        if metadata.get("file_type") == "image"
        else None
    )

    # Parse datetime strings if they're strings (from Redis)
    upload_time = metadata.get("upload_time")
    expires_at = metadata.get("expires_at")
    
    if isinstance(upload_time, str):
        upload_time = datetime.fromisoformat(upload_time)
    if isinstance(expires_at, str):
        expires_at = datetime.fromisoformat(expires_at)

    return FileMetadataResponse(
        file_id=metadata["file_id"],
        filename=metadata["filename"],
        file_type=metadata["file_type"],
        file_size_mb=metadata["file_size_mb"],
        file_size_bytes=metadata.get("file_size_bytes"),
        sha256=metadata.get("sha256"),
        upload_time=upload_time,
        expires_at=expires_at,
        is_available=is_available,
        thumbnail_url=thumbnail_url,
        workspace_id=metadata.get("workspace_id"),
        asset_id=metadata.get("asset_id"),
    )


@router.delete("/{file_id}")
async def delete_file(
    file_id: str,
    file_store: Optional[FileStore] = Depends(get_file_store),
    _: bool = Depends(verify_api_key),
):
    """
    Delete an uploaded file.

    Args:
        file_id: Unique file identifier
    """
    if not (re.fullmatch(r"[0-9a-fA-F-]{36}", file_id) or re.fullmatch(r"ast_[0-9a-fA-F]{12}", file_id)):
        raise HTTPException(status_code=400, detail="Only uploaded files can be deleted")
    cached_metadata = (
        await file_store.get_file_metadata(file_id) if file_store is not None else None
    )
    metadata = cached_metadata or _read_upload_manifest(file_id)
    if not metadata:
        return {"message": f"File {file_id} is already deleted"}

    file_path = _resolve_metadata_file_path(metadata)
    if not file_path:
        manifest_path = _upload_manifest_path(file_id, metadata.get("file_type", ""))
        if metadata.get("is_available") is False and not manifest_path.exists():
            return {"message": f"File {file_id} is already deleted"}
        raise HTTPException(status_code=404, detail="File not found on disk")
    thumbnail_path = _upload_thumbnail_path(file_id)
    manifest_path = _upload_manifest_path(file_id, metadata.get("file_type", ""))
    try:
        manifest_path.parent.resolve(strict=False).relative_to(
            get_storage_base_dir().resolve()
        )
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=500, detail="Upload manifest path is outside configured storage") from exc
    try:
        if thumbnail_path is not None:
            thumbnail_path.unlink(missing_ok=True)
        file_path.unlink(missing_ok=True)
        manifest_path.unlink(missing_ok=True)
        if metadata.get("file_type") == "mesh":
            workspace = get_storage_base_dir() / f"upload_{file_id}"
            for directory in (workspace / "metadata", workspace):
                try:
                    directory.rmdir()
                except OSError:
                    pass
    except OSError as exc:
        logger.warning("Failed to clean uploaded file %s: %s", file_id, exc)
        raise HTTPException(status_code=500, detail="Failed to clean uploaded file") from exc

    deleted = await delete_file_metadata_impl(file_store, file_id) if cached_metadata else True
    if not deleted:
        raise HTTPException(status_code=404, detail="File metadata not found")

    # Drop the orphaned SQLite asset row so resolution fallbacks never point
    # at a file that no longer exists on disk. Also clear workspace and
    # operation references so they never resolve to a missing asset.
    asset_id = metadata.get("asset_id")
    if asset_id:
        try:
            db = DatabaseManager()
            asset = db.get_asset(asset_id)
            if asset and asset.thumbnail_path and asset.workspace_id:
                try:
                    thumb_path = resolve_workspace_asset_path(
                        asset.workspace_id, asset.thumbnail_path
                    )
                    if thumb_path is not None:
                        thumb_path.unlink(missing_ok=True)
                except (OSError, RuntimeError, ValueError) as exc:
                    logger.warning("Failed to delete uploaded thumbnail %s: %s", asset_id, exc)
            db.delete_asset(asset_id)
            db.clear_workspace_asset_references(asset_id)
            db.clear_operation_input_asset_references(asset_id)
        except Exception as exc:  # never let DB cleanup fail the delete
            logger.warning("Failed to delete SQLite asset %s: %s", asset_id, exc)

    return {"message": f"File {file_id} deleted successfully"}


@router.get("/list", response_model=List[FileMetadataResponse])
async def list_files(
    file_type: Optional[str] = None,
    limit: int = 100,
    _: bool = Depends(verify_api_key),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    List uploaded files.

    Args:
        file_type: Filter by file type (image/mesh)
        limit: Maximum number of files to return
    """
    files = await list_file_metadata_impl(file_store, file_type=file_type, limit=limit)
    
    result = []
    for metadata in files:
        file_path = _resolve_metadata_file_path(metadata)
        is_available = metadata.get("is_available", True) and file_path is not None
        
        upload_time = metadata.get("upload_time")
        expires_at = metadata.get("expires_at")
        
        if isinstance(upload_time, str):
            upload_time = datetime.fromisoformat(upload_time)
        if isinstance(expires_at, str):
            expires_at = datetime.fromisoformat(expires_at)
        
        thumb_url = f"/api/v1/file-upload/thumbnail/{metadata['file_id']}" if metadata.get("file_type") in ("mesh", "image") else None

        result.append(FileMetadataResponse(
            file_id=metadata["file_id"],
            filename=metadata["filename"],
            file_type=metadata["file_type"],
            file_size_mb=metadata["file_size_mb"],
            file_size_bytes=metadata.get("file_size_bytes"),
            sha256=metadata.get("sha256"),
            upload_time=upload_time,
            expires_at=expires_at,
            is_available=is_available,
            thumbnail_url=thumb_url,
            workspace_id=metadata.get("workspace_id"),
            asset_id=metadata.get("asset_id"),
        ))
    
    return result


@router.get("/count")
async def count_files(
    file_type: Optional[str] = None,
    _: bool = Depends(verify_api_key),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Count uploaded files.
    """
    count = await count_files_impl(file_store, file_type=file_type)
    return {"count": count}


@router.get("/thumbnail/{file_id}", summary="Get uploaded mesh thumbnail")
async def get_thumbnail(
    file_id: str,
    _: bool = Depends(verify_api_key),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Get thumbnail for an uploaded mesh file.
    """
    db = DatabaseManager()
    asset = db.get_asset(file_id)
    if asset:
        try:
            asset_path = resolve_workspace_asset_path(
                asset.workspace_id, asset.relative_path,
                asset_id=asset.asset_id, file_type=asset.file_type,
            )
        except (OSError, RuntimeError, ValueError):
            asset_path = None
        if asset.file_type == "image" and asset_path is not None:
            img_path = asset_path
            if img_path.is_file():
                # MCP-18: generate a resized thumbnail instead of returning the full original
                thumb_path = img_path.parent / f"{img_path.stem}_thumb.png"
                if generate_image_thumbnail(str(img_path), str(thumb_path)):
                    return FileResponse(
                        path=str(thumb_path),
                        media_type="image/png",
                        filename=f"{file_id}_thumb.png",
                    )
                # Fallback: serve original if thumbnail generation fails
                return FileResponse(
                    path=str(img_path),
                    media_type="image/*",
                    filename=f"{file_id}_thumb",
                )
        if asset.thumbnail_path and asset.workspace_id:
            try:
                thumb_path = resolve_workspace_asset_path(asset.workspace_id, asset.thumbnail_path)
            except (OSError, RuntimeError, ValueError):
                thumb_path = None
            if thumb_path is not None and thumb_path.is_file():
                return FileResponse(
                    path=str(thumb_path),
                    media_type="image/png",
                    filename=f"{file_id}_thumb.png",
                )
        # MCP-17: probe canonical _thumb.png sibling when thumbnail_path is null
        if asset.file_type == "mesh" and asset.workspace_id and asset.relative_path:
            rel = Path(asset.relative_path)
            try:
                thumb_candidate = resolve_workspace_asset_path(
                    asset.workspace_id, rel.with_name(rel.stem + "_thumb.png")
                )
            except (OSError, RuntimeError, ValueError):
                thumb_candidate = None
            if thumb_candidate is not None and thumb_candidate.is_file():
                return FileResponse(
                    path=str(thumb_candidate),
                    media_type="image/png",
                    filename=f"{file_id}_thumb.png",
                )
            # Also try "thumbnail.png" next to the mesh
            try:
                thumb_candidate2 = resolve_workspace_asset_path(
                    asset.workspace_id, rel.with_name("thumbnail.png")
                )
            except (OSError, RuntimeError, ValueError):
                thumb_candidate2 = None
            if thumb_candidate2 is not None and thumb_candidate2.is_file():
                return FileResponse(
                    path=str(thumb_candidate2),
                    media_type="image/png",
                    filename=f"{file_id}_thumb.png",
                )

    metadata = await get_file_metadata_impl(file_store, file_id)
    if not metadata:
        raise HTTPException(status_code=404, detail="File not found")

    file_path = _resolve_metadata_file_path(metadata)
    if metadata.get("file_type") not in ("mesh", "image") or not file_path:
        raise HTTPException(status_code=404, detail="File not found on disk")

    # For images, generate a thumbnail instead of serving the full original (MCP-18)
    if metadata.get("file_type") == "image":
        if file_path.exists() and file_path.stat().st_size > 0:
            thumb_path = file_path.parent / f"{file_path.stem}_thumb.png"
            if generate_image_thumbnail(str(file_path), str(thumb_path)):
                return FileResponse(
                    path=str(thumb_path),
                    media_type="image/png",
                    filename=f"{file_id}_thumb.png",
                )
            return FileResponse(
                path=str(file_path),
                media_type="image/*",
                filename=f"{file_id}_thumb",
            )
        raise HTTPException(status_code=404, detail="Image not available")

    # Look for existing thumbnail (meshes) – stored alongside the mesh in its workspace
    thumbnail_path = file_path.parent / "thumbnail.png"
    if thumbnail_path.exists() and thumbnail_path.stat().st_size > 0:
        return FileResponse(
            path=str(thumbnail_path),
            media_type="image/png",
            filename=f"{file_id}_thumb.png",
        )
    
    # Generate thumbnail on-demand
    try:
        thumbnail_path_str = _generate_thumbnail_for_mesh(file_path, file_id)
        if thumbnail_path_str and os.path.exists(thumbnail_path_str) and os.path.getsize(thumbnail_path_str) > 0:
            return FileResponse(
                path=thumbnail_path_str,
                media_type="image/png",
                filename=f"{file_id}_thumb.png",
            )
    except Exception as exc:
        logger.warning(f"Thumbnail generation failed for {file_id}: {exc}")

    # Re-check disk in case generated concurrently by background task
    if thumbnail_path.exists() and thumbnail_path.stat().st_size > 0:
        return FileResponse(
            path=str(thumbnail_path),
            media_type="image/png",
            filename=f"{file_id}_thumb.png",
        )

    raise HTTPException(status_code=404, detail="Thumbnail not available")


@router.get("/download/{file_id}")
async def download_file(
    file_id: str,
    _: bool = Depends(verify_api_key),
    format: Optional[str] = Query(
        None,
        description="Convert mesh to this format (glb, obj, fbx, ply, stl, gltf, usdz)",
    ),
    filename: Optional[str] = Query(None, description="Custom download filename"),
    file_store: Optional[FileStore] = Depends(get_file_store),
):
    """
    Download an uploaded file. Optionally convert mesh to a different format.
    """
    db = DatabaseManager()
    asset = db.get_asset(file_id)
    if asset and asset.workspace_id:
        try:
            full_path = resolve_workspace_asset_path(
                asset.workspace_id, asset.relative_path,
                asset_id=asset.asset_id, file_type=asset.file_type,
            )
        except (OSError, RuntimeError, ValueError):
            full_path = None
        if full_path is not None and full_path.is_file():
            if format:
                return _convert_mesh_download(
                    full_path, format, filename or asset.original_filename, file_id
                )
            return FileResponse(
                path=str(full_path),
                filename=filename or asset.original_filename,
                media_type=mimetypes.guess_type(str(full_path))[0] or "application/octet-stream",
            )

    metadata = await get_file_metadata_impl(file_store, file_id)
    if not metadata:
        raise HTTPException(status_code=404, detail="File not found")

    file_path = _resolve_metadata_file_path(metadata)
    is_uploaded_source = file_path is not None
    is_registered_job_mesh = False
    if (
        file_path
        and metadata.get("file_type") == "mesh"
        and file_id.startswith("job-")
        and file_path.suffix.lower() in SUPPORTED_MESH_FORMATS
    ):
        job_id = file_id.removeprefix("job-")
        if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", job_id):
            workspace = _find_job_workspace(job_id, file_id, metadata)
            if workspace:
                is_registered_job_mesh = file_path.is_relative_to(workspace)

    if not file_path or not (is_uploaded_source or is_registered_job_mesh):
        raise HTTPException(status_code=404, detail="File not found on disk")

    if format:
        return _convert_mesh_download(
            file_path, format, metadata["filename"], file_id
        )

    return FileResponse(
        path=str(file_path),
        filename=metadata["filename"],
        media_type=mimetypes.guess_type(file_path)[0] or "application/octet-stream",
    )


@router.get("/supported-formats")
async def get_supported_formats():
    """
    Get supported file formats for upload.

    Returns:
        Dictionary of supported formats and limits
    """
    return {
        "image": {
            "formats": SUPPORTED_IMAGE_FORMATS,
            "max_size_mb": MAX_IMAGE_UPLOAD_SIZE_MB,
            "max_size_bytes": MAX_IMAGE_UPLOAD_SIZE_MB * 1024 * 1024,
            "description": "Supported image formats for upload",
        },
        "mesh": {
            "formats": SUPPORTED_MESH_FORMATS,
            "max_size_mb": MAX_MESH_UPLOAD_SIZE_MB,
            "max_size_bytes": MAX_MESH_UPLOAD_SIZE_MB * 1024 * 1024,
            "max_vertices": MAX_MESH_VERTICES,
            "max_faces": MAX_MESH_FACES,
            "validation_concurrency": MESH_VALIDATION_CONCURRENCY,
            "description": "Supported mesh formats for upload",
        },
        "retention": {
            "expires_at": None,
            "description": "Uploaded files are retained until explicitly deleted",
        },
    }


# ============================================================================
# Utility Functions (for use by other modules)
# ============================================================================

async def resolve_file_id_async(
    file_id: str,
    file_store: Optional[FileStore] = None,
) -> Optional[str]:
    """
    Resolve a file ID to its actual file path (async version).

    This function can be imported and used by other modules
    to convert file IDs to file paths.
    
    Args:
        file_id: The unique file identifier
        file_store: Optional FileStore instance (for multi-worker mode)
       
    Returns:
        The file path if found and available, None otherwise
    """
    return await get_file_path_impl(file_store, file_id)


async def resolve_input_reference_async(
    input_ref: Optional[str],
    file_store: Optional[FileStore] = None,
) -> Optional[str]:
    """
    Resolve an input reference (URL or bare id path) to its actual file path.

    Accepts an input that may be an /api/v1/file-upload/download/{file_id} URL
    (absolute or relative, with optional query string), an
    /api/v1/system/jobs/{job_id}/download... URL, or a bare /{uuid} path.
    Lookup is performed via the file store using the identifier, then
    "job-{identifier}".

    This function can be imported and used by other modules that accept a
    URL-or-path reference pointing at an uploaded or job-produced file.

    Args:
        input_ref: The URL, path, or identifier to resolve
        file_store: Optional FileStore instance (for multi-worker mode)

    Returns:
        The file path if resolvable via the file store, None otherwise
    """
    if not input_ref:
        return None

    parsed = urlparse(str(input_ref).strip())
    path_str = unquote(parsed.path if parsed.scheme or parsed.netloc else parsed.path)
    query = parse_qs(parsed.query, keep_blank_values=True)
    artifact_values = query.get("artifact_format", [])
    if len(artifact_values) > 1:
        return None
    artifact_format = artifact_values[0].strip().lower() if artifact_values else None
    path_str = path_str.strip().strip("/")

    if not path_str:
        return None

    identifier: Optional[str] = None
    is_job_download = False
    if path_str.startswith("api/v1/system/jobs/"):
        parts = path_str[len("api/v1/system/jobs/"):].split("/", 1)
        identifier = parts[0]
        is_job_download = len(parts) > 1 and parts[1] == "download"
    elif path_str.startswith("api/v1/file-upload/download/"):
        identifier = path_str[len("api/v1/file-upload/download/"):].strip("/")
    elif "/" not in path_str:
        identifier = path_str

    if not identifier or "." in identifier:
        return None

    candidates = (identifier,) if is_job_download else (identifier, f"job-{identifier}")
    for candidate in candidates:
        resolved = await get_file_path_impl(
            file_store,
            candidate,
            artifact_format=(artifact_format or "glb") if is_job_download else None,
        )
        if resolved:
            return resolved
    return None


def _convert_mesh_download(
    file_path: Path,
    target_format: str,
    original_filename: str,
    file_id: str,
) -> FileResponse:
    """
    Convert a mesh file to a different format using trimesh and return as FileResponse.
    The converted file is written to a temp file and cleaned up after the response is sent.
    """
    if trimesh is None:
        raise HTTPException(status_code=500, detail="Mesh conversion not available on this server")

    target_ext = "." + target_format.lower().lstrip(".")
    if target_ext not in SUPPORTED_MESH_FORMATS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported format: {target_format}. Supported: {', '.join(SUPPORTED_MESH_FORMATS)}",
        )

    if file_path.suffix.lower() == target_ext:
        logger.info("Export reuse: serving native %s without conversion", file_path.name)
        return FileResponse(
            path=str(file_path),
            filename=original_filename,
            media_type=mimetypes.guess_type(str(file_path))[0] or "application/octet-stream",
        )

    started_at = time.time()
    logger.info(
        "Export conversion start: %s -> %s (%d bytes)",
        file_path.name, target_ext, file_path.stat().st_size,
    )
    try:
        mesh = trimesh.load(str(file_path))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to load mesh: {str(exc)}")

    # Create temp file for converted output
    tmp_dir = tempfile.mkdtemp(prefix="formesh3d_convert_")
    new_filename = Path(original_filename).stem + target_ext
    tmp_path = Path(tmp_dir) / new_filename

    try:
        mesh.export(str(tmp_path), file_type=target_ext.lstrip("."))
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Failed to convert mesh: {str(exc)}")

    media_type = mimetypes.guess_type(str(tmp_path))[0] or "application/octet-stream"
    logger.info(
        "Export conversion done: %s -> %s in %.2fs (%d bytes)",
        file_path.name, new_filename, time.time() - started_at, tmp_path.stat().st_size,
    )

    return FileResponse(
        path=str(tmp_path),
        filename=new_filename,
        media_type=media_type,
        background=BackgroundTask(shutil.rmtree, tmp_dir, ignore_errors=True),
    )

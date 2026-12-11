"""Security regressions for image and upload path validation."""

import asyncio
import io
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, UploadFile

from api.routers import file_upload
from core.utils import file_utils
from core.utils.file_utils import WorkspaceStorageManager


def test_webp_opencv_fallback_still_enforces_resolution_limit(monkeypatch, tmp_path):
    image_path = tmp_path / "oversized.webp"
    image_path.write_bytes(b"not-a-real-image")

    def fail_pillow(_path):
        raise OSError("Pillow WebP decoder unavailable")

    fake_cv2 = SimpleNamespace(
        IMREAD_UNCHANGED=1,
        imread=lambda _path, _mode: SimpleNamespace(shape=(9000, 9000, 3)),
    )
    monkeypatch.setattr(file_utils.Image, "open", fail_pillow)
    monkeypatch.setitem(sys.modules, "cv2", fake_cv2)

    result = file_utils.validate_image_file(
        str(image_path), max_resolution=(8192, 8192), optimize_large=False
    )

    assert result["valid"] is False
    assert "exceeds maximum" in result["error"]


def test_non_webp_pillow_failure_does_not_fall_back_to_opencv(monkeypatch, tmp_path):
    image_path = tmp_path / "broken.png"
    image_path.write_bytes(b"not-a-real-image")
    calls = []

    def fail_pillow(_path):
        raise OSError("invalid PNG")

    fake_cv2 = SimpleNamespace(
        IMREAD_UNCHANGED=1,
        imread=lambda *_args: calls.append(True),
    )
    monkeypatch.setattr(file_utils.Image, "open", fail_pillow)
    monkeypatch.setitem(sys.modules, "cv2", fake_cv2)

    result = file_utils.validate_image_file(str(image_path), optimize_large=False)

    assert result["valid"] is False
    assert calls == []


def test_storage_path_rejects_symlink_components(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    storage.mkdir()
    target = storage / "real.txt"
    target.write_text("private")
    alias = storage / "alias.txt"
    alias.symlink_to(target)
    monkeypatch.setattr(file_upload, "get_storage_base_dir", lambda: storage)

    assert file_upload._storage_path(alias) is None


def test_legacy_thumbnail_rejects_symlinked_upload_directory(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    storage.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    file_id = "123e4567-e89b-12d3-a456-426614174000"
    (storage / f"upload_{file_id}").symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(file_upload, "get_storage_base_dir", lambda: storage)

    assert file_upload._upload_thumbnail_path(file_id) is None


def test_direct_upload_ticket_directory_rejects_symlink(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    storage.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (storage / ".mcp_upload_tickets").symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(file_upload, "get_storage_base_dir", lambda: storage)

    with pytest.raises(ValueError, match="cannot be a symlink"):
        file_upload._direct_upload_ticket_dir()


def test_image_upload_rejects_path_like_workspace_id(monkeypatch, tmp_path):
    storage = tmp_path / "storage"
    manager = WorkspaceStorageManager(storage)
    monkeypatch.setattr(file_upload, "get_workspace_storage_manager", lambda: manager)
    monkeypatch.setattr(file_upload, "get_storage_base_dir", lambda: storage)
    upload = UploadFile(filename="source.png", file=io.BytesIO(b"unused"))

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            file_upload.upload_image(
                file=upload,
                workspace_id="../victim",
                file_store=None,
                _=True,
            )
        )

    assert exc_info.value.status_code == 400
    assert not (storage / "victim").exists()

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from fastapi import FastAPI

_BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

import api.routers.file_upload as file_upload


def _test_client(monkeypatch: Any, tmp_path: Path):
    from fastapi.testclient import TestClient

    monkeypatch.setattr(file_upload, "get_storage_base_dir", lambda: tmp_path)
    app = FastAPI()
    app.include_router(file_upload.router, prefix="/api/v1")
    app.dependency_overrides[file_upload.verify_api_key] = lambda: True
    return TestClient(app)


def test_direct_upload_ticket_streams_image_bytes_and_is_single_use(
    monkeypatch: Any, tmp_path: Path
) -> None:
    client = _test_client(monkeypatch, tmp_path)
    received: dict[str, Any] = {}

    async def fake_upload_image(*, file, workspace_id, file_store, _):
        received["bytes"] = await file.read()
        received["filename"] = file.filename
        received["workspace_id"] = workspace_id
        return {
            "file_id": "file_image",
            "asset_id": "asset_image",
            "workspace_id": workspace_id or "workspace_created",
        }

    monkeypatch.setattr(file_upload, "upload_image", fake_upload_image)
    body = b"fake-image-content"
    ticket_response = client.post(
        "/api/v1/file-upload/direct-ticket",
        json={
            "filename": "source.png",
            "file_type": "image",
            "file_size_bytes": len(body),
            "workspace_id": "workspace_test",
        },
    )
    assert ticket_response.status_code == 200
    ticket = ticket_response.json()
    assert ticket["file_size_bytes"] == len(body)

    upload_response = client.put(
        ticket["upload_path"],
        content=body,
        headers={
            "Authorization": f"Bearer {ticket['upload_token']}",
            "Content-Type": "application/octet-stream",
        },
    )
    assert upload_response.status_code == 200
    assert received == {
        "bytes": body,
        "filename": "source.png",
        "workspace_id": "workspace_test",
    }
    replay = client.put(
        ticket["upload_path"],
        content=body,
        headers={"Authorization": f"Bearer {ticket['upload_token']}"},
    )
    assert replay.status_code == 404


def test_direct_upload_ticket_rejects_oversized_mesh_with_action(
    monkeypatch: Any, tmp_path: Path
) -> None:
    client = _test_client(monkeypatch, tmp_path)
    response = client.post(
        "/api/v1/file-upload/direct-ticket",
        json={
            "filename": "scene.glb",
            "file_type": "mesh",
            "file_size_bytes": 200 * 1024 * 1024 + 1,
        },
    )
    assert response.status_code == 413
    assert "Compress the mesh" in response.json()["detail"]


def test_direct_upload_ticket_rejects_wrong_ticket_secret(
    monkeypatch: Any, tmp_path: Path
) -> None:
    client = _test_client(monkeypatch, tmp_path)
    body = b"image"
    ticket_response = client.post(
        "/api/v1/file-upload/direct-ticket",
        json={
            "filename": "source.png",
            "file_type": "image",
            "file_size_bytes": len(body),
        },
    )
    ticket = ticket_response.json()
    response = client.put(
        ticket["upload_path"],
        content=body,
        headers={"Authorization": "Bearer not-the-ticket"},
    )
    assert response.status_code == 401


def test_direct_upload_ticket_streams_mesh_bytes(
    monkeypatch: Any, tmp_path: Path
) -> None:
    client = _test_client(monkeypatch, tmp_path)
    received: dict[str, Any] = {}

    async def fake_upload_mesh(
        *, file, file_store, workspace_id, asset_id, background_tasks, _
    ):
        received["bytes"] = await file.read()
        received["filename"] = file.filename
        received["workspace_id"] = workspace_id
        received["asset_id"] = asset_id
        return {
            "file_id": "file_mesh",
            "asset_id": "asset_mesh",
            "workspace_id": workspace_id or "workspace_created",
        }

    monkeypatch.setattr(file_upload, "upload_mesh", fake_upload_mesh)
    body = b"mesh-payload"
    ticket_response = client.post(
        "/api/v1/file-upload/direct-ticket",
        json={
            "filename": "scene.glb",
            "file_type": "mesh",
            "file_size_bytes": len(body),
        },
    )
    assert ticket_response.status_code == 200
    ticket = ticket_response.json()

    upload_response = client.put(
        ticket["upload_path"],
        content=body,
        headers={"Authorization": f"Bearer {ticket['upload_token']}"},
    )
    assert upload_response.status_code == 200
    assert received == {
        "bytes": body,
        "filename": "scene.glb",
        "workspace_id": None,
        "asset_id": None,
    }


def test_direct_upload_ticket_rejects_oversized_image_with_action(
    monkeypatch: Any, tmp_path: Path
) -> None:
    client = _test_client(monkeypatch, tmp_path)
    response = client.post(
        "/api/v1/file-upload/direct-ticket",
        json={
            "filename": "photo.png",
            "file_type": "image",
            "file_size_bytes": 50 * 1024 * 1024 + 1,
        },
    )
    assert response.status_code == 413
    assert "reduce its resolution" in response.json()["detail"]

"""Workspace path containment contracts."""

from pathlib import Path

import pytest

from core.utils.file_utils import (
    WorkspaceStorageManager,
    resolve_workspace_asset_path,
)


def test_workspace_root_symlink_to_sibling_is_rejected(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    manager.create_workspace_tree("workspace_a")
    manager.create_workspace_tree("workspace_b")
    (manager.storage_root / "workspace_alias").symlink_to(
        manager.storage_root / "workspace_b", target_is_directory=True
    )

    with pytest.raises(ValueError, match="must not be a symlink"):
        manager.get_workspace_dir("workspace_alias")


def test_workspace_relative_path_cannot_read_sibling_workspace(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    manager.create_workspace_tree("workspace_a")
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")

    with pytest.raises(ValueError, match="outside its workspace"):
        manager.resolve_workspace_path(
            "workspace_a", "../workspace_b/mesh/private.glb", strict=True
        )


def test_workspace_subdirectory_symlink_cannot_cross_workspace(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    workspace_a = manager.create_workspace_tree("workspace_a")
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")
    (workspace_a / "mesh").rmdir()
    (workspace_a / "mesh").symlink_to(
        workspace_b / "mesh", target_is_directory=True
    )

    with pytest.raises(ValueError, match="outside its workspace"):
        manager.resolve_workspace_path(
            "workspace_a", "mesh/private.glb", strict=True
        )


def test_asset_path_must_stay_in_its_workspace(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    manager.create_workspace_tree("workspace_a")
    workspace_b = manager.create_workspace_tree("workspace_b")
    secret = workspace_b / "mesh" / "private.glb"
    secret.write_bytes(b"private")

    with pytest.raises(ValueError, match="outside its workspace"):
        resolve_workspace_asset_path(
            "workspace_a",
            "../workspace_b/mesh/private.glb",
            asset_id="ast_123456789abc",
            file_type="mesh",
            storage_manager=manager,
        )


def test_image_source_asset_can_resolve_only_its_upload_directory(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    manager.create_workspace_tree("workspace_a")
    asset_id = "ast_123456789abc"
    upload_dir = manager.storage_root / "uploads" / asset_id
    upload_dir.mkdir(parents=True)
    source = upload_dir / "source_image.png"
    source.write_bytes(b"image")

    resolved = resolve_workspace_asset_path(
        "workspace_a",
        str(source),
        asset_id=asset_id,
        file_type="image",
        storage_manager=manager,
    )
    assert resolved == source.resolve()

    outside = tmp_path / "outside.png"
    outside.write_bytes(b"outside")
    with pytest.raises(ValueError, match="outside its workspace"):
        resolve_workspace_asset_path(
            "workspace_a",
            str(outside),
            asset_id=asset_id,
            file_type="image",
            storage_manager=manager,
        )


def test_artifact_lookup_rejects_operation_path_traversal(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    manager.create_workspace_tree("workspace_a")

    with pytest.raises(ValueError, match="Path traversal detected"):
        manager.find_artifact_in_workspace(
            "workspace_a", "../workspace_b", ".glb"
        )


def test_versioned_mesh_destination_is_workspace_bound(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    workspace_a = manager.create_workspace_tree("workspace_a")
    workspace_b = manager.create_workspace_tree("workspace_b")

    with pytest.raises(ValueError, match="outside its workspace"):
        manager.get_version_mesh_path(
            "workspace_a", "generate", ".glb", workspace_b / "mesh"
        )

    with pytest.raises(ValueError, match="Invalid mesh file extension"):
        manager.get_version_mesh_path(
            "workspace_a", "generate", "/../../escape.glb", workspace_a / "mesh"
        )


def test_workspace_path_symlink_loop_is_rejected(tmp_path: Path) -> None:
    manager = WorkspaceStorageManager(tmp_path / "storage")
    workspace = manager.create_workspace_tree("workspace_a")
    loop = workspace / "loop"
    loop.symlink_to(loop)

    with pytest.raises(ValueError, match="cannot be resolved"):
        manager.resolve_workspace_path("workspace_a", "loop", strict=True)

"""Tests for MeshViewer-matched mesh thumbnail generation."""

import sys
from pathlib import Path

import numpy as np

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def test_thumbnail_generator_uses_meshviewer_radial_background_and_zoom(tmp_path):
    import trimesh
    from PIL import Image
    from core.utils.thumbnail_utils import (
        create_meshviewer_background,
        generate_mesh_thumbnail,
    )

    bg = create_meshviewer_background(128, 128)
    bg_arr = np.asarray(bg)
    # Center matches #5c5c5c (~92), corners match #000000 (0)
    assert 85 <= int(bg_arr[64, 64, 0]) <= 95
    assert int(bg_arr[0, 0, 0]) <= 5

    mesh_file = tmp_path / "box.glb"
    thumb_file = tmp_path / "box_thumb.png"
    trimesh.creation.box(extents=(1.0, 1.8, 1.0)).export(str(mesh_file))
    ok = generate_mesh_thumbnail(str(mesh_file), str(thumb_file), thumbnail_size=(256, 256), overwrite=True)
    assert ok is True
    assert thumb_file.is_file()

    img = np.asarray(Image.open(thumb_file).convert("RGB"))
    assert img.shape == (256, 256, 3)
    # Corner stays dark (no opaque gray floor slab covering the thumbnail)
    assert int(img[4, 4].mean()) <= 15
    # Center has visible bright shaded mesh pixels
    assert int(img[128, 128].mean()) > 100

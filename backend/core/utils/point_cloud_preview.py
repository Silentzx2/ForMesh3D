"""Bounded binary point-cloud preview helpers (.fmpc) for live generation viewport streaming."""

from __future__ import annotations

import logging
import os
import re
import struct
from pathlib import Path
from typing import Any, Callable, Optional

import numpy as np

from core.utils.file_utils import get_storage_base_dir

logger = logging.getLogger(__name__)

FMPC_MAGIC = b"FMPC"
FMPC_VERSION = 1
FMPC_MAX_POINTS = 20000
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")


def _sanitize_id(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    text = str(value).strip()
    return text if _SAFE_ID_RE.match(text) else None


def resolve_job_preview_path(workspace_id: Optional[str], job_id: Optional[str]) -> Optional[Path]:
    """Return canonical path for a job's intermediate .fmpc preview inside backend storage."""
    storage_base = get_storage_base_dir().resolve()
    safe_job = _sanitize_id(job_id)
    filename = f"intermediate_{safe_job}.fmpc" if safe_job else "intermediate.fmpc"

    if workspace_id is not None and str(workspace_id).strip() != "":
        safe_ws = _sanitize_id(workspace_id)
        if safe_ws is None:
            return None
        target = (storage_base / safe_ws / "previews" / filename).resolve()
    else:
        if safe_job is None:
            return None
        target = (storage_base / "previews" / filename).resolve()

    if not target.is_relative_to(storage_base):
        return None
    return target


def _to_numpy_float32(array_like: Any) -> np.ndarray:
    if hasattr(array_like, "detach"):
        array_like = array_like.detach()
    if hasattr(array_like, "cpu"):
        array_like = array_like.cpu()
    if hasattr(array_like, "numpy"):
        array_like = array_like.numpy()
    arr = np.asarray(array_like, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[1] < 3:
        raise ValueError(f"Expected (N, >=3) coordinates, got shape {arr.shape}")
    return arr[:, :3]


def write_fmpc_preview(
    output_path: Path,
    points_xyz: Any,
    colors_rgb: Optional[Any] = None,
    max_points: int = FMPC_MAX_POINTS,
) -> int:
    """Atomically write a bounded FMPC point-cloud preview file and return point count."""
    pts = _to_numpy_float32(points_xyz)
    finite_mask = np.isfinite(pts).all(axis=1)
    pts = pts[finite_mask]
    if pts.shape[0] == 0:
        return 0

    cols_u8: Optional[np.ndarray] = None
    if colors_rgb is not None:
        raw_cols = colors_rgb
        if hasattr(raw_cols, "detach"):
            raw_cols = raw_cols.detach()
        if hasattr(raw_cols, "cpu"):
            raw_cols = raw_cols.cpu()
        if hasattr(raw_cols, "numpy"):
            raw_cols = raw_cols.numpy()
        arr_c = np.asarray(raw_cols)
        if arr_c.ndim == 2 and arr_c.shape[1] >= 3 and arr_c.shape[0] == finite_mask.shape[0]:
            arr_c = arr_c[finite_mask, :3]
            if np.issubdtype(arr_c.dtype, np.floating):
                arr_c = np.clip(arr_c * 255.0, 0.0, 255.0).astype(np.uint8)
            else:
                arr_c = np.clip(arr_c, 0, 255).astype(np.uint8)
            cols_u8 = arr_c

    limit = max(1, min(int(max_points), FMPC_MAX_POINTS))
    if pts.shape[0] > limit:
        indices = np.linspace(0, pts.shape[0] - 1, limit, dtype=np.int64)
        pts = pts[indices]
        if cols_u8 is not None:
            cols_u8 = cols_u8[indices]

    pts = np.ascontiguousarray(pts, dtype="<f4")
    flags = 1 if cols_u8 is not None else 0
    header = struct.pack("<4sHHII", FMPC_MAGIC, FMPC_VERSION, flags, pts.shape[0], 0)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(".tmp")
    with open(tmp_path, "wb") as handle:
        handle.write(header)
        handle.write(pts.tobytes())
        if cols_u8 is not None:
            handle.write(np.ascontiguousarray(cols_u8, dtype=np.uint8).tobytes())
    os.replace(tmp_path, output_path)
    return int(pts.shape[0])


def emit_mesh_preview(
    preview_callback: Optional[Callable[..., None]],
    stage: str,
    mesh: Any,
    max_points: int = 16000,
) -> None:
    """Sample surface points (or vertices fallback) from a mesh or path and invoke preview_callback safely."""
    if preview_callback is None or mesh is None:
        return
    try:
        if isinstance(mesh, (str, Path)):
            path = Path(mesh)
            if not path.is_file():
                return
            import trimesh
            loaded = trimesh.load(str(path), process=False)
            if isinstance(loaded, trimesh.Scene):
                loaded = loaded.dump(concatenate=True)
            mesh = loaded

        points = None
        if hasattr(mesh, "sample") and hasattr(mesh, "faces") and len(mesh.faces) > 0:
            sample_res = mesh.sample(min(max_points, 16000))
            points = sample_res[0] if isinstance(sample_res, tuple) else sample_res
        elif hasattr(mesh, "vertices"):
            points = mesh.vertices
        if points is not None:
            preview_callback(stage, points, None)
    except Exception as exc:
        logger.debug("Skipped mesh point-cloud preview (%s): %s", stage, exc)


def diffusion_callback_kwargs(
    pipeline: Any,
    progress_cb: Optional[Callable[[str, float, str], None]],
    steps: int,
    max_fraction: float = 0.80,
) -> dict[str, Any]:
    """Return pipeline callback kwargs when the target pipeline supports step callbacks."""
    if progress_cb is None or pipeline is None:
        return {}
    try:
        import inspect
        sig_params = inspect.signature(pipeline.__call__).parameters
    except Exception:
        return {}
    kwargs: dict[str, Any] = {}
    total = max(1, int(steps))
    if "callback" in sig_params:
        kwargs["callback"] = lambda step, _t, _lat: progress_cb(
            "diffusion",
            min(max_fraction, 0.05 + (max_fraction - 0.05) * (step + 1) / total),
            f"Generating 3D shape ({step + 1}/{total})",
        )
    if "callback_steps" in sig_params:
        kwargs["callback_steps"] = 2
    return kwargs

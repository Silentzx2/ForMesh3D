"""
Hunyuan3D-2.1 Paint worker patcher.
Ensures pkg_resources (from setuptools) is importable before
lightning_fabric/pytorch-lightning loads, which calls
__import__("pkg_resources").declare_namespace(...) at import time.
Isolated inside Hunyuan3D-2.1 Paint's worker/subprocess only.
"""
from __future__ import annotations

import logging
import subprocess
import sys

logger = logging.getLogger(__name__)

__all__ = ["apply_patch"]


def _ensure_pkg_resources() -> None:
    """Make pkg_resources importable so lightning_fabric can import it."""
    try:
        import pkg_resources  # noqa: F401
        return
    except ImportError:
        pass

    # setuptools provides pkg_resources; ensure it's importable.
    try:
        import setuptools  # noqa: F401
        import pkg_resources  # noqa: F401
        return
    except ImportError:
        pass

    # Last resort: install setuptools so pkg_resources becomes available.
    try:
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "--quiet", "setuptools"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        import pkg_resources  # noqa: F401
        logger.info(
            "hunyuan3d_paint patcher: installed setuptools (provides pkg_resources)"
        )
    except Exception as exc:
        logger.warning(
            "hunyuan3d_paint patcher: could not make pkg_resources importable: %s", exc
        )


def _alias_mesh_inpaint_processor() -> None:
    """Bridge top-level site-packages mesh_inpaint_processor into DifferentiableRenderer."""
    try:
        import importlib
        import mesh_inpaint_processor  # type: ignore

        sys.modules.setdefault("DifferentiableRenderer.mesh_inpaint_processor", mesh_inpaint_processor)
        try:
            dr_pkg = importlib.import_module("DifferentiableRenderer")
            if not hasattr(dr_pkg, "mesh_inpaint_processor"):
                setattr(dr_pkg, "mesh_inpaint_processor", mesh_inpaint_processor)
        except ImportError:
            pass
    except ImportError:
        pass


def apply_patch(gpu_id: int | None = None) -> None:
    """Apply Hunyuan3D-2.1 Paint compatibility patches in this worker."""
    _ensure_pkg_resources()
    _alias_mesh_inpaint_processor()

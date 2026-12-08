"""Runtime patches isolated to the Hi3D v1.0 worker."""

from .pre_ampere_sdpa import apply_pre_ampere_patch

__all__ = ["apply_pre_ampere_patch"]

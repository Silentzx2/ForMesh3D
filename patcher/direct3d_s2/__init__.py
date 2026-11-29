"""Worker-local pre-Ampere guard for Direct3D-S2.

Direct3D-S2's sparse attention hard-imports flash_attn at module load and its
SSA Triton kernels require sm >= 80. There is no upstream sdpa fallback for the
sparse path. Fail fast with an actionable message instead of a cryptic import
error or illegal memory access on pre-Ampere GPUs.
"""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


def apply_patch(torch_module: Any = None) -> None:
    """Guard Direct3D-S2 import on pre-Ampere; no-op on sm >= 80."""
    if torch_module is None:
        import torch as torch_module  # type: ignore[no-redef]

    if not getattr(torch_module.cuda, "is_available", lambda: False)():
        return  # CPU path — upstream will handle (or fail on its own terms)

    major, _minor = torch_module.cuda.get_device_capability()
    if major >= 8:
        return  # native flash_attn parity on Ampere+ — no patch

    raise RuntimeError(
        "Direct3D-S2 requires sm >= 80 (Ampere+): its sparse attention hard-imports "
        "flash_attn and its SSA Triton kernels have no pre-Ampere fallback. "
        f"Detected sm_{major}{_minor}. Use an Ampere+ GPU or choose another model."
    )

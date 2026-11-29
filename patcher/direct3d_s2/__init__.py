"""Worker-local pre-Ampere compatibility shim for Direct3D-S2.

Direct3D-S2's sparse attention hard-imports flash_attn at module load. On
pre-Ampere GPUs (sm < 80, e.g. Tesla T4 sm_75) flash_attn has no compatible
kernel, so we install an SDPA-backed flash_attn shim so the import path does
not crash and the pipeline can route sparse attention through sdpa/xformers
(per ATTN_BACKEND / SPARSE_ATTN_BACKEND defaults set by backend/utils/torchvision_fix.py).

Modern GPUs (sm >= 80) are untouched — 100% native flash_attn parity, zero regression.
Pre-Ampere workaround is strictly isolated behind the compute-capability check below.
"""

from __future__ import annotations

import logging
import os
import sys
import types
from typing import Any

logger = logging.getLogger(__name__)


def _is_pre_ampere(torch_module: Any) -> bool:
    """Return True if CUDA is available and the current device is sm < 80."""
    if not getattr(torch_module.cuda, "is_available", lambda: False)():
        return False
    major, _minor = torch_module.cuda.get_device_capability()
    return major < 8


def _install_flash_attn_sdpa_shim(torch_module: Any) -> None:
    """Provide a fake flash_attn module backed by PyTorch SDPA on pre-Ampere GPUs."""
    if getattr(sys.modules.get("flash_attn"), "_direct3d_s2_sdpa_shim", False):
        return

    import torch.nn as nn  # noqa: WPS433  (real torch package in production)
    import torch.nn.functional as F  # noqa: WPS433

    class _SDPAMHA(nn.Module):
        """SDPA drop-in matching flash_attn.modules.mha.MHA parameter names."""

        def __init__(self, embed_dim: int, num_heads: int, **kwargs: Any) -> None:
            super().__init__()
            self.embed_dim = embed_dim
            self.num_heads = num_heads
            self.head_dim = embed_dim // num_heads
            self.Wqkv = nn.Linear(embed_dim, 3 * embed_dim)
            self.out_proj = nn.Linear(embed_dim, embed_dim)

        def forward(self, x: torch.Tensor, **kwargs: Any) -> torch.Tensor:
            bsz, q_len, _ = x.shape
            qkv = self.Wqkv(x).view(bsz, q_len, 3, self.num_heads, self.head_dim)
            q, k, v = (qkv[:, :, i].transpose(1, 2) for i in range(3))
            out = F.scaled_dot_product_attention(q, k, v)
            return self.out_proj(out.transpose(1, 2).contiguous().view(bsz, q_len, self.embed_dim))

    fa_mod = types.ModuleType("flash_attn")
    fa_mod._direct3d_s2_sdpa_shim = True  # type: ignore[attr-defined]
    fa_mod.__path__ = []  # type: ignore[attr-defined]
    fa_mod.flash_attn_func = lambda *a, **kw: None  # type: ignore[assignment]
    fa_mod.flash_attn_varlen_func = lambda *a, **kw: None  # type: ignore[assignment]
    fa_mod.flash_attn_varlen_qkvpacked_func = lambda *a, **kw: None  # type: ignore[assignment]

    modules_mod = types.ModuleType("flash_attn.modules")
    modules_mod.__path__ = []  # type: ignore[attr-defined]
    mha_mod = types.ModuleType("flash_attn.modules.mha")
    mha_mod.__spec__ = None  # type: ignore[assignment]
    mha_mod.MHA = _SDPAMHA  # type: ignore[attr-defined]
    bp_mod = types.ModuleType("flash_attn.bert_padding")
    bp_mod.__spec__ = None  # type: ignore[assignment]
    bp_mod.index_first_axis = lambda *a, **kw: None  # type: ignore[assignment]
    bp_mod.pad_input = lambda *a, **kw: None  # type: ignore[assignment]
    bp_mod.unpad_input = lambda *a, **kw: None  # type: ignore[assignment]

    fa_mod.modules = modules_mod  # type: ignore[attr-defined]
    fa_mod.bert_padding = bp_mod  # type: ignore[attr-defined]
    modules_mod.mha = mha_mod  # type: ignore[attr-defined]

    sys.modules["flash_attn"] = fa_mod
    sys.modules["flash_attn.modules"] = modules_mod
    sys.modules["flash_attn.modules.mha"] = mha_mod
    sys.modules["flash_attn.bert_padding"] = bp_mod

    try:
        import transformers.utils.import_utils as tf_iu

        tf_iu.is_flash_attn_2_available = lambda: False  # type: ignore[assignment]
        tf_iu.is_flash_attn_available = lambda: False  # type: ignore[assignment]
    except Exception:
        pass

    logger.info("direct3d_s2 patcher: installed SDPA flash_attn shim for pre-Ampere GPU")


def apply_patch(torch_module: Any = None) -> None:
    """Guard Direct3D-S2 import on pre-Ampere; no-op on sm >= 80.

    sm >= 80: returns immediately — native flash_attn, no patch.
    sm < 80 : installs SDPA flash_attn shim and lets the pipeline proceed
              with sdpa/xformers attention backends instead of hard-failing.
    """
    if torch_module is None:
        import torch as torch_module  # type: ignore[no-redef]

    if not _is_pre_ampere(torch_module):
        return  # CPU or Ampere+ — native path, no patch

    os.environ.setdefault("ATTN_BACKEND", "sdpa")
    os.environ.setdefault("SPARSE_ATTN_BACKEND", "xformers")
    _install_flash_attn_sdpa_shim(torch_module)

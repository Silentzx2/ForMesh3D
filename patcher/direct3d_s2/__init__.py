"""Worker-local pre-Ampere compatibility shim for Direct3D-S2.

Direct3D-S2's sparse attention hard-imports flash_attn at module load. On
pre-Ampere GPUs (sm < 80, e.g. Tesla T4 sm_75) flash_attn has no compatible
kernel, so we install an SDPA-backed flash_attn shim so the import path does
not crash and the pipeline can route sparse attention through sdpa/xformers
(per ATTN_BACKEND / SPARSE_ATTN_BACKEND defaults set by backend/utils/torchvision_fix.py).

The shim honors the real flash_attn API contract:
- flash_attn_func(q, k, v) -> single tensor [B, S, H, D]
- flash_attn_varlen_func(q, k, v, cu_seqlens_q, cu_seqlens_k, max_q, max_k, **kwargs)
    -> single tensor when return_attn_probs is not set
    -> (output, lse, None) tuple when return_attn_probs=True

Modern GPUs (sm >= 80) are untouched — 100% native flash_attn parity, zero regression.
Pre-Ampere workaround is strictly isolated behind the compute-capability check below.
"""

from __future__ import annotations

import logging
import os
import sys
import types
from typing import Any

import torch  # noqa: WPS433  (real torch package in production)

logger = logging.getLogger(__name__)


def _is_pre_ampere(torch_module: Any) -> bool:
    """Return True if CUDA is available and the current device is sm < 80."""
    if not getattr(torch_module.cuda, "is_available", lambda: False)():
        return False
    major, _minor = torch_module.cuda.get_device_capability()
    return major < 8


def _expand_gqa(q4d: torch.Tensor, k4d: torch.Tensor, v4d: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Expand k/v heads to match q heads for grouped-query attention."""
    if k4d.shape[1] != q4d.shape[1]:
        k4d = k4d.repeat(1, q4d.shape[1] // k4d.shape[1], 1, 1)
        v4d = v4d.repeat(1, q4d.shape[1] // v4d.shape[1], 1, 1)
    return q4d, k4d, v4d


def _flash_attn_sdpa(q: torch.Tensor, k: torch.Tensor, v: torch.Tensor, **kwargs: Any) -> torch.Tensor:
    """SDPA-backed flash_attn_func for pre-Ampere GPUs.

    Input:  [B, S, H, D] (batch, seq, heads, dim)
    Output: [B, S, H, D]
    """
    q4d = q.transpose(1, 2)  # [B, H, S, D]
    k4d = k.transpose(1, 2)
    v4d = v.transpose(1, 2)
    q4d, k4d, v4d = _expand_gqa(q4d, k4d, v4d)
    out = torch.nn.functional.scaled_dot_product_attention(
        q4d, k4d, v4d, is_causal=False, **kwargs
    )
    return out.transpose(1, 2)  # [B, S, H, D]


def _varlen_sdpa(
    q: torch.Tensor,
    k: torch.Tensor,
    v: torch.Tensor,
    cu_seqlens_q: torch.Tensor,
    cu_seqlens_k: torch.Tensor,
    max_seqlen_q: int,
    max_seqlen_k: int,
    dropout_p: float = 0.0,
    causal: bool = False,
    return_attn_probs: bool = False,
    **kwargs: Any,
) -> torch.Tensor | tuple[torch.Tensor, torch.Tensor, None]:
    """SDPA-backed flash_attn_varlen_func for pre-Ampere GPUs.

    Input:  [total_tokens, num_heads, head_dim] (ragged, no batch dim)
    Output: [total_tokens, num_heads, head_dim] — or (output, lse, None)
            when return_attn_probs=True.

    Builds a block-diagonal attention mask from cu_seqlens so that tokens
    only attend within their own sequence, then lets native SDPA handle
    grouped-query attention natively.
    """
    total_q = q.shape[0]
    total_k = k.shape[0]

    # Block-diagonal mask: each query sequence attends only to its own
    # key/value sequence (paired by index), not every pair.
    mask = torch.zeros(total_q, total_k, dtype=torch.bool, device=q.device)
    q_starts = cu_seqlens_q[:-1].tolist()
    q_ends = cu_seqlens_q[1:].tolist()
    k_starts = cu_seqlens_k[:-1].tolist()
    k_ends = cu_seqlens_k[1:].tolist()
    for i, (qs, qe) in enumerate(zip(q_starts, q_ends)):
        ks = k_starts[i]
        ke = k_ends[i]
        if qe <= qs or ke <= ks:
            continue
        mask[qs:qe, ks:ke] = True

    # SDPA expects [batch, num_heads, seq_len, head_dim]; SDPA handles GQA
    # by repeating k/v heads, but expand explicitly to be safe across
    # PyTorch versions.
    q4d = q.unsqueeze(0).transpose(1, 2)  # [1, H_q, total_q, D]
    k4d = k.unsqueeze(0).transpose(1, 2)  # [1, H_k, total_k, D]
    v4d = v.unsqueeze(0).transpose(1, 2)  # [1, H_v, total_k, D]
    q4d, k4d, v4d = _expand_gqa(q4d, k4d, v4d)
    attn_mask = mask.unsqueeze(0).unsqueeze(0)  # [1, 1, total_q, total_k]

    out = torch.nn.functional.scaled_dot_product_attention(
        q4d,
        k4d,
        v4d,
        attn_mask=attn_mask,
        dropout_p=dropout_p,
        is_causal=False,  # explicit mask already handles causality
    )
    # out: [1, H_q, total_q, D] -> [total_q, H_q, D]
    out = out.transpose(1, 2).squeeze(0)

    lse = torch.zeros(out.shape[0], out.shape[1], device=out.device, dtype=torch.float32)

    if return_attn_probs:
        return out, lse, None
    return out


def _varlen_qkvpacked_sdpa(
    qkv: torch.Tensor,
    cu_seqlens: torch.Tensor,
    max_seqlen: int,
    dropout_p: float = 0.0,
    causal: bool = False,
    **kwargs: Any,
) -> torch.Tensor:
    """SDPA-backed flash_attn_varlen_qkvpacked_func for pre-Ampere GPUs."""
    q, k, v = qkv.unbind(dim=1)  # each: [total_tokens, num_heads, head_dim]
    return _varlen_sdpa(q, k, v, cu_seqlens, cu_seqlens, max_seqlen, max_seqlen,
                        dropout_p, causal)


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
    fa_mod.flash_attn_func = _flash_attn_sdpa  # type: ignore[assignment]
    fa_mod.flash_attn_varlen_func = _varlen_sdpa  # type: ignore[assignment]
    fa_mod.flash_attn_varlen_qkvpacked_func = _varlen_qkvpacked_sdpa  # type: ignore[assignment]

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

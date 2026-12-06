"""Worker-local pre-Ampere (sm < 80) SDPA fallback shim for Hi3D v1.0 (sparc3d).

Modern GPUs (sm >= 80) are completely untouched and use native flash_attn.
"""

from __future__ import annotations

import importlib.machinery
import logging
import sys
import types
from typing import Any, Optional

import torch
import torch.nn.functional as F

logger = logging.getLogger(__name__)


def _is_pre_ampere(torch_module: Any = torch, gpu_idx: Optional[int] = None) -> bool:
    """Return True iff CUDA is available and target GPU compute capability is < 8.0."""
    if not getattr(torch_module.cuda, "is_available", lambda: False)():
        return False
    idx = gpu_idx if gpu_idx is not None else torch_module.cuda.current_device()
    major, _minor = torch_module.cuda.get_device_capability(idx)
    return major < 8


def _varlen_sdpa(q_seq: torch.Tensor, k_seq: torch.Tensor, v_seq: torch.Tensor, cu_q: torch.Tensor, cu_k: torch.Tensor, scale: Optional[float], dropout_p: float = 0.0, causal: bool = False) -> torch.Tensor:
    # shortcut: shim lacks dropout/causal support; raise rather than silently produce wrong attention -> upgrade: implement masked chunked SDPA or require flash_attn>=2
    if dropout_p and dropout_p > 0:
        raise ValueError("pre-Ampere SDPA shim does not support dropout_p > 0")
    if causal:
        raise ValueError("pre-Ampere SDPA shim does not support causal attention")
    outs = []
    for i in range(len(cu_q) - 1):
        qs, qe = int(cu_q[i]), int(cu_q[i + 1])
        ks, ke = int(cu_k[i]), int(cu_k[i + 1])
        if qe <= qs:
            continue
        qi = q_seq[qs:qe].transpose(0, 1).unsqueeze(0)
        ki = k_seq[ks:ke].transpose(0, 1).unsqueeze(0)
        vi = v_seq[ks:ke].transpose(0, 1).unsqueeze(0)
        oi = F.scaled_dot_product_attention(qi, ki, vi, scale=scale)
        outs.append(oi.squeeze(0).transpose(0, 1))
    return torch.cat(outs, dim=0) if outs else q_seq.new_empty((0, q_seq.shape[1], q_seq.shape[2]))


def flash_attn_varlen_qkvpacked_func(
    qkv: torch.Tensor,
    cu_seqlens: torch.Tensor,
    max_seqlen: int,
    dropout_p: float = 0.0,
    softmax_scale: Optional[float] = None,
    **kwargs: Any,
) -> torch.Tensor:
    if dropout_p and dropout_p > 0:
        raise ValueError("pre-Ampere SDPA shim does not support dropout_p > 0")
    if kwargs.get("causal", False):
        raise ValueError("pre-Ampere SDPA shim does not support causal attention")
    return _varlen_sdpa(qkv[:, 0], qkv[:, 1], qkv[:, 2], cu_seqlens, cu_seqlens, softmax_scale, dropout_p=dropout_p, causal=False)


def flash_attn_varlen_kvpacked_func(
    q: torch.Tensor,
    kv: torch.Tensor,
    cu_seqlens_q: torch.Tensor,
    cu_seqlens_k: torch.Tensor,
    max_seqlen_q: int,
    max_seqlen_k: int,
    dropout_p: float = 0.0,
    softmax_scale: Optional[float] = None,
    **kwargs: Any,
) -> torch.Tensor:
    if dropout_p and dropout_p > 0:
        raise ValueError("pre-Ampere SDPA shim does not support dropout_p > 0")
    if kwargs.get("causal", False):
        raise ValueError("pre-Ampere SDPA shim does not support causal attention")
    return _varlen_sdpa(q, kv[:, 0], kv[:, 1], cu_seqlens_q, cu_seqlens_k, softmax_scale, dropout_p=dropout_p, causal=False)


def apply_pre_ampere_patch(gpu_idx: Optional[int] = None) -> bool:
    """Install worker-local flash_attn SDPA shim only on pre-Ampere (sm < 80) GPUs."""
    if not _is_pre_ampere(torch, gpu_idx):
        return False
    # Make flash_attn a package stub so transformers (which checks find_spec then
    # tries from flash_attn.bert_padding import ...) does not crash with
    # "'flash_attn' is not a package". Modern GPUs (sm >= 80) are untouched.
    shim = types.ModuleType("flash_attn")
    shim.__spec__ = importlib.machinery.ModuleSpec("flash_attn", None)
    shim.__path__ = []  # package with no real submodules
    shim.flash_attn_varlen_qkvpacked_func = flash_attn_varlen_qkvpacked_func  # type: ignore[attr-defined]
    shim.flash_attn_varlen_kvpacked_func = flash_attn_varlen_kvpacked_func  # type: ignore[attr-defined]
    # Stub names that transformers.modeling_flash_attention_utils imports at
    # module load; pre-Ampere never reaches real flash attention (we use SDPA
    # via the shim), so these are safe no-op placeholders.
    shim.flash_attn_func = lambda *args, **kwargs: (_ for _ in ()).throw(
        NotImplementedError("flash_attn_func is not supported on pre-Ampere; Hi3D uses SDPA shim")
    )  # type: ignore[attr-defined]
    shim.flash_attn_varlen_func = lambda *args, **kwargs: (_ for _ in ()).throw(
        NotImplementedError("flash_attn_varlen_func is not supported on pre-Ampere; Hi3D uses SDPA shim")
    )  # type: ignore[attr-defined]

    # Stub for flash_attn.bert_padding used by transformers.modeling_flash_attention_utils
    bert_padding = types.ModuleType("flash_attn.bert_padding")
    bert_padding.__spec__ = importlib.machinery.ModuleSpec("flash_attn.bert_padding", None)
    bert_padding.index_first_axis = lambda tensor, indices: tensor  # type: ignore[attr-defined]
    bert_padding.pad_input = lambda tensor, indices, batch, seq_len: tensor  # type: ignore[attr-defined]
    bert_padding.unpad_input = lambda tensor, indices, batch, seq_len: tensor  # type: ignore[attr-defined]

    sys.modules["flash_attn"] = shim
    sys.modules["flash_attn.bert_padding"] = bert_padding
    logger.info("Hi3D pre-Ampere (sm < 80) SDPA flash_attn shim enabled for GPU %s", gpu_idx)
    return True

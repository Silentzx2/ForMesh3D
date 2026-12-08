from __future__ import annotations

import pytest

torch = pytest.importorskip("torch")
import torch.nn.functional as F  # noqa: E402

from patcher.hi3d.pre_ampere_sdpa import (
    _is_pre_ampere,
    apply_pre_ampere_patch,
    flash_attn_varlen_kvpacked_func,
    flash_attn_varlen_qkvpacked_func,
)


def test_is_pre_ampere_false_on_cpu():
    assert _is_pre_ampere(torch) is False


def test_apply_patch_noop_on_non_pre_ampere():
    import sys

    before = "flash_attn" in sys.modules
    assert apply_pre_ampere_patch() is False
    assert ("flash_attn" in sys.modules) == before


def test_qkvpacked_matches_native_sdpa():
    torch.manual_seed(0)
    qkv = torch.randn(6, 3, 2, 4)
    cu = torch.tensor([0, 3, 6], dtype=torch.int32)
    expected = F.scaled_dot_product_attention(
        qkv[:, 0].transpose(0, 1).unsqueeze(0),
        qkv[:, 1].transpose(0, 1).unsqueeze(0),
        qkv[:, 2].transpose(0, 1).unsqueeze(0),
    ).squeeze(0).transpose(0, 1)
    actual = flash_attn_varlen_qkvpacked_func(qkv, cu, max_seqlen=3)
    assert torch.allclose(actual, expected, atol=1e-5, rtol=1e-5)


def test_kvpacked_matches_native_sdpa():
    torch.manual_seed(0)
    q = torch.randn(6, 2, 4)
    kv = torch.randn(2, 3, 2, 4)
    cu_q = torch.tensor([0, 3, 6], dtype=torch.int32)
    cu_k = torch.tensor([0, 3, 6], dtype=torch.int32)
    expected = F.scaled_dot_product_attention(
        q.transpose(0, 1).unsqueeze(0),
        kv[:, 0].transpose(0, 1).unsqueeze(0),
        kv[:, 1].transpose(0, 1).unsqueeze(0),
    ).squeeze(0).transpose(0, 1)
    actual = flash_attn_varlen_kvpacked_func(q, kv, cu_q, cu_k, max_seqlen_q=3, max_seqlen_k=3)
    assert torch.allclose(actual, expected, atol=1e-5, rtol=1e-5)


def test_qkvpacked_rejects_dropout_gt_zero():
    qkv = torch.randn(3, 3, 2, 4)
    cu = torch.tensor([0, 3], dtype=torch.int32)
    with pytest.raises(ValueError, match="dropout_p > 0"):
        flash_attn_varlen_qkvpacked_func(qkv, cu, max_seqlen=3, dropout_p=0.1)


def test_kvpacked_rejects_dropout_gt_zero():
    q = torch.randn(3, 2, 4)
    kv = torch.randn(1, 3, 2, 4)
    cu_q = torch.tensor([0, 3], dtype=torch.int32)
    cu_k = torch.tensor([0, 3], dtype=torch.int32)
    with pytest.raises(ValueError, match="dropout_p > 0"):
        flash_attn_varlen_kvpacked_func(q, kv, cu_q, cu_k, max_seqlen_q=3, max_seqlen_k=3, dropout_p=0.1)


def test_qkvpacked_rejects_causal():
    qkv = torch.randn(3, 3, 2, 4)
    cu = torch.tensor([0, 3], dtype=torch.int32)
    with pytest.raises(ValueError, match="causal"):
        flash_attn_varlen_qkvpacked_func(qkv, cu, max_seqlen=3, causal=True)


def test_kvpacked_rejects_causal():
    q = torch.randn(3, 2, 4)
    kv = torch.randn(1, 3, 2, 4)
    cu_q = torch.tensor([0, 3], dtype=torch.int32)
    cu_k = torch.tensor([0, 3], dtype=torch.int32)
    with pytest.raises(ValueError, match="causal"):
        flash_attn_varlen_kvpacked_func(q, kv, cu_q, cu_k, max_seqlen_q=3, max_seqlen_k=3, causal=True)

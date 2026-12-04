"""Direct3D-S2 pre-Ampere patcher tests.

Covers: sm >= 80 is a no-op (native path untouched); pre-Ampere installs the
SDPA flash_attn shim instead of raising. Loads the patcher module by AST so the
test does not require torch at import time.
"""

from __future__ import annotations

import ast
import os
import sys
import types
import unittest
from pathlib import Path

_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if _BACKEND_ROOT not in sys.path:
    sys.path.insert(0, _BACKEND_ROOT)

_SRC = Path(_BACKEND_ROOT).parent / "patcher" / "direct3d_s2" / "__init__.py"
_tree = ast.parse(_SRC.read_text(), filename=str(_SRC))
_wanted = [n for n in _tree.body if isinstance(n, (ast.FunctionDef, ast.Assign, ast.AnnAssign, ast.Import, ast.ImportFrom))]
_module = ast.Module(body=_wanted, type_ignores=[])
ast.fix_missing_locations(_module)

# Minimal torch stand-in so the patcher source compiles/execs without torch installed.
_fake_torch = types.ModuleType("torch")
_fake_cuda = types.ModuleType("torch.cuda")
_fake_cuda.is_available = lambda: False
_fake_cuda.get_device_capability = lambda: (8, 0)
_fake_torch.cuda = _fake_cuda
sys.modules["torch"] = _fake_torch

ns: dict = {}
exec(compile(_module, str(_SRC), "exec"), ns)
apply_patch = ns["apply_patch"]
_is_pre_ampere = ns["_is_pre_ampere"]


def _make_torch(major: int, minor: int = 0, cuda_available: bool = True) -> types.ModuleType:
    torch = types.ModuleType("torch")
    cuda = types.ModuleType("torch.cuda")
    cuda.is_available = lambda: cuda_available
    cuda.get_device_capability = lambda: (major, minor)
    torch.cuda = cuda
    nn = types.ModuleType("torch.nn")

    class _Module:
        pass

    nn.Module = _Module
    torch.nn = nn
    sys.modules["torch.nn"] = nn
    f = types.ModuleType("torch.nn.functional")

    def _sdpa(q, k, v, **kwargs):
        return q

    f.scaled_dot_product_attention = _sdpa
    torch.nn.functional = f
    sys.modules["torch.nn.functional"] = f
    return torch


class Direct3DS2PatcherTest(unittest.TestCase):
    def test_sm_80_is_noop_native_path(self) -> None:
        torch = _make_torch(8, 0)
        # Remove any shim left by a previous test so we can verify no re-install.
        for key in ("flash_attn", "flash_attn.modules", "flash_attn.modules.mha", "flash_attn.bert_padding"):
            sys.modules.pop(key, None)
        apply_patch(torch)
        # No flash_attn shim installed; sm >= 80 is a pure no-op.
        self.assertNotIn("flash_attn", sys.modules)

    def test_sm_75_pre_ampere_installs_shim(self) -> None:
        torch = _make_torch(7, 5)
        apply_patch(torch)
        self.assertIn("flash_attn", sys.modules)
        fa = sys.modules["flash_attn"]
        self.assertTrue(getattr(fa, "_direct3d_s2_sdpa_shim", False))
        self.assertIsNotNone(fa.flash_attn_func)
        self.assertIsNotNone(fa.flash_attn_varlen_func)
        self.assertIsNotNone(sys.modules["flash_attn.modules.mha"].MHA)
        self.assertEqual(os.environ.get("ATTN_BACKEND"), "sdpa")
        self.assertEqual(os.environ.get("SPARSE_ATTN_BACKEND"), "xformers")

    def test_sm_70_pre_ampere_installs_shim(self) -> None:
        torch = _make_torch(7, 0)
        apply_patch(torch)
        self.assertTrue(sys.modules["flash_attn"]._direct3d_s2_sdpa_shim)

    def test_cpu_is_noop(self) -> None:
        torch = _make_torch(8, 0, cuda_available=False)
        apply_patch(torch)
        self.assertNotIn("flash_attn", sys.modules)

    def test_is_pre_ampere_sm80_false(self) -> None:
        torch = _make_torch(8, 0)
        self.assertFalse(_is_pre_ampere(torch))

    def test_is_pre_ampere_sm75_true(self) -> None:
        torch = _make_torch(7, 5)
        self.assertTrue(_is_pre_ampere(torch))

    def test_shim_is_idempotent(self) -> None:
        torch = _make_torch(7, 5)
        apply_patch(torch)
        first = sys.modules["flash_attn"]
        apply_patch(torch)
        self.assertIs(sys.modules["flash_attn"], first)


if __name__ == "__main__":
    unittest.main()

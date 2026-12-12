"""PartUV adapter contract tests."""
import sys
from pathlib import Path

import pytest

backend_root = Path(__file__).resolve().parents[1]
if str(backend_root) not in sys.path:
    sys.path.insert(0, str(backend_root))

pytest.importorskip("torch")


def test_partuv_adapter_exposes_blender_binary_helper():
    """Packing uses find_blender_binary; it must be imported, not just referenced."""
    import backend.adapters.partuv.partuv_adapter as partuv_adapter

    assert callable(partuv_adapter.find_blender_binary)


def test_suppress_native_stdout_hides_fd_writes(capfd):
    """Vendored C++ prints bypass sys.stdout; fd-level capture must stay quiet."""
    import os

    from backend.adapters.partuv.partuv_adapter import _suppress_native_stdout

    with _suppress_native_stdout():
        os.write(1, b"PART: 1 created with charts: 2\n")
    os.write(1, b"visible\n")

    out, _ = capfd.readouterr()
    assert "PART: 1 created" not in out
    assert "visible" in out

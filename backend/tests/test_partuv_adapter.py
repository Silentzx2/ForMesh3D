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


def test_blender_pack_command_normalizes_argv(tmp_path):
    """Blender passes its own flags in sys.argv; pack_blender.py's argparse needs it trimmed."""
    from backend.adapters.partuv.partuv_adapter import _blender_pack_command

    script = Path("/opt/partuv/pack_blender.py")
    cmd = _blender_pack_command("/usr/bin/blender", script, tmp_path)

    expr = cmd[cmd.index("--python-expr") + 1]
    assert "sys.argv" in expr and str(tmp_path) in expr
    assert cmd[cmd.index("--python") + 1] == str(script)

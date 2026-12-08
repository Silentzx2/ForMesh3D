from __future__ import annotations

import base64

import pytest
from fastmcp.exceptions import ToolError

from formesh_mcp.tools.assets import _decode_image


def test_png_upload_signature_is_checked() -> None:
    png_header = b"\x89PNG\r\n\x1a\n" + b"payload"
    name, decoded, content_type = _decode_image(
        "source.png", base64.b64encode(png_header).decode("ascii")
    )
    assert name == "source.png"
    assert decoded == png_header
    assert content_type == "image/png"


def test_wrong_image_signature_is_rejected() -> None:
    with pytest.raises(ToolError):
        _decode_image("source.png", base64.b64encode(b"not a png").decode("ascii"))


def test_path_filename_is_rejected() -> None:
    with pytest.raises(ToolError):
        _decode_image("../source.png", base64.b64encode(b"x").decode("ascii"))

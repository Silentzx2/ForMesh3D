from __future__ import annotations

import base64

import pytest
from fastmcp.exceptions import ToolError

from tools.assets import MAX_IMAGE_UPLOAD_BYTES, _decode_image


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



def test_upload_limit_fits_fastmcp_default_request_body() -> None:
    encoded_size = ((MAX_IMAGE_UPLOAD_BYTES + 2) // 3) * 4
    assert encoded_size + 4096 < 4 * 1024 * 1024


def test_oversized_image_is_rejected_before_backend_upload() -> None:
    content = b"\x89PNG\r\n\x1a\n" + b"x" * (MAX_IMAGE_UPLOAD_BYTES - 7)
    encoded = base64.b64encode(content).decode("ascii")
    with pytest.raises(ToolError, match="2 MiB"):
        _decode_image("source.png", encoded)


def test_control_characters_in_filename_are_rejected() -> None:
    with pytest.raises(ToolError):
        _decode_image("source\x00.png", base64.b64encode(b"\x89PNG\r\n\x1a\n").decode("ascii"))


def test_exact_upload_limit_is_accepted() -> None:
    content = b"\x89PNG\r\n\x1a\n" + b"x" * (MAX_IMAGE_UPLOAD_BYTES - 8)
    _, decoded, _ = _decode_image(
        "source.png", base64.b64encode(content).decode("ascii")
    )
    assert len(decoded) == MAX_IMAGE_UPLOAD_BYTES

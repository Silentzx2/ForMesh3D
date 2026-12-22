"""Core module for ForMesh3D backend."""

import json
from pathlib import Path

_PACKAGE_JSON = Path(__file__).resolve().parents[2] / "package.json"
with _PACKAGE_JSON.open(encoding="utf-8") as package_file:
    _PACKAGE_METADATA = json.load(package_file)

__version__ = _PACKAGE_METADATA["version"]
if not isinstance(__version__, str) or not __version__.strip():
    raise ValueError(f"Invalid application version in {_PACKAGE_JSON}")

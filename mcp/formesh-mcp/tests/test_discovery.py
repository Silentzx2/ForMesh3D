from __future__ import annotations

from tools.discovery import sanitize_model_list
from tools.common import safe_error


def test_model_list_does_not_expose_local_model_paths() -> None:
    result = sanitize_model_list(
        {
            "api_version": "1",
            "available_models": {"image_to_3d": ["model-a"]},
            "model_details": {
                "model-a": {
                    "id": "model-a",
                    "feature": "image_to_3d",
                    "status": "ready",
                    "model_path": "/app/backend/pretrained/model-a",
                }
            },
        }
    )
    assert result["model_details"]["model-a"]["id"] == "model-a"
    assert "model_path" not in result["model_details"]["model-a"]



def test_sensitive_operation_errors_are_redacted() -> None:
    assert safe_error("Authorization Bearer very-secret") == (
        "The operation failed. Inspect the ForMesh3D UI for details."
    )
    assert safe_error("token=very-secret") == (
        "The operation failed. Inspect the ForMesh3D UI for details."
    )


def test_password_errors_are_redacted() -> None:
    assert safe_error("password=private-value") == (
        "The operation failed. Inspect the ForMesh3D UI for details."
    )

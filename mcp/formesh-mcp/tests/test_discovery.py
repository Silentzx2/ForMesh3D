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


def test_resource_status_exposes_scheduler_capacity_without_internal_fields() -> None:
    from tools.discovery import sanitize_resource_status

    result = sanitize_resource_status(
        {
            "scheduler": {"running": True},
            "resources": {
                "cpu_count": 16,
                "cpu_threads_per_worker": 8,
                "gpu_capacity": [
                    {
                        "id": 0,
                        "name": "GPU 0",
                        "total_mb": 24000,
                        "free_mb": 18000,
                        "available_mb": 16000,
                        "private_path": "/do/not/expose",
                    }
                ],
            },
        }
    )

    assert result["available"] is True
    assert result["gpu_capacity"] == [
        {
            "id": 0,
            "name": "GPU 0",
            "total_mb": 24000,
            "free_mb": 18000,
            "available_mb": 16000,
        }
    ]
    assert "private_path" not in str(result)


def test_resource_status_does_not_claim_a_stopped_scheduler_is_available() -> None:
    from tools.discovery import sanitize_resource_status

    result = sanitize_resource_status(
        {"scheduler": {"running": False, "error": "private detail"}}
    )

    assert result["available"] is False
    assert result["scheduler_running"] is False
    assert "private detail" not in str(result)


def test_resource_status_degrades_when_capacity_is_not_exposed() -> None:
    from tools.discovery import sanitize_resource_status

    for payload in (
        {"scheduler": {"running": True}},
        {"scheduler": {"running": True}, "resources": {"gpu_capacity": None}},
    ):
        result = sanitize_resource_status(payload)

        assert result["available"] is False
        assert result["scheduler_running"] is True
        assert result["gpu_capacity"] == []
        assert result["message"]

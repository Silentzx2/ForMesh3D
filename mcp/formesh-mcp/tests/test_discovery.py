from __future__ import annotations

from formesh_mcp.tools.discovery import sanitize_model_list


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

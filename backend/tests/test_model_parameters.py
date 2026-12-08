from __future__ import annotations

import math
from pathlib import Path

import pytest
import yaml

from core.config import load_models_config
from core.model_parameters import (
    build_parameter_defaults,
    load_parameter_schema,
    validate_explicit_model_parameters,
    validate_model_parameter_inputs,
    validate_parameter_schema,
)


def _schema():
    return validate_parameter_schema({
        "steps": {"type": "integer", "default": 20, "min": 1, "max": 50, "step": 1, "widget": "slider", "owner": "model"},
        "sampler.guidance": {"type": "number", "default": 7.5, "min": 0.0, "max": 20.0, "step": 0.5, "widget": "slider", "owner": "model"},
        "enabled": {"type": "boolean", "default": True, "widget": "toggle", "owner": "model"},
        "mode": {"type": "string", "default": "fast", "options": ["fast", "quality"], "widget": "select", "owner": "model"},
    })


def test_defaults_build_nested_paths():
    assert build_parameter_defaults(_schema()) == {
        "steps": 20,
        "sampler": {"guidance": 7.5},
        "enabled": True,
        "mode": "fast",
    }


def test_false_zero_and_empty_string_are_explicit_values():
    schema = validate_parameter_schema({
        "count": {"type": "integer", "default": 3, "min": 0, "max": 10, "widget": "number", "owner": "model"},
        "ratio": {"type": "number", "default": 0.5, "min": 0, "max": 1, "widget": "slider", "owner": "model"},
        "enabled": {"type": "boolean", "default": True, "widget": "toggle", "owner": "model"},
        "label": {"type": "string", "default": "default", "widget": "text", "owner": "model"},
    })
    result = validate_model_parameter_inputs({"count": 0, "ratio": 0, "enabled": False, "label": ""}, schema, "test")
    assert result["count"] == 0 and result["ratio"] == 0
    assert result["enabled"] is False and result["label"] == ""


def test_nested_model_parameters_are_applied():
    result = validate_model_parameter_inputs({"model_parameters": {"sampler": {"guidance": 9.0}}}, _schema(), "test")
    assert result["sampler"]["guidance"] == 9.0 and result["steps"] == 20
    assert "model_parameters" not in result


def test_dotted_and_nested_explicit_parameters_behave_identically():
    dotted = validate_explicit_model_parameters({"sampler.guidance": 11.0}, _schema(), "test")
    nested = validate_explicit_model_parameters({"sampler": {"guidance": 11.0}}, _schema(), "test")
    assert dotted == nested == {"sampler": {"guidance": 11.0}}


def test_unknown_explicit_parameter_is_rejected():
    with pytest.raises(ValueError, match="unknown parameters"):
        validate_model_parameter_inputs({"model_parameters": {"not_supported": 1}}, _schema(), "test")


def test_empty_nested_object_is_rejected():
    with pytest.raises(ValueError, match="empty object"):
        validate_explicit_model_parameters({"sampler": {}}, _schema(), "test")


@pytest.mark.parametrize("value", [True, 1.5, "20", None])
def test_integer_type_is_strict(value):
    with pytest.raises(ValueError):
        validate_model_parameter_inputs({"steps": value}, _schema(), "test")


@pytest.mark.parametrize("bad_num", [math.nan, math.inf, -math.inf])
def test_non_finite_numbers_are_rejected(bad_num):
    with pytest.raises(ValueError, match="finite"):
        validate_model_parameter_inputs({"sampler": {"guidance": bad_num}}, _schema(), "test")


def test_bounds_and_options_are_enforced():
    with pytest.raises(ValueError, match="at most"):
        validate_model_parameter_inputs({"steps": 51}, _schema(), "test")
    with pytest.raises(ValueError, match="at least"):
        validate_model_parameter_inputs({"steps": 0}, _schema(), "test")
    with pytest.raises(ValueError, match="one of"):
        validate_model_parameter_inputs({"mode": "invalid"}, _schema(), "test")


def test_conflicting_nested_paths_are_rejected():
    with pytest.raises(ValueError, match="Conflicting parameter paths"):
        validate_parameter_schema({
            "sampler": {"type": "string", "default": "x", "widget": "text", "owner": "model"},
            "sampler.steps": {"type": "integer", "default": 10, "widget": "number", "owner": "model"},
        })


def test_path_security_duplicate_keys_and_version_validation(tmp_path):
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    outside = tmp_path / "outside.yaml"
    outside.write_text("schema_version: 1\nparameters: {}\n", encoding="utf-8")

    for unsafe in ("/etc/passwd", "../outside.yaml", "models/../outside.yaml", "models/sub/a.yaml", "models/bad.json"):
        with pytest.raises(ValueError):
            load_parameter_schema(tmp_path, "m", unsafe)

    symlink_file = models_dir / "link.yaml"
    symlink_file.symlink_to(outside)
    with pytest.raises(ValueError, match="symlink"):
        load_parameter_schema(tmp_path, "m", "models/link.yaml")

    dup_file = models_dir / "dup.yaml"
    dup_file.write_text("schema_version: 1\nparameters:\n  steps:\n    type: integer\n    default: 1\n    widget: number\n    owner: model\n  steps:\n    type: integer\n    default: 2\n    widget: number\n    owner: model\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Duplicate YAML key"):
        load_parameter_schema(tmp_path, "m", "models/dup.yaml")

    bad_ver = models_dir / "v2.yaml"
    bad_ver.write_text("schema_version: 2\nparameters: {}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Unsupported parameter schema version"):
        load_parameter_schema(tmp_path, "m", "models/v2.yaml")


def test_alias_inherits_or_overrides_parameter_schema(tmp_path):
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    (models_dir / "base.yaml").write_text(
        "schema_version: 1\nparameters:\n  steps:\n    type: integer\n    default: 12\n    widget: number\n    owner: model\n",
        encoding="utf-8",
    )
    (models_dir / "override.yaml").write_text("schema_version: 1\nparameters: {}\n", encoding="utf-8")
    manifest = tmp_path / "models.yaml"
    manifest.write_text(
        yaml.safe_dump({
            "image_to_3d": {
                "base_model": {
                    "parameter_file": "models/base.yaml",
                    "adapter": {"module": "adapters.example", "class": "ExampleAdapter"},
                    "vram_requirement": 1024,
                    "supported_inputs": ["image"],
                    "supported_outputs": ["glb"],
                },
                "shared_alias": {"alias_of": "base_model"},
                "override_alias": {"alias_of": "base_model", "parameter_file": "models/override.yaml"},
            }
        }),
        encoding="utf-8",
    )
    parsed = load_models_config(str(manifest))["image_to_3d"]
    assert parsed["shared_alias"].default_parameters == {"steps": 12}
    assert parsed["override_alias"].default_parameters == {}


def test_production_registry_and_isolated_yamls_match_one_to_one():
    config_dir = Path(__file__).resolve().parents[1] / "config"
    raw = yaml.safe_load((config_dir / "models.yaml").read_text(encoding="utf-8"))
    referenced = set()
    for models in raw.values():
        for model_id, cfg in models.items():
            assert "default_parameters" not in cfg, model_id
            assert "parameter_ui" not in (cfg.get("capabilities") or {}), model_id
            assert cfg.get("parameter_file"), model_id
            referenced.add((config_dir / cfg["parameter_file"]).resolve())
    actual = {p.resolve() for p in (config_dir / "models").glob("*.yaml") if p.name != "example.yaml"}
    assert referenced == actual
    parsed = load_models_config(str(config_dir / "models.yaml"))
    assert sum(len(m) for m in parsed.values()) == 23


def test_router_parameter_validation_fails_fast_with_422():
    from types import SimpleNamespace
    from fastapi import HTTPException
    from api.dependencies import validate_router_model_parameters

    scheduler = SimpleNamespace(model_configs={"test_model": {"parameters": _schema()}})
    assert validate_router_model_parameters("image_to_3d", "test_model", {"steps": 25, "enabled": False}, scheduler) == {
        "steps": 25,
        "enabled": False,
    }
    for bad in (
        {"unknown": 1},
        {"steps": 99},
        {"steps": "20"},
        {"steps": None},
        {"mode": "invalid"},
    ):
        with pytest.raises(HTTPException) as exc:
            validate_router_model_parameters("image_to_3d", "test_model", bad, scheduler)
        assert exc.value.status_code == 422


def test_adapter_path_remaps_top_level_canonical_input():
    schema = validate_parameter_schema({
        "steps": {
            "type": "integer",
            "default": 20,
            "min": 1,
            "max": 50,
            "widget": "number",
            "owner": "model",
            "adapter_path": "sampler.steps",
        }
    })
    out = validate_model_parameter_inputs({"steps": 33}, schema, "test")
    assert out == {"sampler": {"steps": 33}}


def test_http_endpoints_fail_fast_with_422_on_invalid_model_parameters(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.dependencies import get_scheduler, verify_api_key
    from api.routers import mesh_retopology, mesh_uv_unwrapping, motion_generation

    mesh_file = tmp_path / "mesh.obj"
    mesh_file.write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", encoding="utf-8")
    monkeypatch.setattr("core.utils.file_utils.resolve_server_file_path", lambda p: p)

    class _DummyScheduler:
        def get_available_models(self, feature=None):
            return {
                "mesh_retopology": ["triflow_retopology"],
                "uv_unwrapping": ["partuv_uv_unwrapping"],
                "motion_generation": ["ardy_motion_generation"],
            }

        def validate_model_preference(self, model_id, feature):
            return model_id in self.get_available_models().get(feature, [])

    app = FastAPI()
    app.state.scheduler = _DummyScheduler()
    app.include_router(mesh_retopology.router, prefix="/api/v1")
    app.include_router(mesh_uv_unwrapping.router, prefix="/api/v1")
    app.include_router(motion_generation.router, prefix="/api/v1")
    app.dependency_overrides[get_scheduler] = lambda: _DummyScheduler()
    app.dependency_overrides[verify_api_key] = lambda: True

    client = TestClient(app)
    assert client.post(
        "/api/v1/retopo",
        json={"mesh_path": str(mesh_file), "model_parameters": {"unknown_param": 1}},
    ).status_code == 422
    assert client.post(
        "/api/v1/unwrap",
        json={"mesh_path": str(mesh_file), "model_parameters": {"distortion_threshold": 99.0}},
    ).status_code == 422
    assert client.post(
        "/api/v1/motion",
        json={"prompt": "walk", "model_parameters": {"num_denoising_steps": "fast"}},
    ).status_code == 422

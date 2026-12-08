from __future__ import annotations

import pytest

from core.model_parameters import build_parameter_defaults, validate_model_parameter_inputs, validate_parameter_schema


def _schema():
    return validate_parameter_schema({
        "steps": {"type": "integer", "default": 20, "min": 1, "max": 50, "step": 1, "widget": "slider", "owner": "model"},
        "sampler.guidance": {"type": "number", "default": 7.5, "min": 0.0, "max": 20.0, "step": 0.5, "widget": "slider", "owner": "model"},
        "enabled": {"type": "boolean", "default": True, "widget": "toggle", "owner": "model"},
    })


def test_defaults_build_nested_paths():
    assert build_parameter_defaults(_schema()) == {"steps": 20, "sampler": {"guidance": 7.5}, "enabled": True}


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


def test_unknown_explicit_parameter_is_rejected():
    with pytest.raises(ValueError, match="unknown parameters"):
        validate_model_parameter_inputs({"model_parameters": {"not_supported": 1}}, _schema(), "test")


@pytest.mark.parametrize("value", [True, 1.5, "20", None])
def test_integer_type_is_strict(value):
    with pytest.raises(ValueError):
        validate_model_parameter_inputs({"steps": value}, _schema(), "test")


def test_bounds_are_enforced():
    with pytest.raises(ValueError, match="at most"):
        validate_model_parameter_inputs({"steps": 51}, _schema(), "test")


def test_conflicting_nested_paths_are_rejected():
    with pytest.raises(ValueError, match="Conflicting parameter paths"):
        validate_parameter_schema({
            "sampler": {"type": "string", "default": "x", "widget": "text", "owner": "model"},
            "sampler.steps": {"type": "integer", "default": 10, "widget": "number", "owner": "model"},
        })

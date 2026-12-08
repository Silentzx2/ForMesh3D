"""Contract tests for the canonical YAML model registry and its consumers."""
from __future__ import annotations

import ast
import sys
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from core.config import ModelConfig, load_models_config  # noqa: E402
from core.runtime_probe import _get_enabled_adapters, _get_installed_adapters  # noqa: E402
from core.scheduler.model_factory import (  # noqa: E402
    get_default_model_id_for_feature,
    get_model_configs_from_settings,
)


MANIFEST = BACKEND_ROOT / "config" / "models.yaml"


def test_manifest_ids_and_adapter_targets_are_unique_and_resolvable():
    raw = yaml.safe_load(MANIFEST.read_text(encoding="utf-8"))
    seen_ids = set()
    enabled_ids = set()

    for feature, models in raw.items():
        assert isinstance(models, dict) and models, feature
        for model_id, config in models.items():
            assert model_id not in seen_ids, f"duplicate model ID: {model_id}"
            seen_ids.add(model_id)
            adapter = config["adapter"]
            module_name = adapter["module"]
            class_name = adapter["class"]
            assert module_name.startswith("adapters.")
            module_path = BACKEND_ROOT.joinpath(*module_name.split(".")).with_suffix(".py")
            assert module_path.is_file(), f"{model_id}: {module_path}"
            tree = ast.parse(module_path.read_text(encoding="utf-8"), filename=str(module_path))
            exported = {
                node.name for node in ast.walk(tree)
                if isinstance(node, ast.ClassDef)
            }
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom):
                    exported.update(alias.asname or alias.name for alias in node.names)
                elif isinstance(node, ast.Assign):
                    for target in node.targets:
                        if isinstance(target, ast.Name):
                            exported.add(target.id)
            assert class_name in exported, f"{model_id}: {class_name} missing from {module_path}"
            if config.get("enabled", True):
                enabled_ids.add(model_id)

    parsed = load_models_config(str(MANIFEST))
    runtime_configs = get_model_configs_from_settings(parsed)
    assert set(runtime_configs) == enabled_ids
    assert set(_get_installed_adapters(parsed)) == seen_ids
    assert set(_get_enabled_adapters(parsed, {})) == enabled_ids
    for model_id, runtime_config in runtime_configs.items():
        feature = next(name for name, models in raw.items() if model_id in models)
        assert runtime_config["adapter"] == raw[feature][model_id]["adapter"]


def test_manifest_rejects_duplicate_model_ids(tmp_path):
    path = tmp_path / "models.yaml"
    entry = {
        "adapter": {"module": "adapters.example", "class": "ExampleAdapter"},
        "vram_requirement": 1024,
        "supported_inputs": ["image"],
        "supported_outputs": ["glb"],
    }
    path.write_text(
        yaml.safe_dump({"image_to_3d": {"shared_id": entry}, "mesh_refinement": {"shared_id": entry}}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Duplicate model ID"):
        load_models_config(str(path))


def test_manifest_rejects_adapter_modules_outside_adapter_package():
    with pytest.raises(ValidationError, match="adapters"):
        ModelConfig(
            adapter={"module": "os", "class": "system"},
            vram_requirement=1024,
            supported_inputs=["image"],
            supported_outputs=["glb"],
        )


def test_hi3d_auxiliary_weight_requirements_are_yaml_owned():
    raw = yaml.safe_load(MANIFEST.read_text(encoding="utf-8"))
    required = raw["mesh_refinement"]["hi3d_v10_mesh_refinement"]["required_weight_paths"]
    assert required == [
        "../dinov2-large/config.json",
        "../clip-vit-large-patch14/config.json",
    ]


def test_runtime_probe_defaults_omitted_enabled_to_true():
    model = {"adapter": {"module": "adapters.example", "class": "ExampleAdapter"}}
    assert _get_enabled_adapters({"image_to_3d": {"example_model": model}}, {}) == ["example_model"]


def test_hi3d_auxiliary_weight_paths_gate_model_readiness(tmp_path):
    from types import SimpleNamespace
    from api.routers.system import _is_model_weights_available

    model_dir = tmp_path / "Hi3D"
    model_dir.mkdir()
    (model_dir / "model.ckpt").write_bytes(b"checkpoint")
    config = SimpleNamespace(
        model_path=str(model_dir),
        required_weight_paths=["../dinov2-large/config.json"],
    )
    assert not _is_model_weights_available(config)

    encoder_dir = tmp_path / "dinov2-large"
    encoder_dir.mkdir()
    (encoder_dir / "config.json").write_text("{}", encoding="utf-8")
    assert _is_model_weights_available(config)


def test_auto_rig_default_provider_is_selected_from_manifest():
    parsed = load_models_config(str(MANIFEST))
    runtime_configs = get_model_configs_from_settings(parsed)
    assert runtime_configs["skintokens_auto_rigging"]["default_for_feature"] is True
    assert runtime_configs["unirig_auto_rigging"]["default_for_feature"] is False
    assert get_default_model_id_for_feature(runtime_configs, "auto_rig") == "skintokens_auto_rigging"


def test_multiple_default_models_for_one_feature_are_rejected():
    entry = {
        "adapter": {"module": "adapters.example", "class": "ExampleAdapter"},
        "vram_requirement": 1024,
        "supported_inputs": ["mesh"],
        "supported_outputs": ["glb"],
        "default_for_feature": True,
    }
    with pytest.raises(ValueError, match="multiple default models"):
        get_model_configs_from_settings({
            "auto_rig": {
                "first": entry,
                "second": dict(entry),
            }
        })

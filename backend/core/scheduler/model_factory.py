"""Manifest-driven dynamic adapter loading for multiprocessing workers."""
from __future__ import annotations

import importlib
import logging
import sys
from pathlib import Path
from typing import Any, Dict, Optional

from ..models.base import BaseModel

logger = logging.getLogger(__name__)


def _resolve_configured_path(value: Optional[str]) -> Optional[str]:
    """Resolve manifest paths consistently from the repository root."""
    if not value:
        return value
    path = Path(value).expanduser()
    if path.is_absolute():
        return str(path) if path.exists() else None

    repo_root = Path(__file__).resolve().parents[3]
    for candidate in (repo_root / path, repo_root / "backend" / path):
        if candidate.exists():
            return str(candidate.resolve())
    return None


class ModelFactory:
    """Create model adapters using import targets declared in models.yaml."""

    @classmethod
    def get_model_adapter(cls, model_id: str, **kwargs) -> BaseModel:
        """Resolve a model's adapter and defaults from the canonical manifest."""
        configs = get_default_model_configs()
        if model_id not in configs:
            raise ValueError(f"Model '{model_id}' is not enabled in models.yaml")

        config = dict(configs[model_id])
        init_params = dict(config.get("init_params") or {})
        init_params.update(kwargs.pop("init_params", {}) or {})
        config.update(kwargs)
        feature_type = config.get("feature_type")
        if feature_type:
            init_params["feature_type"] = feature_type
        config["init_params"] = init_params
        return cls.create_model_from_config(config)

    @classmethod
    def create_model_from_config(cls, config: Dict[str, Any]) -> BaseModel:
        """Dynamically import and instantiate the adapter declared in model config."""
        try:
            cls.validate_config(config)
            model_id = config["model_id"]
            feature_type = config.get("feature_type")
            adapter = config["adapter"]
            module_name = adapter["module"]
            class_name = adapter["class"]

            logger.info("Creating model %s from %s.%s", model_id, module_name, class_name)

            try:
                from core.utils.runtime_compat import get_backend_torchvision_fix
                fix_applied = get_backend_torchvision_fix().apply_fix()
                if fix_applied is False:
                    logger.warning(
                        "Compatibility setup returned false before importing %s.%s for model %s",
                        module_name, class_name, model_id,
                    )
            except Exception as fix_err:
                logger.warning(
                    "Compatibility setup failed before importing %s.%s for model %s: %s",
                    module_name, class_name, model_id, fix_err, exc_info=True,
                )

            try:
                repo_root = str(Path(__file__).resolve().parents[3])
                if repo_root not in sys.path:
                    sys.path.insert(0, repo_root)
                module = importlib.import_module(module_name)
                model_class = getattr(module, class_name)
            except ImportError as exc:
                logger.exception("Failed to import adapter module %s for model %s", module_name, model_id)
                raise ImportError(f"Cannot import module {module_name}: {exc}") from exc
            except AttributeError as exc:
                logger.exception(
                    "Adapter class %s was not found in module %s for model %s",
                    class_name, module_name, model_id,
                )
                raise AttributeError(
                    f"Class {class_name} not found in module {module_name}: {exc}"
                ) from exc

            init_params = dict(config.get("init_params") or {})
            if "vram_requirement" in config:
                init_params["vram_requirement"] = config["vram_requirement"]
            if feature_type and "feature_type" not in init_params:
                init_params["feature_type"] = feature_type

            model_instance = model_class(**init_params)
            if not getattr(model_instance, "model_id", None):
                model_instance.model_id = model_id
            if not getattr(model_instance, "feature_type", None) and feature_type:
                model_instance.feature_type = feature_type
            if config.get("experimental") or getattr(model_instance, "experimental", False):
                model_instance.experimental = True

            logger.info("Successfully created model %s", model_id)
            return model_instance
        except Exception as exc:
            logger.exception(
                "Failed to create model %s through adapter %s.%s",
                config.get("model_id", "unknown"),
                (config.get("adapter") or {}).get("module", "<unresolved>"),
                (config.get("adapter") or {}).get("class", "<unresolved>"),
            )
            raise RuntimeError(
                f"Failed to create model {config.get('model_id', 'unknown')}: {exc}"
            ) from exc

    @classmethod
    def create_model(cls, model_id: str, **kwargs) -> BaseModel:
        """Convenience method to create a model instance by canonical model ID."""
        return cls.get_model_adapter(model_id, **kwargs)

    @classmethod
    def create_model_config(
        cls,
        model_id: str,
        feature_type: str,
        vram_requirement: int,
        adapter: Dict[str, str],
        max_workers: int = 1,
        init_params: Optional[Dict[str, Any]] = None,
        capabilities: Optional[Dict[str, Any]] = None,
        default_for_feature: bool = False,
    ) -> Dict[str, Any]:
        """Build the scheduler's runtime view of one canonical model entry."""
        params = dict(init_params or {})
        params.setdefault("feature_type", feature_type)
        return {
            "model_id": model_id,
            "feature_type": feature_type,
            "vram_requirement": vram_requirement,
            "adapter": dict(adapter),
            "init_params": params,
            "capabilities": dict(capabilities or {}),
            "max_workers": max_workers,
            "default_for_feature": bool(default_for_feature),
        }

    @classmethod
    def validate_config(cls, config: Dict[str, Any]) -> bool:
        """Fail early when required model or adapter metadata is incomplete."""
        for field in ("model_id", "feature_type", "adapter"):
            if field not in config:
                raise ValueError(f"Missing required field: {field}")

        adapter = config["adapter"]
        if not isinstance(adapter, dict):
            raise ValueError("Model adapter must be a mapping in models.yaml")
        module_name = adapter.get("module")
        class_name = adapter.get("class")
        if (
            not isinstance(module_name, str)
            or not module_name.startswith("adapters.")
            or any(not part.isidentifier() for part in module_name.split("."))
            or not isinstance(class_name, str)
            or not class_name.isidentifier()
        ):
            raise ValueError(f"Model {config['model_id']} has an invalid adapter module/class")

        if "vram_requirement" in config:
            value = config["vram_requirement"]
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError("vram_requirement must be a non-negative integer")
        return True


def create_model_from_config(config: Dict[str, Any]) -> BaseModel:
    """Create a model from the scheduler's canonical runtime config."""
    return ModelFactory.create_model_from_config(config)


def get_model_adapter(model_id: str, **kwargs) -> BaseModel:
    """Resolve and instantiate a model adapter by its ID from models.yaml."""
    return ModelFactory.get_model_adapter(model_id, **kwargs)


def get_model_configs_from_settings(
    models_config: Dict[str, Dict[str, Any]],
) -> Dict[str, Dict[str, Any]]:
    """Convert parsed manifest entries into scheduler configs; never skip bad entries."""
    configs: Dict[str, Dict[str, Any]] = {}

    for feature_type, models in models_config.items():
        if not isinstance(models, dict):
            raise ValueError(f"Feature '{feature_type}' must contain a model mapping")

        for model_id, model_config in models.items():
            if model_id in configs:
                raise ValueError(f"Duplicate model ID '{model_id}' across model features")
            if isinstance(model_config, dict):
                value = model_config.get
                enabled = value("enabled", True)
                vram_requirement = value("vram_requirement")
                model_path = value("model_path")
                supported_inputs = value("supported_inputs", [])
                supported_outputs = value("supported_outputs", [])
                max_workers = value("max_workers", 1)
                init_params = dict(value("init_params", {}) or {})
                capabilities = dict(value("capabilities", {}) or {})
                default_parameters = dict(value("default_parameters", {}) or {})
                parameters = dict(value("parameters", {}) or {})
                parameter_schema_version = value("parameter_schema_version", 1)
                adapter = value("adapter")
                weights_downloadable = value("weights_downloadable", False)
                model_type = value("model_type")
                default_for_feature = bool(value("default_for_feature", False))
            else:
                value = lambda name, default=None: getattr(model_config, name, default)
                enabled = value("enabled", True)
                vram_requirement = value("vram_requirement")
                model_path = value("model_path")
                supported_inputs = value("supported_inputs", [])
                supported_outputs = value("supported_outputs", [])
                max_workers = value("max_workers", 1)
                init_params = dict(value("init_params", {}) or {})
                capabilities = dict(value("capabilities", {}) or {})
                default_parameters = dict(value("default_parameters", {}) or {})
                parameters = dict(value("parameters", {}) or {})
                parameter_schema_version = value("parameter_schema_version", 1)
                adapter = value("adapter")
                weights_downloadable = value("weights_downloadable", False)
                model_type = value("model_type")
                default_for_feature = bool(value("default_for_feature", False))

            if not enabled:
                continue
            if vram_requirement is None:
                raise ValueError(f"Model {model_id} is missing manifest vram_requirement")
            if not isinstance(adapter, dict):
                raise ValueError(f"Enabled model {model_id} is missing adapter.module/adapter.class in models.yaml")

            config = ModelFactory.create_model_config(
                model_id=model_id,
                feature_type=feature_type,
                vram_requirement=vram_requirement,
                adapter=adapter,
                max_workers=max_workers,
                init_params=init_params,
                capabilities=capabilities,
                default_for_feature=default_for_feature,
            )
            ModelFactory.validate_config(config)
            if model_path:
                config["model_path"] = _resolve_configured_path(model_path)
            if supported_inputs:
                config["supported_inputs"] = list(supported_inputs)
            if supported_outputs:
                config["supported_outputs"] = list(supported_outputs)
            config["parameters"] = parameters
            config["parameter_schema_version"] = parameter_schema_version
            config["default_parameters"] = default_parameters
            config["weights_downloadable"] = bool(weights_downloadable)
            if model_type:
                config["model_type"] = model_type
            configs[model_id] = config

    defaults_by_feature: Dict[str, str] = {}
    for model_id, config in configs.items():
        if not config.get("default_for_feature"):
            continue
        feature = config["feature_type"]
        previous = defaults_by_feature.get(feature)
        if previous:
            raise ValueError(
                f"Feature '{feature}' declares multiple default models: '{previous}' and '{model_id}'"
            )
        defaults_by_feature[feature] = model_id

    return configs


def get_default_model_id_for_feature(
    model_configs: Dict[str, Dict[str, Any]],
    feature: str,
) -> str:
    """Resolve the unique YAML-declared default model for a feature."""
    candidates = {
        model_id: config
        for model_id, config in model_configs.items()
        if config.get("feature_type") == feature
    }
    defaults = [
        model_id for model_id, config in candidates.items()
        if config.get("default_for_feature") is True
    ]
    if len(defaults) == 1:
        return defaults[0]
    if len(defaults) > 1:
        raise ValueError(f"Feature '{feature}' has multiple default models: {defaults}")
    if len(candidates) == 1:
        return next(iter(candidates))
    raise ValueError(
        f"Feature '{feature}' needs exactly one default_for_feature model in models.yaml; "
        f"available models: {list(candidates)}"
    )


def get_default_model_configs() -> Dict[str, Dict[str, Any]]:
    """Load and convert the one canonical manifest used by every runtime mode."""
    manifest_path = Path(__file__).resolve().parents[2] / "config" / "models.yaml"
    from ..config import load_models_config

    parsed = load_models_config(str(manifest_path))
    if not parsed:
        raise RuntimeError(f"Canonical model manifest is empty or unavailable: {manifest_path}")
    configs = get_model_configs_from_settings(parsed)
    if not configs:
        raise RuntimeError(f"Canonical model manifest has no enabled models: {manifest_path}")
    return configs

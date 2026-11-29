"""
Model factory for dynamic model creation in multiprocessing environment.

This module provides utilities to create model instances from configuration
dictionaries, which is essential for worker processes that need to dynamically
load models without direct imports.
"""

import importlib
import logging
import sys
from pathlib import Path
from typing import Any, Dict, Optional

from ..models.base import BaseModel

logger = logging.getLogger(__name__)


def _resolve_configured_path(value: Optional[str]) -> Optional[str]:
    """Resolve manifest paths consistently from repo-root."""
    if not value:
        return value
    path = Path(value).expanduser()
    if path.is_absolute():
        return str(path) if path.exists() else None

    repo_root = Path(__file__).resolve().parents[3]
    candidates = [
        repo_root / path,
        repo_root / "backend" / path,
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate.resolve())
    return None


class ModelFactory:
    """Factory for creating model instances from configuration"""

    # Registry of known adapter modules and classes
    ADAPTER_REGISTRY = {
        # TRELLIS adapters
        "trellis_image_to_textured_mesh": {
            "module": "adapters.trellis_adapter",
            "class": "TrellisImageToRawMeshAdapter",
        },
        "trellis_image_to_raw_mesh": {
            "module": "adapters.trellis_adapter",
            "class": "TrellisImageToRawMeshAdapter",
        },
        "trellis_image_to_3d": {
            "module": "adapters.trellis_adapter",
            "class": "TrellisImageToRawMeshAdapter",
        },
        "trellis_image_mesh_painting": {
            "module": "adapters.trellis_adapter",
            "class": "TrellisImageMeshPaintingAdapter",
        },
        "trellis_text_mesh_painting": {
            "module": "adapters.trellis_adapter",
            "class": "TrellisTextMeshPaintingAdapter",
        },
        # TRELLIS.2 adapters (image-only, no text support)
        "trellis2_image_to_textured_mesh": {
            "module": "adapters.trellis2_adapter",
            "class": "Trellis2ImageToRawMeshAdapter",
        },
        "trellis2_image_to_raw_mesh": {
            "module": "adapters.trellis2_adapter",
            "class": "Trellis2ImageToRawMeshAdapter",
        },
        "trellis2_image_to_3d": {
            "module": "adapters.trellis2_adapter",
            "class": "Trellis2ImageToRawMeshAdapter",
        },
        "trellis2_image_mesh_painting": {
            "module": "adapters.trellis2_adapter",
            "class": "Trellis2ImageMeshPaintingAdapter",
        },
        "trellis2_paint": {
            "module": "adapters.trellis2_adapter",
            "class": "Trellis2ImageMeshPaintingAdapter",
        },
        # Hunyuan3D-2.1 Unified adapter — single adapter for shape + paint
        "hunyuan3d_shape_v21_image_to_raw_mesh": {
            "module": "adapters.hunyuan3d_21_unified",
            "class": "Hunyuan3D21UnifiedAdapter",
        },
        "hunyuan3d_shape_v21_image_to_3d": {
            "module": "adapters.hunyuan3d_21_unified",
            "class": "Hunyuan3D21UnifiedAdapter",
        },
        "hunyuan3d_shape_v21_image_to_textured_mesh": {
            "module": "adapters.hunyuan3d_21_unified",
            "class": "Hunyuan3D21UnifiedAdapter",
        },
        "hunyuan3d_paint_v21_image_mesh_painting": {
            "module": "adapters.hunyuan3d_21_unified",
            "class": "Hunyuan3D21UnifiedAdapter",
        },
        "hunyuan3d_dit_v2_mini_turbo_image_to_raw_mesh": {
            "module": "adapters.hunyuan3d_dit_v2_mini_turbo",
            "class": "Hunyuan3DDiTV2MiniTurboImageToRawMeshAdapter",
        },
        "hunyuan3d_dit_v2_mini_turbo_image_to_3d": {
            "module": "adapters.hunyuan3d_dit_v2_mini_turbo",
            "class": "Hunyuan3DDiTV2MiniTurboImageToRawMeshAdapter",
        },
        # SkinTokens & UniRig adapters
        "skintokens_auto_rigging": {
            "module": "adapters.skintokens_adapter",
            "class": "SkinTokensAdapter",
        },
        "unirig_auto_rigging": {
            "module": "adapters.unirig_adapter",
            "class": "UniRigAdapter",
        },
        # Retopology adapters
        "triflow_retopology": {
            "module": "adapters.triflow_adapter",
            "class": "TriFlowRetopologyAdapter",
        },
        # PartUV adapters
        "partuv_uv_unwrapping": {
            "module": "adapters.partuv_adapter",
            "class": "PartUVUnwrappingAdapter",
        },
        # PartField segmentation adapters
        "partfield_segmentation": {
            "module": "adapters.partfield_adapter",
            "class": "PartFieldSegmentationAdapter",
        },
        # TripoSG adapter
        "triposg_image_to_raw_mesh": {
            "module": "adapters.triposg_adapter",
            "class": "TripoSGImageToRawMeshAdapter",
        },
        # Direct3D-S2 adapter
        "direct3d_s2_image_to_raw_mesh": {
            "module": "adapters.direct3d_s2_adapter",
            "class": "Direct3DS2ImageToRawMeshAdapter",
        },
        # ARDY adapter
        "ardy_motion_generation": {
            "module": "adapters.ardy_adapter",
            "class": "ArdyMotionGenerationAdapter",
        },
        # Pixal3D adapter
        "pixal3d_image_to_raw_mesh": {
            "module": "adapters.pixal3d_adapter",
            "class": "Pixal3DImageToRawMeshAdapter",
        },
        "pixal3d_image_to_3d": {
            "module": "adapters.pixal3d_adapter",
            "class": "Pixal3DImageToRawMeshAdapter",
        },
        # TaoFlowForge adapter
        "taoflowforge_image_to_raw_mesh": {
            "module": "adapters.taoflowforge_adapter",
            "class": "TaoFlowForgeImageToRawMeshAdapter",
        },
        # Stable Fast 3D (single-image to textured mesh)
        "stable_fast_3d_image_to_textured_mesh": {
            "module": "adapters.stable_fast_3d_adapter",
            "class": "StableFast3DAdapter",
        },
        # Hunyuan3D-2 (v2.0) Paint (image mesh painting)
        "hunyuan3d_v20_paint_image_mesh_painting": {
            "module": "adapters.hunyuan3d_v20_paint_adapter",
            "class": "Hunyuan3DV20PaintImageMeshPaintingAdapter",
        },
        "triposr_image_to_raw_mesh": {
            "module": "adapters.triposr_adapter",
            "class": "TripoSRAdapter",
        },
        "triposr_image_mesh_painting": {
            "module": "adapters.triposr_adapter",
            "class": "TripoSRAdapter",
        },
    }

    LEGACY_IMAGE_TO_RAW_ALIASES = {
        "trellis_image_to_textured_mesh": "trellis_image_to_3d",
        "trellis2_image_to_textured_mesh": "trellis2_image_to_3d",
        "hunyuan3d_shape_v21_image_to_textured_mesh": "hunyuan3d_shape_v21_image_to_3d",
        "hunyuan3dv21_image_to_textured_mesh": "hunyuan3dv21_image_to_3d",
    }

    @classmethod
    def register_adapter(cls, model_id: str, module_path: str, class_name: str):
        """Register a new adapter type"""
        cls.ADAPTER_REGISTRY[model_id] = {"module": module_path, "class": class_name}
        logger.info(f"Registered adapter: {model_id} -> {module_path}.{class_name}")

    @classmethod
    def get_model_adapter(cls, model_id: str, **kwargs) -> BaseModel:
        """
        Get or instantiate a model adapter by model ID.
        Ensures raw-mesh adapters are instantiated for normal image-to-3D,
        resolving any legacy image_to_textured_mesh requests cleanly to raw geometry.
        """
        resolved_model_id = cls.LEGACY_IMAGE_TO_RAW_ALIASES.get(model_id, model_id)
        if resolved_model_id != model_id:
            logger.info(f"get_model_adapter: Resolved legacy '{model_id}' to raw '{resolved_model_id}'")

        config = kwargs.copy()
        config["model_id"] = model_id
        if "feature_type" not in config:
            config["feature_type"] = "image_to_raw_mesh"
        return cls.create_model_from_config(config)

    @classmethod
    def create_model_from_config(cls, config: Dict[str, Any]) -> BaseModel:
        """
        Create a model instance from configuration dictionary.

        Args:
            config: Model configuration containing:
                - model_id: Unique identifier for the model
                - module: Python module path (optional, can be inferred)
                - class: Model class name (optional, can be inferred)
                - init_params: Parameters for model initialization
                - feature_type: Type of feature this model handles
                - vram_requirement: VRAM requirement in MB

        Returns:
            BaseModel: Instantiated model object
        """
        try:
            model_id = config["model_id"]
            feature_type = config.get("feature_type")

            # Validate config structure early.
            cls.validate_config(config)

            # Only legacy alias models are forced to raw geometry. Native textured models
            # like stable_fast_3d_image_to_textured_mesh must retain their real feature.
            if (
                feature_type == "image_to_textured_mesh"
                and model_id in cls.LEGACY_IMAGE_TO_RAW_ALIASES
            ):
                logger.info(
                    f"Legacy feature_type '{feature_type}' for model '{model_id}' "
                    "resolved to raw geometry ('image_to_raw_mesh')"
                )
                config["feature_type"] = "image_to_raw_mesh"

            # Resolve legacy aliases
            resolved_model_id = cls.LEGACY_IMAGE_TO_RAW_ALIASES.get(model_id, model_id)
            if resolved_model_id != model_id:
                logger.info(f"Resolved legacy model ID '{model_id}' to '{resolved_model_id}'")

            # Try to get module and class from registry first
            if model_id in cls.ADAPTER_REGISTRY:
                adapter_info = cls.ADAPTER_REGISTRY[model_id]
                module_name = adapter_info["module"]
                class_name = adapter_info["class"]
            elif resolved_model_id in cls.ADAPTER_REGISTRY:
                adapter_info = cls.ADAPTER_REGISTRY[resolved_model_id]
                module_name = adapter_info["module"]
                class_name = adapter_info["class"]
            elif "module" in config and "class" in config:
                # Use explicit module and class from config
                module_name = config["module"]
                class_name = config["class"]
            else:
                raise ValueError(
                    f"No adapter registration found for {model_id} and no explicit module/class provided"
                )

            logger.info(f"Creating model {model_id} from {module_name}.{class_name}")

            # Load the main backend helper by file path; generic `utils.*`
            # names can resolve to a vendored model's different helper module.
            try:
                from core.utils.runtime_compat import get_backend_torchvision_fix
                fix_applied = get_backend_torchvision_fix().apply_fix()
                if fix_applied is False:
                    logger.warning(
                        "Compatibility setup returned false before importing %s.%s "
                        "for model %s",
                        module_name, class_name, model_id,
                    )
            except Exception as fix_err:
                logger.warning(
                    "Compatibility setup failed before importing %s.%s for model %s: %s",
                    module_name, class_name, model_id, fix_err,
                    exc_info=True,
                )

            # Dynamic import
            try:
                # Ensure the repo root is importable so backend.* packages
                # (and the adapters' internal backend.core.* imports) resolve
                # in the worker subprocess, which only has backend/ on sys.path.
                _repo_root = str(Path(__file__).resolve().parents[3])
                if _repo_root not in sys.path:
                    sys.path.insert(0, _repo_root)
                module = importlib.import_module(module_name)

                model_class = getattr(module, class_name)
            except ImportError as e:
                logger.exception("Failed to import adapter module %s for model %s", module_name, model_id)
                raise ImportError(f"Cannot import module {module_name}: {e}") from e
            except AttributeError as e:
                logger.exception(
                    "Adapter class %s was not found in module %s for model %s",
                    class_name, module_name, model_id,
                )
                raise AttributeError(
                    f"Class {class_name} not found in module {module_name}: {e}"
                ) from e

            # Create instance with config parameters
            init_params = config.get("init_params", {})

            # Add any additional parameters from config
            if "vram_requirement" in config:
                init_params["vram_requirement"] = config["vram_requirement"]
            if "feature_type" in config and "feature_type" not in init_params:
                init_params["feature_type"] = config["feature_type"]

            model_instance = model_class(**init_params)

            # Verify the model has the expected properties
            # Adapters set model_id in __init__ but may set it to None if not in kwargs.
            # Use getattr with default to handle both missing attr and None value.
            if not getattr(model_instance, "model_id", None):
                model_instance.model_id = model_id
            if not getattr(model_instance, "feature_type", None) and "feature_type" in config:
                model_instance.feature_type = config["feature_type"]
            if config.get("experimental") or getattr(model_instance, "experimental", False):
                model_instance.experimental = True

            logger.info(f"Successfully created model {model_id}")
            return model_instance

        except Exception as e:
            logger.exception(
                "Failed to create model %s through adapter %s.%s",
                config.get("model_id", "unknown"),
                locals().get("module_name", "<unresolved>"),
                locals().get("class_name", "<unresolved>"),
            )
            # Avoid dumping the entire config: future configs may contain tokens or secrets.
            raise RuntimeError(
                f"Failed to create model {config.get('model_id', 'unknown')}: {e}"
            ) from e

    @classmethod
    def create_model(cls, model_id: str, **kwargs) -> BaseModel:
        """Convenience method to create a model instance by model_id."""
        return cls.get_model_adapter(model_id, **kwargs)

    @classmethod
    def create_model_config(
        cls,
        model_id: str,
        feature_type: str,
        vram_requirement: int,
        max_workers: int = 1,
        init_params: Optional[Dict[str, Any]] = None,
        capabilities: Optional[Dict[str, Any]] = None,
        module_path: Optional[str] = None,
        class_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Create a model configuration dictionary.

        Args:
            model_id: Unique identifier for the model
            feature_type: Type of feature this model handles
            vram_requirement: VRAM requirement in MB
            init_params: Parameters for model initialization
            module_path: Optional module path (inferred if not provided)
            class_name: Optional class name (inferred if not provided)

        Returns:
            Dict: Model configuration dictionary
        """
        config = {
            "model_id": model_id,
            "feature_type": feature_type,
            "vram_requirement": vram_requirement,
            "init_params": init_params or {},
            "capabilities": capabilities or {},
        }

        # feature_type must reach the adapter constructor via init_params
        # (unpacked as **kwargs). Otherwise adapters that default to
        # "image_to_raw_mesh" will never paint textures on mesh->paint jobs.
        if "feature_type" not in config["init_params"]:
            config["init_params"]["feature_type"] = feature_type

        # Add module and class if provided
        if module_path:
            config["module"] = module_path
        if class_name:
            config["class"] = class_name
        if max_workers:
            config["max_workers"] = max_workers

        return config

    @classmethod
    def get_available_adapters(cls) -> Dict[str, Dict[str, str]]:
        """Get list of available adapter types"""
        return cls.ADAPTER_REGISTRY.copy()

    @classmethod
    def validate_config(cls, config: Dict[str, Any]) -> bool:
        """
        Validate a model configuration.

        Args:
            config: Model configuration to validate

        Returns:
            bool: True if valid, raises exception if invalid
        """
        required_fields = ["model_id", "feature_type"]

        for field in required_fields:
            if field not in config:
                raise ValueError(f"Missing required field: {field}")

        model_id = config["model_id"]

        # Check if we can resolve the adapter
        if model_id not in cls.ADAPTER_REGISTRY:
            if "module" not in config or "class" not in config:
                raise ValueError(
                    f"Model {model_id} not in registry and no explicit module/class provided"
                )

        # Validate numeric fields (0 is valid for CPU-only models)
        if "vram_requirement" in config:
            if (
                isinstance(config["vram_requirement"], bool)
                or not isinstance(config["vram_requirement"], int)
                or config["vram_requirement"] < 0
            ):
                raise ValueError("vram_requirement must be a non-negative integer")

        return True


def create_model_from_config(config: Dict[str, Any]) -> BaseModel:
    """
    Convenience function to create a model from configuration.
    This is the function used by worker processes.
    """
    return ModelFactory.create_model_from_config(config)


def get_model_adapter(model_id: str, **kwargs) -> BaseModel:
    """
    Convenience function to get or instantiate a model adapter by model ID.
    Ensures raw-mesh adapters are instantiated for normal image-to-3D,
    resolving any legacy image_to_textured_mesh requests cleanly to raw geometry.
    """
    return ModelFactory.get_model_adapter(model_id, **kwargs)


def get_model_configs_from_settings(
    models_config: Dict[str, Dict[str, Any]],
) -> Dict[str, Dict[str, Any]]:
    """
    Generate model configurations from already-parsed settings models configuration.

    Args:
        models_config: Parsed models configuration from settings (feature_type -> model_id -> ModelConfig or dict)

    Returns:
        Dict: Mapping of model_id to configuration for enabled models only
    """
    configs = {}

    # Process each feature type and its models
    for feature_type, models in models_config.items():
        if not isinstance(models, dict):
            continue

        for model_id, model_config in models.items():
            # # Determine if it's a ModelConfig object or dict
            is_model_config_obj = hasattr(model_config, "vram_requirement")

            # Skip disabled models - handle both ModelConfig objects and dicts
            if is_model_config_obj:
                # It's a ModelConfig object
                enabled = getattr(model_config, "enabled", True)
                if not enabled:
                    logger.info(f"Skipping disabled model: {model_id}")
                    continue

                vram_requirement = getattr(model_config, "vram_requirement", None)
                model_path = getattr(model_config, "model_path", None)
                supported_inputs = getattr(model_config, "supported_inputs", [])
                supported_outputs = getattr(model_config, "supported_outputs", [])
                max_workers = getattr(model_config, "max_workers", 1)
                if vram_requirement is None:
                    raise ValueError(f"Model {model_id} is missing a manifest vram_requirement")
                init_params = dict(getattr(model_config, "init_params", {}) or {})
                capabilities = dict(getattr(model_config, "capabilities", {}) or {})
                default_parameters = dict(getattr(model_config, "default_parameters", {}) or {})
            elif isinstance(model_config, dict):
                # Handle dict-based configs from YAML
                enabled = model_config.get("enabled", True)
                if not enabled:
                    logger.info(f"Skipping disabled model: {model_id}")
                    continue

                vram_requirement = model_config.get("vram_requirement")
                model_path = model_config.get("model_path", None)
                supported_inputs = model_config.get("supported_inputs", [])
                supported_outputs = model_config.get("supported_outputs", [])
                max_workers = model_config.get("max_workers", 1)
                if vram_requirement is None:
                    raise ValueError(f"Model {model_id} is missing a manifest vram_requirement")
                init_params = dict(model_config.get("init_params", {}) or {})
                capabilities = dict(model_config.get("capabilities", {}) or {})
                default_parameters = dict(model_config.get("default_parameters", {}) or {})
            else:
                logger.warning(f"Unknown model config type for {model_id}, skipping")
                continue

            # Check if model_id is in our adapter registry
            if model_id not in ModelFactory.ADAPTER_REGISTRY:
                logger.warning(
                    f"Model {model_id} not found in adapter registry, skipping"
                )
                continue

            # Create configuration dictionary
            config = ModelFactory.create_model_config(
                model_id=model_id,
                feature_type=feature_type,
                vram_requirement=vram_requirement,
                max_workers=max_workers,
                init_params=init_params,
            )

            # Add additional configuration
            if model_path:
                config["model_path"] = _resolve_configured_path(model_path)
            if supported_inputs:
                config["supported_inputs"] = supported_inputs
            if supported_outputs:
                config["supported_outputs"] = supported_outputs
            if capabilities:
                config["capabilities"] = capabilities
            if default_parameters:
                config["default_parameters"] = default_parameters

            configs[model_id] = config
            # logger.debug(f"Configured model {model_id} for feature {feature_type}")

    # logger.info(f"Configured {len(configs)} enabled models from settings")
    return configs


def get_default_model_configs() -> Dict[str, Dict[str, Any]]:
    """
    Load the canonical model manifest when callers need a default config mapping.

    There is intentionally no second hardcoded model/VRAM registry here. The YAML
    manifest remains the single source of truth for enabled models, capabilities,
    init parameters, paths, outputs, and resource requirements.
    """
    manifest_path = Path(__file__).resolve().parents[2] / "config" / "models.yaml"
    from ..config import load_models_config
    parsed = load_models_config(str(manifest_path))
    configs: Dict[str, Dict[str, Any]] = {}

    for feature_type, models in parsed.items():
        for model_id, model_config in models.items():
            if not model_config.enabled:
                continue
            if model_config.vram_requirement is None or model_config.vram_requirement < 0:
                raise ValueError(
                    f"Model {model_id} is missing a valid manifest vram_requirement"
                )

            config = ModelFactory.create_model_config(
                model_id=model_id,
                feature_type=feature_type,
                vram_requirement=model_config.vram_requirement,
                max_workers=model_config.max_workers,
                init_params=dict(model_config.init_params or {}),
                capabilities=dict(model_config.capabilities or {}),
            )
            if model_config.model_path:
                config["model_path"] = _resolve_configured_path(model_config.model_path)
            if model_config.supported_inputs:
                config["supported_inputs"] = list(model_config.supported_inputs)
            if model_config.supported_outputs:
                config["supported_outputs"] = list(model_config.supported_outputs)
            if model_config.default_parameters:
                config["default_parameters"] = dict(model_config.default_parameters)

            configs[model_id] = config

    if not configs:
        raise RuntimeError(
            f"Canonical model manifest is empty or unavailable: {manifest_path}"
        )
    return configs

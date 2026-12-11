from __future__ import annotations

import logging
import os
import logging.config
import functools
from pathlib import Path
from typing import Any, Dict, List, Optional

# ── Compatibility shim: torch 2.8.0 does not have float8_e8m0fnu ──
# transformers >=4.44 references torch.float8_e8m0fnu which causes
# AttributeError on torch 2.8.0. Patch it before transformers imports.
try:
    import torch
    if not hasattr(torch, "float8_e8m0fnu"):
        try:
            torch.float8_e8m0fnu = torch.float8_e4m3fn
        except Exception:
            pass
    if not hasattr(torch, "float8_e5m2"):
        try:
            torch.float8_e5m2 = torch.float8_e4m3fn
        except Exception:
            pass
except ImportError:
    torch = None

# ── Compatibility shim: torch_scatter C++ ABI mismatch or missing ──
import sys, types
try:
    import torch_scatter
except (ImportError, OSError):
    _ts = types.ModuleType("torch_scatter")

    if torch is not None:
        def _py_scatter_sum(src: torch.Tensor, index: torch.Tensor, dim: int = -1, out: Optional[torch.Tensor] = None, dim_size: Optional[int] = None) -> torch.Tensor:
            if dim < 0:
                dim += src.dim()
            idx = index.expand_as(src) if index.dim() < src.dim() else index
            if out is None:
                size = list(src.size())
                size[dim] = dim_size if dim_size is not None else (int(index.max()) + 1 if index.numel() > 0 else 0)
                out = torch.zeros(size, dtype=src.dtype, device=src.device)
            return out.scatter_add_(dim, idx, src)

        def _py_scatter_mean(src: torch.Tensor, index: torch.Tensor, dim: int = -1, out: Optional[torch.Tensor] = None, dim_size: Optional[int] = None) -> torch.Tensor:
            res = _py_scatter_sum(src, index, dim, out, dim_size)
            idx = index.expand_as(src) if index.dim() < src.dim() else index
            counts = torch.zeros_like(res).scatter_add_(dim if dim >= 0 else dim + src.dim(), idx, torch.ones_like(src))
            return res / counts.clamp_(min=1)

        _ts.scatter_sum = _py_scatter_sum
        _ts.scatter_add = _py_scatter_sum
        _ts.scatter_mean = _py_scatter_mean
        _ts.scatter = _py_scatter_mean
    else:
        _dummy = lambda *args, **kwargs: None
        _ts.scatter_sum = _dummy
        _ts.scatter_add = _dummy
        _ts.scatter_mean = _dummy
        _ts.scatter = _dummy

    _ts.__version__ = "2.1.2"
    sys.modules["torch_scatter"] = _ts

# ── High-Performance PyTorch Tensor Core & cuDNN Tuning ──
if torch is not None and torch.cuda.is_available():
    try:
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True
    except Exception:
        pass

import yaml
from core.logging_filters import JobContextFilter
from pydantic import Field, field_validator
from .model_parameters import load_parameter_document, build_parameter_defaults, build_parameter_ui
try:
    from pydantic_settings import BaseSettings, SettingsConfigDict
except ImportError:
    from pydantic import BaseModel as BaseSettings
    SettingsConfigDict = dict

logger = logging.getLogger(__name__)

class LoggingConfig(BaseSettings):
    """Enhanced logging configuration that supports both simple and dictConfig formats"""

    level: str = "INFO"
    format: str = "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    file: Optional[str] = None
    # For dictConfig support
    use_dict_config: bool = False
    dict_config_path: Optional[str] = None
    dict_config: Optional[Dict] = None
    stream: Optional[Dict[str, int]] = None


def _validate_log_stream_config(config: Optional[Dict[str, int]]) -> Dict[str, int]:
    """Fail at config load if any SSE/tail tuning key is missing or invalid."""
    required = (
        "default_tail_lines",
        "max_tail_lines",
        "max_tail_scan_bytes",
        "idle_poll_min_ms",
        "idle_poll_max_ms",
        "heartbeat_seconds",
    )
    if not isinstance(config, dict):
        raise ValueError("logging.stream must be configured in backend/config/system.yaml")
    missing = [key for key in required if key not in config]
    if missing:
        raise ValueError(f"Missing logging.stream keys: {', '.join(missing)}")
    if any(type(config[key]) is not int for key in required):
        raise ValueError("logging.stream values must all be integers")
    if (
        config["default_tail_lines"] < 0
        or config["max_tail_lines"] < config["default_tail_lines"]
        or config["max_tail_scan_bytes"] <= 0
        or config["idle_poll_min_ms"] <= 0
        or config["idle_poll_max_ms"] < config["idle_poll_min_ms"]
        or config["heartbeat_seconds"] <= 0
    ):
        raise ValueError("Invalid logging.stream bounds in backend/config/system.yaml")
    return config


class SecurityConfig(BaseSettings):
    rate_limit_enabled: bool = False  # rate limiting disabled by default per operator request
    rate_limit_per_minute: int = 0
    cors_origins: List[str] = []  # require explicit origins; safe-by-default
    api_key_required: bool = False
    # Optional privileged server credential; injected from P3D_API_KEY at runtime.
    api_key: Optional[str] = Field(default=None, repr=False, exclude=True)


class PostProcessingConfig(BaseSettings):
    """Post-processing opt-in switch.

    When enabled=false (default), the generation workflow bypasses the
    post-processing pipeline entirely and returns the raw model-extracted mesh.
    """
    enabled: bool = False


class ModelConfig(BaseSettings):
    """Configuration for a single model"""
    name: Optional[str] = None
    label: Optional[str] = None
    description: Optional[str] = None
    model_name: Optional[str] = None
    model_type: Optional[str] = None
    ui_label: Optional[str] = None
    ui_tag: Optional[str] = None
    ui_note: Optional[str] = None
    ui_badge: Optional[str] = None
    adapter: Dict[str, str]
    weights_downloadable: bool = False
    vram_requirement: int
    supported_inputs: List[str]
    supported_outputs: List[str]
    max_workers: int = 1
    model_path: Optional[str] = None
    required_weight_paths: List[str] = Field(default_factory=list)
    default_for_feature: bool = False
    enabled: bool = True
    model_parameters: Optional[Dict] = None
    init_params: Dict[str, Any] = Field(default_factory=dict)
    parameter_file: Optional[str] = None
    parameters: Dict[str, Any] = Field(default_factory=dict)
    parameter_schema_version: int = 1
    # Runtime compatibility projection generated exclusively from the model YAML.
    default_parameters: Dict[str, Any] = Field(default_factory=dict)
    capabilities: Dict[str, Any] = Field(default_factory=dict)

    @field_validator("adapter")
    @classmethod
    def validate_adapter_definition(cls, value):
        """Require a concrete adapter package target in the canonical manifest."""
        if not isinstance(value, dict):
            raise ValueError("adapter must be a mapping")
        module_name = value.get("module")
        class_name = value.get("class")
        if (
            not isinstance(module_name, str)
            or not module_name.startswith("adapters.")
            or any(not part.isidentifier() for part in module_name.split("."))
            or not isinstance(class_name, str)
            or not class_name.isidentifier()
        ):
            raise ValueError("adapter must define a valid adapters.* module and class name")
        return value

    @field_validator("required_weight_paths")
    @classmethod
    def validate_required_weight_paths(cls, value):
        """Require non-empty relative paths rooted at the model directory."""
        if not isinstance(value, list) or any(
            not isinstance(item, str) or not item.strip() or Path(item).is_absolute()
            for item in value
        ):
            raise ValueError("required_weight_paths must contain non-empty relative paths")
        return value

    model_config = SettingsConfigDict(protected_namespaces=("settings_",), extra="allow")


def normalize_model_capabilities(
    feature: str,
    model_id: str,
    config: "ModelConfig",
) -> "ModelConfig":
    """Fill the shared capability contract without inventing model behavior.

    Explicit manifest values win. Defaults describe only facts derivable from the
    existing model registration (feature, supported inputs/outputs, VRAM).
    Model-specific quality/extraction/preprocessing fields remain explicit opt-ins.
    """
    caps = dict(config.capabilities or {})
    inputs = {str(value).lower() for value in (config.supported_inputs or [])}
    outputs = list(config.supported_outputs or [])

    # Only true image/text -> 3D generation features should advertise 3D capability.
    # Related pipelines such as Zero123++ generate conditioning views, not meshes.
    image_to_3d_features = {"image_to_3d"}
    text_to_3d_features = {"text_to_raw_mesh", "text_to_textured_mesh"}
    caps.setdefault("image_to_3d", feature in image_to_3d_features and "image" in inputs)
    caps.setdefault("text_to_3d", feature in text_to_3d_features and "text" in inputs)
    caps.setdefault("multiview", feature == "image_to_multiview" or "multiview" in inputs)
    caps.setdefault("multiview_input", "multiview" in inputs or "multiview_image" in inputs)
    caps.setdefault("generated_multiview", feature == "image_to_multiview")
    caps.setdefault(
        "single_view",
        feature in image_to_3d_features and "image" in inputs and not bool(caps.get("multiview_input", False)),
    )
    caps.setdefault(
        "texture_generation",
        feature in {"image_mesh_painting", "text_mesh_painting"},
    )
    caps.setdefault("native_pbr", False)
    caps.setdefault("vertex_color", False)
    caps.setdefault("mesh_quality_characteristics", [])
    caps.setdefault("preferred_preprocessing", "default")
    caps.setdefault("preferred_extraction", "model_native")
    caps.setdefault("preferred_resolution", None)
    caps.setdefault("preferred_face_budget", "auto")
    caps.setdefault("minimum_vram_mb", int(config.vram_requirement or 0))
    caps.setdefault("cpu_requirements", {"threads": "auto"})
    caps.setdefault("multi_gpu", False)
    caps.setdefault("multi_gpu_strategy", None)
    caps.setdefault("recommended_postprocess_profile", "default")
    caps.setdefault("latency_class", "balanced")
    caps.setdefault("supported_output_formats", outputs)

    config.capabilities = caps
    return config


class Settings(BaseSettings):
    """Main settings class
    
    Environment variables:
        P3D_DEBUG: Enable debug mode (default: False)
        P3D_USER_AUTH_ENABLED: Enable user authentication (default: False)
    """
    # Core configurations
    logging: LoggingConfig = LoggingConfig()
    security: SecurityConfig = SecurityConfig()

    # Model configurations
    models: Dict[str, Dict[str, ModelConfig]] = Field(default_factory=dict)

    # Environment
    environment: str = "development"
    debug: bool = False

    # Post-processing opt-in
    postprocessing: PostProcessingConfig = PostProcessingConfig()

    # Redis configuration (for multi-worker deployments)
    redis_url: str = "redis://localhost:6379"
    redis_enabled: bool = False  # Enable Redis-based job queue for multi-worker support
    
    # Essential configuration parameters (exposed via CLI/env vars)
    user_auth_enabled: bool = False  # Top-level for easier CLI access

    model_config = SettingsConfigDict(env_prefix="P3D_", case_sensitive=False)

    @field_validator("models")
    def parse_models(cls, v):
        """Parse model configurations from nested dict"""
        if isinstance(v, dict):
            parsed = {}
            for feature, models in v.items():
                parsed[feature] = {}
                for model_id, config in models.items():
                    if isinstance(config, dict):
                        parsed_config = ModelConfig(**config)
                    else:
                        parsed_config = config
                    parsed[feature][model_id] = normalize_model_capabilities(
                        feature,
                        model_id,
                        parsed_config,
                    )
            return parsed
        return v

    def get_model_config(self, feature: str, model_id: str) -> Optional[ModelConfig]:
        """Get model configuration by feature and model ID"""
        if feature in self.models and model_id in self.models[feature]:
            return self.models[feature][model_id]
        return None

    def get_feature_models(self, feature: str) -> Dict[str, ModelConfig]:
        """Get all models for a specific feature"""
        return self.models.get(feature, {})

    def list_available_models(self) -> Dict[str, List[str]]:
        """List all available models by feature"""
        result = {}
        for feature, models in self.models.items():
            result[feature] = [
                model_id for model_id, config in models.items() if config.enabled
            ]
        return result


def load_config_from_file(config_path: str) -> Settings:
    """Load configuration from YAML file"""
    config_file = Path(config_path)

    if not config_file.exists():
        logger.warning(f"Config file {config_path} not found, using defaults")
        return Settings()

    try:
        with open(config_file, "r") as f:
            config_data = yaml.safe_load(f)

        # Load system config
        settings = Settings()

        # Update configurations if they exist in the file
        if "logging" in config_data:
            settings.logging = LoggingConfig(**config_data["logging"])
        if "security" in config_data:
            settings.security = SecurityConfig(**config_data["security"])

        # Load models config
        if "models" in config_data:
            settings.models = config_data["models"]
            settings = Settings(**settings.dict())  # Re-validate

        # Update other settings
        if "environment" in config_data:
            settings.environment = config_data["environment"]
        if "debug" in config_data:
            settings.debug = config_data["debug"]
        if "postprocessing" in config_data:
            settings.postprocessing = PostProcessingConfig(**config_data["postprocessing"])

        logger.info(f"Successfully loaded configuration from {config_path}")
        return settings

    except Exception as e:
        logger.error(f"Error loading config from {config_path}: {str(e)}")
        logger.info("Using default configuration")
        return Settings()


def load_models_config(models_config_path: str) -> Dict[str, Dict[str, ModelConfig]]:
    """Load and validate the canonical model manifest; malformed entries fail closed."""
    config_file = Path(models_config_path)
    if not config_file.is_file():
        logger.warning("Models config file %s not found", models_config_path)
        return {}

    try:
        with open(config_file, "r", encoding="utf-8") as handle:
            models_data = yaml.safe_load(handle)
        if not isinstance(models_data, dict) or not models_data:
            raise ValueError("models.yaml must contain a non-empty feature mapping")

        parsed_models: Dict[str, Dict[str, ModelConfig]] = {}
        model_features: Dict[str, str] = {}
        for feature, models in models_data.items():
            if not isinstance(feature, str) or not feature.strip():
                raise ValueError(f"Invalid model feature key: {feature!r}")
            if not isinstance(models, dict) or not models:
                raise ValueError(f"Feature '{feature}' must contain a non-empty model mapping")
            for model_id, config in models.items():
                if not isinstance(model_id, str) or not model_id.strip():
                    raise ValueError(f"Feature '{feature}' contains an invalid model ID")
                if model_id in model_features:
                    raise ValueError(
                        f"Duplicate model ID '{model_id}' in features "
                        f"'{model_features[model_id]}' and '{feature}'"
                    )
                model_features[model_id] = feature
                if not isinstance(config, dict):
                    raise ValueError(f"Model '{model_id}' configuration must be a mapping")

        for feature, models in models_data.items():
            parsed_models[feature] = {}
            for model_id, config in models.items():
                if "alias_of" in config:
                    target_id = config["alias_of"]
                    if target_id == model_id:
                        raise ValueError(f"Model '{model_id}' cannot alias itself")
                    target_cfg = None
                    for other_models in models_data.values():
                        if isinstance(other_models, dict) and target_id in other_models:
                            target_cfg = other_models[target_id]
                            break
                    if not isinstance(target_cfg, dict):
                        raise ValueError(f"Model '{model_id}' aliases unknown model '{target_id}'")
                    if "alias_of" in target_cfg:
                        raise ValueError(f"Model '{model_id}' cannot alias another alias '{target_id}'")
                    merged = dict(target_cfg)
                    merged.update(config)
                    config = merged

                if "default_parameters" in config:
                    raise ValueError(f"Model '{model_id}' must move default_parameters into its isolated parameter YAML")
                capabilities = dict(config.get("capabilities") or {})
                if "parameter_ui" in capabilities:
                    raise ValueError(f"Model '{model_id}' must move capabilities.parameter_ui into its isolated parameter YAML")
                schema_version, parameters = load_parameter_document(config_file.parent, model_id, config.get("parameter_file"))
                config = dict(config)
                config["parameters"] = parameters
                config["parameter_schema_version"] = schema_version
                config["default_parameters"] = build_parameter_defaults(parameters)
                capabilities["parameter_ui"] = build_parameter_ui(parameters)
                config["capabilities"] = capabilities
                parsed_models[feature][model_id] = normalize_model_capabilities(
                    feature, model_id, ModelConfig(**config)
                )

        logger.info(
            "Loaded canonical model manifest %s: %d features, %d models",
            models_config_path, len(parsed_models),
            sum(len(models) for models in parsed_models.values()),
        )
        return parsed_models
    except Exception as exc:
        logger.exception("Invalid model manifest at %s", models_config_path)
        raise ValueError(
            f"Failed to load canonical model manifest {models_config_path}: {exc}"
        ) from exc


def load_logging_dict_config(config_path: str) -> Optional[Dict]:
    """Load logging configuration from YAML file in dictConfig format"""
    config_file = Path(config_path)

    if not config_file.exists():
        logger.warning(f"Logging config file {config_path} not found")
        return None

    try:
        with open(config_file, "r") as f:
            logging_config = yaml.safe_load(f)

        # Runtime logs live only in the repository-root logs/ directory.
        (Path(__file__).resolve().parents[2] / "logs").mkdir(parents=True, exist_ok=True)
        return logging_config
    except Exception as e:
        logger.error(f"Error loading logging config from {config_path}: {str(e)}")
        return None


# Global settings instance
settings: Optional[Settings] = None


def get_settings() -> Settings:
    """Get global settings instance"""
    global settings
    if settings is None:
        # Try to load from config files
        config_dir = Path(__file__).parent.parent / "config"
        system_config = config_dir / "system.yaml"
        models_config = config_dir / "models.yaml"

        candidate_settings = load_config_from_file(str(system_config))
        _validate_log_stream_config(candidate_settings.logging.stream)

        # Static API credentials come only from the runtime environment, never YAML.
        configured_api_key = os.getenv("P3D_API_KEY")
        if configured_api_key:
            candidate_settings.security.api_key = configured_api_key
            candidate_settings.security.api_key_required = True

        # If user authorization is turned on, force API key
        if candidate_settings.user_auth_enabled:
            candidate_settings.security.api_key_required = True

        # Load the canonical model manifest exactly once. A missing or invalid
        # manifest must fail startup rather than silently falling back to a second registry.
        if not models_config.is_file():
            raise FileNotFoundError(f"Canonical model manifest not found: {models_config}")
        models = load_models_config(str(models_config))
        if not models:
            raise RuntimeError(f"Canonical model manifest is empty or invalid: {models_config}")
        candidate_settings.models = models
        settings = candidate_settings

    return settings



def validate_quality_tier(value: Optional[str]) -> Optional[str]:
    """Validate request tier strings against known quality tiers."""
    if value is None:
        return None
    normalized = str(value).strip().lower()
    tiers = ("draft", "standard", "high", "production")
    if normalized not in tiers:
        raise ValueError(f"requested_quality must be one of: {', '.join(tiers)}")
    return normalized



def reload_settings() -> Settings:
    """Reload settings from config files, discarding cached instance."""
    global settings
    settings = None
    return get_settings()


def setup_logging(config: LoggingConfig):
    """Route Python application, API, scheduler and worker logs to one master file."""
    master_log = Path(__file__).resolve().parents[2] / "logs" / "master.log"
    master_log.parent.mkdir(parents=True, exist_ok=True)

    logging_yaml_path = Path(__file__).resolve().parent.parent / "config" / "logging.yaml"
    dict_config = load_logging_dict_config(str(logging_yaml_path)) if logging_yaml_path.exists() else None
    if dict_config:
        # Resolve the configured path against the repository rather than process CWD.
        for handler in dict_config.get("handlers", {}).values():
            if "filename" in handler:
                handler["filename"] = str(master_log)
        try:
            logging.config.dictConfig(dict_config)
            # Belt-and-suspenders: ensure JobContextFilter is attached to every
            # handler so job_id/stage/duration_ms defaults are always present,
            # even if the YAML filter reference is dropped later.
            for handler in logging.getLogger().handlers:
                if not any(isinstance(f, JobContextFilter) for f in handler.filters):
                    handler.addFilter(JobContextFilter())
            for name, lg in logging.Logger.manager.loggerDict.items():
                if isinstance(lg, logging.Logger):
                    for handler in lg.handlers:
                        if not any(isinstance(f, JobContextFilter) for f in handler.filters):
                            handler.addFilter(JobContextFilter())
            logging.getLogger(__name__).info("Logging configured: %s", master_log)
            return
        except Exception:
            logging.getLogger(__name__).exception("Failed to load YAML logging config; using the same master log")

    handler = logging.FileHandler(master_log, mode="a", encoding="utf-8")
    handler.addFilter(JobContextFilter())
    logging.basicConfig(
        level=getattr(logging, config.level.upper(), logging.INFO),
        format=config.format,
        handlers=[handler],
        force=True,
    )
    logging.getLogger(__name__).info("Logging configured: %s", master_log)


# def create_directories(storage_config: StorageConfig):
#     """Create necessary directories"""
#     directories = [
#         storage_config.input_dir,
#         storage_config.output_dir,
#         storage_config.log_dir,
#     ]

#     for directory in directories:
#         Path(directory).mkdir(parents=True, exist_ok=True)
#         logger.debug(f"Created/verified directory: {directory}")

from pathlib import Path

from core.config import load_models_config
from core.model_parameters import load_parameter_schema


def test_retopology_output_format_options_match_adapter_contract():
    """Adapter and /supported-formats expose obj/fbx/glb/ply; the schema must accept them."""
    config_dir = Path(__file__).resolve().parents[1] / "config"
    parsed = load_models_config(str(config_dir / "models.yaml"))
    cfg = parsed["mesh_retopology"]["triflow_retopology"]
    schema = load_parameter_schema(config_dir, "triflow_retopology", cfg.parameter_file)
    options = set(schema["output_format"]["options"])
    assert {"obj", "fbx", "glb", "ply"} <= options
    assert options <= set(cfg.supported_outputs)

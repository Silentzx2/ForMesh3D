"""
Test suite for TriFlow Retopology Adapter and Scheduler Integration.
"""
import sys
from pathlib import Path
import pytest
import yaml

# Ensure backend is on sys.path
backend_root = Path(__file__).resolve().parents[1]
repo_root = backend_root.parent
if str(backend_root) not in sys.path:
    sys.path.insert(0, str(backend_root))
if str(repo_root) not in sys.path:
    sys.path.insert(0, str(repo_root))

from backend.adapters.triflow.triflow_adapter import TriFlowRetopologyAdapter
from backend.core.models.base import BaseModel, ModelStatus


def test_triflow_adapter_initialization():
    """Verify TriFlow adapter initializes with correct metadata and base contracts."""
    adapter = TriFlowRetopologyAdapter(vram_requirement=10240)
    assert isinstance(adapter, BaseModel)
    assert adapter.model_id == "triflow_retopology"
    assert adapter.vram_requirement == 10240
    assert adapter.status == ModelStatus.UNLOADED
    assert adapter.feature_type == "mesh_retopology"


def test_triflow_checkpoint_resolution():
    """Verify TriFlow resolves the 3 required checkpoint paths under pretrained/TriFlow."""
    adapter = TriFlowRetopologyAdapter(vram_requirement=10240)
    ckpts = adapter._resolve_checkpoints()
    assert "flow_model" in ckpts
    assert "sdf_vae" in ckpts
    assert "nvv_vae" in ckpts
    assert ckpts["flow_model"].name == "flow_model.safetensors"
    assert ckpts["sdf_vae"].name == "sdf_vae.safetensors"
    assert ckpts["nvv_vae"].name == "nvv_vae.safetensors"


def test_triflow_parameter_schema_and_formats():
    """Verify TriFlow parameter schema and supported formats."""
    adapter = TriFlowRetopologyAdapter(vram_requirement=10240)
    schema = adapter.get_parameter_schema()
    params = schema["parameters"]
    assert "target_polycount" in params
    assert "poly_type" in params
    assert "quad_ratio" in params
    assert "qem_threshold" in params
    assert "preserve_features" in params
    assert "watertight" in params
    assert "output_format" in params

    formats = adapter.get_supported_formats()
    assert "glb" in formats["output"]
    assert "obj" in formats["output"]


def test_triflow_models_yaml_registration():
    """Verify triflow_retopology is properly registered in backend/config/models.yaml."""
    config_path = backend_root / "config" / "models.yaml"
    assert config_path.exists(), "models.yaml not found"

    with open(config_path, "r") as f:
        config = yaml.safe_load(f)

    retopo_models = config.get("mesh_retopology", {})
    assert "triflow_retopology" in retopo_models, "triflow_retopology missing in models.yaml"

    triflow_cfg = retopo_models["triflow_retopology"]
    assert triflow_cfg["enabled"] is True
    assert triflow_cfg["vram_requirement"] == 10240
    assert triflow_cfg["model_path"] == "backend/pretrained/TriFlow"
    assert triflow_cfg["capabilities"]["retopology"] is True
    assert triflow_cfg["capabilities"]["target_polycount"] is True
    assert triflow_cfg["capabilities"]["quad_ratio"] is True


def test_resolve_pretrained_honors_model_storage_root(tmp_path, monkeypatch):
    """Weights resolve under MODEL_STORAGE_ROOT, matching download_models.sh and backend/loader.py."""
    weights = tmp_path / "TriFlow"
    weights.mkdir()
    monkeypatch.setenv("MODEL_STORAGE_ROOT", str(tmp_path))
    from backend.core.utils.upstream import resolve_pretrained

    assert resolve_pretrained("TriFlow") == weights.resolve()


def test_triflow_missing_checkpoints_does_not_fall_back(monkeypatch):
    """A missing checkpoint must surface as an error, not a silent decimation fallback."""
    import backend.adapters.triflow.triflow_adapter as tf_mod

    adapter = TriFlowRetopologyAdapter(vram_requirement=10240)
    adapter.pipeline_components = None
    monkeypatch.setattr(adapter, "_load_model", lambda: None)
    # Bypass storage-root validation; the load guard under test runs before inference.
    monkeypatch.setattr(tf_mod, "_validate_mesh_path", lambda p: Path(p))

    with pytest.raises(RuntimeError, match="could not be loaded"):
        adapter._process_request({"mesh_path": __file__, "poly_type": "quad"})


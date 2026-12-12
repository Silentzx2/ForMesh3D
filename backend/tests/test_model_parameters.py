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


def test_partuv_parameter_schema_matches_implemented_adapter_controls():
    config_dir = Path(__file__).resolve().parents[1] / "config"
    model = load_models_config(str(config_dir / "models.yaml"))["uv_unwrapping"]["partuv_uv_unwrapping"]
    parameters = model.parameters

    assert set(parameters) == {
        "distortion_threshold", "output_format", "pack_method",
        "sample_on_faces", "sample_batch_size",
    }
    assert parameters["pack_method"]["options"] == ["blender", "auto"]
    for unsupported in ("unwrap_strategy", "atlas_resolution", "island_margin", "symmetry_stacking"):
        with pytest.raises(ValueError, match="unknown parameters"):
            validate_explicit_model_parameters({unsupported: True}, parameters, "partuv_uv_unwrapping")


def test_partuv_request_rejects_unimplemented_xatlas_packer():
    from pydantic import ValidationError
    from api.routers.mesh_uv_unwrapping import MeshUVUnwrappingRequest

    with pytest.raises(ValidationError, match="Pack method must be one of"):
        MeshUVUnwrappingRequest(mesh_path="mesh.obj", pack_method="xatlas")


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


def test_upstream_adapter_forwarding_and_generation_info(tmp_path, monkeypatch):
    import contextlib
    import types
    import trimesh
    from PIL import Image
    import adapters.trellis2.trellis2_adapter as t2_mod
    import adapters.pixal3d.pixal3d_adapter as p3d_mod
    from adapters.trellis2.trellis2_adapter import Trellis2ImageTo3DAdapter
    from adapters.pixal3d.pixal3d_adapter import Pixal3DImageToRawMeshAdapter

    fake_torch = types.SimpleNamespace(
        no_grad=contextlib.nullcontext,
        cuda=types.SimpleNamespace(is_available=lambda: False),
    )
    monkeypatch.setattr(t2_mod, "torch", None)
    monkeypatch.setattr(p3d_mod, "torch", None)

    img_path = tmp_path / "in.png"
    Image.new("RGB", (16, 16), "white").save(img_path)

    # 1. TRELLIS.2 forwards max_num_tokens & sampler overrides and reports exact generation_info
    t2 = Trellis2ImageTo3DAdapter.__new__(Trellis2ImageTo3DAdapter)
    t2_calls = []

    class _T2Pipe:
        def run(self, image, **kwargs):
            t2_calls.append(kwargs)
            return [trimesh.creation.box(extents=[0.4, 0.4, 0.4])]

    t2._pipeline = _T2Pipe()
    t2.get_versioned_output_path = lambda ws, op, ext: tmp_path / "t2.glb"
    t2_res = t2._process_request({
        "image_path": str(img_path),
        "seed": 42,
        "max_num_tokens": 16384,
        "sparse_structure_sampler_params": {"steps": 18},
    })
    assert t2_res["success"] is True
    assert t2_calls[0]["max_num_tokens"] == 16384
    assert t2_calls[0]["sparse_structure_sampler_params"]["steps"] == 18
    assert t2_res["generation_info"]["max_num_tokens"] == 16384

    # 2. Pixal3D forwards max_num_tokens & sampler overrides and reports exact generation_info
    p3d = Pixal3DImageToRawMeshAdapter.__new__(Pixal3DImageToRawMeshAdapter)
    p3d_calls = []

    class _P3DPipe:
        def run(self, image, **kwargs):
            p3d_calls.append(kwargs)
            return ([trimesh.creation.box()], {})

    p3d._pipeline = _P3DPipe()
    p3d.get_versioned_output_path = lambda ws, op, ext: tmp_path / "p3d.glb"
    p3d_res = p3d._process_request({
        "image_path": str(img_path),
        "seed": 5,
        "resolution": 1024,
        "max_num_tokens": 32768,
        "shape_slat_sampler_params": {"guidance_strength": 6.0},
    })
    assert p3d_res["success"] is True
    assert p3d_calls[0]["max_num_tokens"] == 32768
    assert p3d_calls[0]["shape_slat_sampler_params"] == {"guidance_strength": 6.0}
    assert p3d_res["generation_info"]["max_num_tokens"] == 32768

    # 3. TripoSR & Stable Fast 3D conditional forwarding (mock rembg if absent in API env)
    import sys
    if "rembg" not in sys.modules:
        monkeypatch.setitem(sys.modules, "rembg", types.ModuleType("rembg"))
    import adapters.triposr.triposr_adapter as tsr_mod
    import adapters.stable_fast_3d.stable_fast_3d_adapter as sf3d_mod
    from adapters.triposr.triposr_adapter import TripoSRAdapter
    from adapters.stable_fast_3d.stable_fast_3d_adapter import StableFast3DAdapter
    monkeypatch.setattr(tsr_mod, "torch", fake_torch)
    monkeypatch.setattr(sf3d_mod, "torch", fake_torch)

    tsr = TripoSRAdapter.__new__(TripoSRAdapter)
    tsr.feature_type = "image_to_3d"
    tsr.device = "cpu"
    tsr._rembg_session = object()
    tsr._remove_background = lambda img, _s: img
    tsr._resize_foreground = lambda img, _r: img
    tsr_extract = []

    class _TSRModel:
        def __call__(self, imgs, device):
            return ["code"]

        def extract_mesh(self, scene_codes, has_vertex_color, **kwargs):
            tsr_extract.append(kwargs)
            return [trimesh.creation.box()]

    tsr.model = _TSRModel()
    tsr._export_mesh = lambda mesh, baked, res, tag, **kw: (tmp_path / "tsr.glb")
    (tmp_path / "tsr.glb").write_bytes(b"glb")
    tsr._process_request({"image_path": str(img_path), "texture_enabled": False})
    tsr._process_request({"image_path": str(img_path), "texture_enabled": False, "threshold": 30.0})
    assert tsr_extract[0] == {"resolution": 512}
    assert tsr_extract[1] == {"resolution": 512, "threshold": 30.0}

    sf3d = StableFast3DAdapter.__new__(StableFast3DAdapter)
    sf3d.device = "cpu"
    sf3d.gpu_id = None
    sf3d._rembg_session = object()
    sf3d._remove_background = lambda img, _s: img
    sf3d._resize_foreground = lambda img, _r: img
    sf3d_calls = []

    class _SF3DPipe:
        def run_image(self, image, **kwargs):
            sf3d_calls.append(kwargs)
            return trimesh.creation.box(), {}

    sf3d._pipeline = _SF3DPipe()
    sf3d.get_versioned_output_path = lambda ws, op, ext: tmp_path / "sf3d.glb"
    sf3d._process_request({"image_path": str(img_path), "estimate_illumination": True})
    assert sf3d_calls[0]["estimate_illumination"] is True


def test_retopology_output_format_options_match_adapter_contract():
    """Adapter and /supported-formats expose obj/fbx/glb/ply; the schema must accept them."""
    from pathlib import Path
    config_dir = Path(__file__).resolve().parents[1] / "config"
    parsed = load_models_config(str(config_dir / "models.yaml"))
    cfg = parsed["mesh_retopology"]["triflow_retopology"]
    schema = load_parameter_schema(config_dir, "triflow_retopology", cfg.parameter_file)
    options = set(schema["output_format"]["options"])
    assert {"obj", "fbx", "glb", "ply"} <= options
    assert options <= set(cfg.supported_outputs)


import asyncio

from fastapi import HTTPException

from api.routers import system


class _Scheduler:
    async def get_job_status(self, job_id):
        return None


@pytest.mark.parametrize(
    "handler,args",
    [
        (system.get_job_result_info, ("job_missing",)),
        (system.download_candidate_mesh, ("job_missing", 0)),
        (system.download_candidate_thumbnail, ("job_missing", 0)),
    ],
)
def test_job_routes_accept_request_param(monkeypatch, handler, args):
    """Routes calling get_scheduler(request) must declare request, else NameError -> 500."""
    async def fake_scheduler(request):
        return _Scheduler()

    monkeypatch.setattr(system, "get_scheduler", fake_scheduler)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(handler(*args, request=None, _=True))
    assert exc.value.status_code == 404
    assert "Job not found" in str(exc.value.detail)

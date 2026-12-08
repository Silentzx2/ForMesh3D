"""Regression coverage for Batch 1 mesh-pipeline fixes."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import trimesh
import yaml

from core.scheduler.model_factory import ModelFactory, get_default_model_configs


ROOT = Path(__file__).resolve().parents[2]


def test_model_factory_keeps_native_textured_model_on_textured_feature():
    configs = get_default_model_configs()
    textured = ModelFactory.create_model_from_config(configs["stable_fast_3d_image_to_3d"])
    assert textured.feature_type == "image_to_3d"
    assert textured.model_id == "stable_fast_3d_image_to_3d"

    trellis = ModelFactory.create_model_from_config(configs["trellis_image_to_3d"])
    assert trellis.feature_type == "image_to_3d"



def test_scheduler_adapter_uses_manifest_settings_without_a_second_registry():
    from backend.api.dependencies import SchedulerAdapter
    from backend.core.config import Settings, load_models_config

    manifest = ROOT / "backend" / "config" / "models.yaml"
    settings = Settings(models=load_models_config(str(manifest)))
    scheduler = SchedulerAdapter(settings=settings)

    available = {feature: model_ids for feature, model_ids in settings.list_available_models().items() if model_ids}
    assert scheduler.get_available_models() == available
    assert scheduler.validate_model_preference("triflow_retopology", "mesh_retopology")
    assert not scheduler.validate_model_preference("trellis_text_mesh_painting", "text_mesh_painting")
    assert "triflow_retopology" in scheduler.model_configs
    assert not hasattr(scheduler, "_model_registry")
    assert not hasattr(SchedulerAdapter, "_cached_model_registry")


def test_remesh_contract_keeps_triflow_default():
    panel = (ROOT / "features" / "workspace" / "Panels" / "RemeshPanel.tsx").read_text(encoding="utf-8")
    workspace = (ROOT / "features" / "workspace" / "store" / "WorkspaceContext.tsx").read_text(encoding="utf-8")
    workspace_types = (ROOT / "features" / "workspace" / "types.ts").read_text(encoding="utf-8")
    registry = (ROOT / "backend" / "config" / "models.yaml").read_text(encoding="utf-8")
    api = (ROOT / "backend" / "api" / "routers" / "mesh_retopology.py").read_text(encoding="utf-8")
    factory = (ROOT / "backend" / "core" / "scheduler" / "model_factory.py").read_text(encoding="utf-8")
    inspector = (ROOT / "features" / "workspace" / "RightPanel" / "RightPropertyPanel.tsx").read_text(encoding="utf-8")

    # The workspace routes AI remeshing to TriFlow. FastMesh is fully removed.
    assert "model_preference: 'triflow_retopology'" in workspace
    assert not (ROOT / "features" / "workspace" / "services" / "meshProcessingBridge.ts").exists()
    assert not (ROOT / "features" / "workspace" / "Panels" / "EngineModeSelector.tsx").exists()
    assert "engineMode" not in workspace
    assert "fastmesh_v1k_retopology" not in registry
    assert "fastmesh_v1k_retopology" not in factory
    assert "fastmesh_v4k_retopology" not in registry
    assert "V4K" not in api
    assert "Deprecated compatibility field" in api

    # The former V1K variant state was written by the panel but never read or
    # forwarded to the API; the checkpoint identity belongs to the adapter.
    assert "variant: 'V1K'" not in panel
    assert "FastMesh Variant" not in inspector
    assert "variant" not in workspace_types
    assert "variant?: 'V1K'" not in workspace


def test_runtime_probe_inventory_includes_enabled_specialist_adapters():
    from backend.core.runtime_probe import _get_enabled_adapters, _get_installed_adapters

    model_config = yaml.safe_load(
        (ROOT / "backend" / "config" / "models.yaml").read_text(encoding="utf-8")
    )
    installed = set(_get_installed_adapters(model_config))
    enabled_model_ids = {
        model_id
        for section in model_config.values()
        if isinstance(section, dict)
        for model_id, config in section.items()
        if isinstance(config, dict) and config.get("enabled") is True
    }
    assert enabled_model_ids <= installed
    assert {
        "triflow_retopology",
        "partfield_segmentation",
    } <= installed
    assert set(_get_enabled_adapters(model_config, {})) == enabled_model_ids
    assert "fastmesh_v1k_retopology" not in installed


def test_trellis_text_painting_manifest_alias_is_registered():
    from backend.core.config import load_models_config
    from core.scheduler.model_factory import get_model_configs_from_settings

    manifest = load_models_config(str(ROOT / "backend" / "config" / "models.yaml"))
    model = manifest["text_mesh_painting"]["trellis_text_mesh_painting"]

    # Text-conditioned TRELLIS painting remains registered for compatibility but disabled.
    assert model.enabled is False
    assert model.alias_of == "trellis_image_mesh_painting"
    assert model.label == "Unsupported"
    assert "Disabled:" in model.description

    scheduler_configs = get_model_configs_from_settings(manifest)
    assert "trellis_text_mesh_painting" not in scheduler_configs
    assert model.adapter == {
        "module": "adapters.trellis.trellis_adapter",
        "class": "TrellisTextMeshPaintingAdapter",
    }



def test_tool_jobs_do_not_create_operation_scoped_storage_roots():
    """Derived mesh tools must publish into their workspace, not storage/<job_id>/."""
    scheduler = (
        ROOT / "backend" / "core" / "scheduler" / "multiprocess_scheduler.py"
    ).read_text(encoding="utf-8")
    output_block = scheduler.split("if _out_mesh_path:", 1)[1].split(
        "# The adapter output has now been copied to durable storage.", 1
    )[0]
    tool_branch = output_block.split("if is_tool_operation:", 1)[1].split(
        "                        else:\n                            # Only generation jobs",
        1,
    )[0]
    generation_branch = output_block.split(
        "                        else:\n                            # Only generation jobs", 1
    )[1]

    assert "canonical_root.mkdir" not in tool_branch
    assert "_legacy_job_root.rmdir()" in tool_branch
    assert "_operation_record.workspace_id" in tool_branch
    assert "requires an existing workspace_id" in tool_branch
    assert "canonical_root.mkdir(parents=True, exist_ok=True)" in generation_branch

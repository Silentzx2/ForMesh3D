"""
Phase 2 isolated tests for workflow schemas, node catalog, DAG validation,
SQLite persistence/revisions, sequential scheduler-backed execution,
cancellation, retry, startup recovery, and FastAPI router/OpenAPI contracts.
"""

from __future__ import annotations

import asyncio
import copy
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Ensure backend/ is on sys.path (matches pytest.ini)
_BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from api.dependencies import get_current_settings, get_database_manager, get_scheduler, verify_api_key
from api.routers.workflows import get_workflow_runner, router as workflows_router
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import AssetModel, WorkflowRunModel, WorkspaceModel, generate_asset_id
from services.workflows import (
    WorkflowRunnerService,
    get_workflow_node_catalog,
    normalize_workflow_definition,
    validate_workflow_definition,
)


def _make_fake_settings():
    return SimpleNamespace(
        models={
            "image_to_3d": {
                "hunyuan3d_shape_v21_image_to_3d": SimpleNamespace(
                    name="Hunyuan3D Shape v2.1",
                    enabled=True,
                    vram_requirement=12288,
                    default_parameters={"num_inference_steps": 30},
                    capabilities={"image_to_3d": True},
                    model_path="/nonexistent/path",
                ),
                "direct3d_s2_image_to_3d": SimpleNamespace(
                    name="Direct3D-S2",
                    enabled=False,
                    vram_requirement=16384,
                    default_parameters={},
                    capabilities={},
                    model_path=None,
                ),
            },
            "mesh_retopology": {
                "triflow_retopology": SimpleNamespace(
                    name="TriFlow Retopology",
                    enabled=True,
                    vram_requirement=4096,
                    default_parameters={"target_polycount": 50000},
                    capabilities={},
                    model_path="/nonexistent/retopo",
                ),
            },
        }
    )


def _sample_valid_graph() -> Dict[str, Any]:
    return {
        "format": "formesh3d.workflow",
        "schema_version": 1,
        "metadata": {"name": "Image to Retopo"},
        "nodes": [
            {
                "id": "n-img",
                "type": "image_input",
                "node_version": 1,
                "position": {"x": 80, "y": 120},
                "parameters": {},
                "input_bindings": {},
            },
            {
                "id": "n-gen",
                "type": "image_to_3d",
                "node_version": 1,
                "position": {"x": 380, "y": 120},
                "parameters": {"model_id": "hunyuan3d_shape_v21_image_to_3d"},
                "input_bindings": {},
            },
            {
                "id": "n-retopo",
                "type": "retopology",
                "node_version": 1,
                "position": {"x": 680, "y": 120},
                "parameters": {"model_id": "triflow_retopology"},
                "input_bindings": {},
            },
        ],
        "edges": [
            {
                "id": "e1",
                "source": {"node_id": "n-img", "port_id": "image"},
                "target": {"node_id": "n-gen", "port_id": "image"},
            },
            {
                "id": "e2",
                "source": {"node_id": "n-gen", "port_id": "mesh"},
                "target": {"node_id": "n-retopo", "port_id": "mesh"},
            },
        ],
        "viewport": {"x": 0, "y": 0, "zoom": 1},
    }


def _seed_workspace_and_image(db: DatabaseManager) -> tuple[str, str]:
    ws_id = "ws_test_001"
    ast_id = generate_asset_id()
    with db.get_session() as session:
        session.add(WorkspaceModel(workspace_id=ws_id, name="Test WS", status="active"))
        session.add(
            AssetModel(
                asset_id=ast_id,
                workspace_id=ws_id,
                file_type="png",
                relative_path=f"workspaces/{ws_id}/input.png",
                original_filename="input.png",
                byte_size=128,
                sha256="a" * 64,
                status="available",
            )
        )
        session.commit()
    return ws_id, ast_id


class _FakeScheduler:
    """In-memory scheduler double that records JobRequests and persists output assets."""

    def __init__(self, db: DatabaseManager, fail_on_feature: str | None = None):
        self.db = db
        self.fail_on_feature = fail_on_feature
        self.scheduled_requests: List[Any] = []
        self.cancelled_jobs: List[str] = []
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._counter = 0

    async def schedule_job(self, job_request) -> str:
        self._counter += 1
        job_id = f"job_fake_{self._counter}"
        self.scheduled_requests.append(job_request)

        ws_id = job_request.inputs["workspace_id"]
        op_id = job_request.inputs["operation_id"]

        if self.fail_on_feature and job_request.feature == self.fail_on_feature:
            self._jobs[job_id] = {"job_id": job_id, "status": "failed", "error": "CUDA out of memory"}
            return job_id

        out_ast_id = generate_asset_id()
        with self.db.get_session() as session:
            session.add(
                AssetModel(
                    asset_id=out_ast_id,
                    workspace_id=ws_id,
                    operation_id=op_id,
                    operation_type=job_request.feature,
                    file_type="glb",
                    relative_path=f"workspaces/{ws_id}/{out_ast_id}.glb",
                    original_filename=f"{out_ast_id}.glb",
                    byte_size=256,
                    sha256="b" * 64,
                    status="available",
                )
            )
            session.commit()

        self._jobs[job_id] = {
            "job_id": job_id,
            "status": "completed",
            "result": {"asset_id": out_ast_id, "mesh_path": f"workspaces/{ws_id}/{out_ast_id}.glb"},
        }
        return job_id

    async def get_job_status(self, job_id: str) -> Dict[str, Any]:
        return self._jobs[job_id]

    async def cancel_job(self, job_id: str) -> bool:
        self.cancelled_jobs.append(job_id)
        if job_id in self._jobs:
            self._jobs[job_id]["status"] = "cancelled"
        return True


def test_normalize_and_validate_graph_and_cycles(tmp_path):
    db = DatabaseManager(f"sqlite:///{tmp_path / 'wf.db'}")
    catalog = get_workflow_node_catalog(_make_fake_settings())

    defn = normalize_workflow_definition(_sample_valid_graph())
    res = validate_workflow_definition(defn, catalog, db=db)
    assert res.valid is True
    assert res.execution_order == ["n-img", "n-gen", "n-retopo"]

    empty_res = validate_workflow_definition(
        normalize_workflow_definition(
            {
                "format": "formesh3d.workflow",
                "schema_version": 1,
                "metadata": {"name": "Empty"},
                "nodes": [],
                "edges": [],
            }
        ),
        catalog,
    )
    assert empty_res.valid is False
    assert any(d.id == "empty-graph" for d in empty_res.diagnostics)

    # Cycle detection via graphlib.TopologicalSorter
    cyclic = _sample_valid_graph()
    cyclic["edges"].append(
        {
            "id": "e-cycle",
            "source": {"node_id": "n-retopo", "port_id": "mesh"},
            "target": {"node_id": "n-gen", "port_id": "image"},
        }
    )
    cyclic_res = validate_workflow_definition(normalize_workflow_definition(cyclic), catalog)
    assert cyclic_res.valid is False
    assert any("type mismatch" in d.message.lower() for d in cyclic_res.diagnostics)

    # Pure cycle with matching MESH -> MESH ports
    pure_cycle = {
        "format": "formesh3d.workflow",
        "schema_version": 1,
        "metadata": {"name": "Cycle"},
        "nodes": [
            {"id": "a", "type": "retopology", "node_version": 1, "parameters": {"model_id": "triflow_retopology"}},
            {"id": "b", "type": "uv_unwrap", "node_version": 1, "parameters": {"model_id": "partuv_uv_unwrapping"}},
        ],
        "edges": [
            {"id": "e1", "source": {"node_id": "a", "port_id": "mesh"}, "target": {"node_id": "b", "port_id": "mesh"}},
            {"id": "e2", "source": {"node_id": "b", "port_id": "mesh"}, "target": {"node_id": "a", "port_id": "mesh"}},
        ],
    }
    pure_res = validate_workflow_definition(normalize_workflow_definition(pure_cycle), catalog)
    assert pure_res.valid is False
    assert any("cycle" in d.message.lower() for d in pure_res.diagnostics)

    # Unsupported future schema version
    bad_ver = _sample_valid_graph()
    bad_ver["schema_version"] = 99
    with pytest.raises(ValueError, match="schema_version"):
        normalize_workflow_definition(bad_ver)


def test_sequential_execution_handoff_fail_fast_and_recovery(tmp_path):
    db = DatabaseManager(f"sqlite:///{tmp_path / 'run.db'}")
    ws_id, img_asset_id = _seed_workspace_and_image(db)
    catalog = get_workflow_node_catalog(_make_fake_settings())
    graph = _sample_valid_graph()
    graph["nodes"].append(
        {
            "id": "n-txt",
            "type": "text_input",
            "node_version": 1,
            "position": {"x": 80, "y": 320},
            "parameters": {"prompt": "stylized stone gargoyle"},
            "input_bindings": {},
        }
    )
    graph["edges"].append(
        {
            "id": "e-txt",
            "source": {"node_id": "n-txt", "port_id": "text"},
            "target": {"node_id": "n-gen", "port_id": "text"},
        }
    )
    defn = normalize_workflow_definition(graph)
    val = validate_workflow_definition(
        defn, catalog, db=db, workspace_id=ws_id,
        runtime_inputs={"n-img": {"asset_id": img_asset_id}},
    )
    assert val.valid is True

    runner = WorkflowRunnerService(db=db, poll_interval_s=0.01)
    scheduler = _FakeScheduler(db=db)

    async def _run_all():
        # 1. Happy path + idempotency deduplication
        r1, att1, is_new1 = await runner.start_run(
            definition=defn,
            execution_order=val.execution_order,
            workspace_id=ws_id,
            scheduler=scheduler,
            catalog=catalog,
            runtime_inputs={"n-img": {"asset_id": img_asset_id}},
            idempotency_key="idem-123",
            run_in_background=False,
        )
        assert is_new1 is True
        assert r1["status"] == "completed"
        assert len(att1) == 4
        assert all(a["status"] == "completed" for a in att1)
        by_node = {a["node_id"]: a for a in att1}
        # Downstream retopology received the generated mesh asset ID from image_to_3d
        assert by_node["n-retopo"]["input_asset_ids"]["mesh"] == by_node["n-gen"]["output_asset_id"]
        assert by_node["n-gen"]["operation_id"].startswith("op_")
        assert by_node["n-gen"]["job_id"].startswith("job_fake_")
        assert scheduler.scheduled_requests[0].inputs["prompt"] == "stylized stone gargoyle"
        assert Path(scheduler.scheduled_requests[0].inputs["image_path"]).is_absolute()
        assert Path(scheduler.scheduled_requests[1].inputs["mesh_path"]).is_absolute()

        # Runner singleton is keyed by database_url, not id(db)
        db_clone = DatabaseManager(db.database_url)
        assert get_workflow_runner(db) is get_workflow_runner(db_clone)

        # Duplicate idempotency key returns same run without rescheduling
        r_dup, _, is_new_dup = await runner.start_run(
            definition=defn,
            execution_order=val.execution_order,
            workspace_id=ws_id,
            scheduler=scheduler,
            catalog=catalog,
            runtime_inputs={"n-img": {"asset_id": img_asset_id}},
            idempotency_key="idem-123",
            run_in_background=False,
        )
        assert is_new_dup is False
        assert r_dup["run_id"] == r1["run_id"]
        assert len(scheduler.scheduled_requests) == 2

        # 2. Fail-fast skips downstream node when upstream fails
        failing_scheduler = _FakeScheduler(db=db, fail_on_feature="image_to_3d")
        r_fail, att_fail, _ = await runner.start_run(
            definition=defn,
            execution_order=val.execution_order,
            workspace_id=ws_id,
            scheduler=failing_scheduler,
            catalog=catalog,
            runtime_inputs={"n-img": {"asset_id": img_asset_id}},
            run_in_background=False,
        )
        assert r_fail["status"] == "failed"
        fail_by_node = {a["node_id"]: a for a in att_fail}
        assert fail_by_node["n-img"]["status"] == "completed"
        assert fail_by_node["n-txt"]["status"] == "completed"
        assert fail_by_node["n-gen"]["status"] == "failed"
        assert fail_by_node["n-retopo"]["status"] == "skipped"

        # 3. Uploaded file_id input resolution (image_input bound by file_id, not asset_id)
        async def _fake_resolve_file(fid: str, file_store=None):
            assert fid == "file_uploaded_img"
            return "/tmp/fake_uploaded.png"

        runner._resolve_uploaded_file_path = _fake_resolve_file  # type: ignore[method-assign]
        file_sched = _FakeScheduler(db=db)
        r_file, att_file, _ = await runner.start_run(
            definition=defn,
            execution_order=val.execution_order,
            workspace_id=ws_id,
            scheduler=file_sched,
            catalog=catalog,
            runtime_inputs={"n-img": {"file_id": "file_uploaded_img"}},
            run_in_background=False,
        )
        assert r_file["status"] == "completed"
        assert file_sched.scheduled_requests[0].inputs["image_file_id"] == "file_uploaded_img"
        assert file_sched.scheduled_requests[0].inputs["image_path"] == "/tmp/fake_uploaded.png"

    asyncio.run(_run_all())

    # 3. Startup orphan recovery marks active runs interrupted
    run_orphan, _, _ = db.create_workflow_run(
        workspace_id=ws_id,
        snapshot={"definition": defn.model_dump(), "execution_order": val.execution_order},
        node_specs=[("n-img", "image_input")],
    )
    db.update_workflow_run_status(run_orphan["run_id"], status="running")
    recovered = db.recover_orphaned_workflow_runs()
    assert recovered == 1
    loaded = db.get_workflow_run(run_orphan["run_id"])
    assert loaded is not None and loaded[0]["status"] == "interrupted"

    run_live, _, _ = db.create_workflow_run(
        workspace_id=ws_id,
        snapshot={"definition": defn.model_dump(), "execution_order": val.execution_order},
        node_specs=[("n-img", "image_input")],
    )
    assert db.recover_orphaned_workflow_runs(stale_after_seconds=60) == 0
    live = db.get_workflow_run(run_live["run_id"])
    assert live is not None and live[0]["status"] == "queued"

    from datetime import datetime, timedelta
    with db.get_session() as session:
        row = session.query(WorkflowRunModel).filter_by(run_id=run_live["run_id"]).first()
        row.heartbeat_at = datetime.utcnow() - timedelta(seconds=120)
        session.commit()
    assert db.recover_orphaned_workflow_runs(stale_after_seconds=60) == 1
    stale = db.get_workflow_run(run_live["run_id"])
    assert stale is not None and stale[0]["status"] == "interrupted"


def test_cancel_run_cancels_queued_operation(tmp_path):
    db = DatabaseManager(f"sqlite:///{tmp_path / 'cancel-op.db'}")
    with db.get_session() as session:
        session.add(WorkspaceModel(workspace_id="ws_cancel_op", name="Cancel operation"))
        session.commit()
    run, attempts, _ = db.create_workflow_run(
        workspace_id="ws_cancel_op",
        snapshot={"definition": {}},
        node_specs=[("n-gen", "image_to_3d")],
    )
    op_id = "op_test_cancel_1"
    db.enqueue_operation(
        operation_id=op_id,
        workspace_id="ws_cancel_op",
        operation_type="image_to_3d",
    )
    db.update_workflow_node_attempt(
        attempts[0]["attempt_id"], status="queued", operation_id=op_id
    )

    runner = WorkflowRunnerService(db=db, poll_interval_s=0.01)
    asyncio.run(runner.cancel_run(run["run_id"]))

    assert db.get_operation(op_id).execution_status == "cancelled"
    loaded = db.get_workflow_run(run["run_id"])
    assert loaded is not None
    assert loaded[0]["status"] == "cancelled"
    assert loaded[1][0]["status"] == "cancelled"


def test_workflows_api_crud_revisions_import_export_and_openapi(tmp_path):
    db = DatabaseManager(f"sqlite:///{tmp_path / 'api.db'}")
    ws_id, img_asset_id = _seed_workspace_and_image(db)
    fake_settings = _make_fake_settings()
    fake_scheduler = _FakeScheduler(db=db)

    app = FastAPI()
    app.state.scheduler = fake_scheduler
    app.include_router(workflows_router, prefix="/api/v1")
    app.dependency_overrides[verify_api_key] = lambda: True
    app.dependency_overrides[get_current_settings] = lambda: fake_settings
    app.dependency_overrides[get_database_manager] = lambda: db

    async def _fake_sched(_req=None):
        return fake_scheduler

    app.dependency_overrides[get_scheduler] = _fake_sched

    with TestClient(app) as client:
        # OpenAPI schema includes /api/v1/workflows routes
        openapi = client.get("/openapi.json").json()
        assert "/api/v1/workflows/catalog" in openapi["paths"]
        assert "/api/v1/workflows/validate" in openapi["paths"]
        assert "/api/v1/workflows/runs" in openapi["paths"]

        # Catalog
        cat_resp = client.get("/api/v1/workflows/catalog")
        assert cat_resp.status_code == 200
        catalog_nodes = cat_resp.json()["nodes"]
        assert len(catalog_nodes) == 11
        assert any(n["node_type"] == "mesh_refinement" for n in catalog_nodes)

        # Create workflow
        graph = _sample_valid_graph()
        create_resp = client.post(
            "/api/v1/workflows",
            json={"name": "My Workflow", "workspace_id": ws_id, "definition": graph},
        )
        assert create_resp.status_code == 201
        wf = create_resp.json()["workflow"]
        wf_id = wf["workflow_id"]
        assert wf["current_revision"] == 1

        # Optimistic revision update succeeds with expected_revision=1
        graph["metadata"]["name"] = "My Workflow v2"
        upd_ok = client.put(
            f"/api/v1/workflows/{wf_id}",
            json={"name": "My Workflow v2", "expected_revision": 1, "definition": graph},
        )
        assert upd_ok.status_code == 200
        assert upd_ok.json()["workflow"]["current_revision"] == 2

        # Stale revision returns 409 Conflict
        upd_stale = client.put(
            f"/api/v1/workflows/{wf_id}",
            json={"name": "Stale", "expected_revision": 1, "definition": graph},
        )
        assert upd_stale.status_code == 409

        # Revisions & export/import
        revs = client.get(f"/api/v1/workflows/{wf_id}/revisions").json()["revisions"]
        assert [r["revision_number"] for r in revs] == [2, 1]

        exported = client.get(f"/api/v1/workflows/{wf_id}/export").json()
        imp = client.post("/api/v1/workflows/import", json={"definition": exported})
        assert imp.status_code == 200
        assert imp.json()["validation"]["valid"] is True

        # Soft delete
        del_resp = client.delete(f"/api/v1/workflows/{wf_id}")
        assert del_resp.status_code == 200
        assert client.get(f"/api/v1/workflows/{wf_id}").status_code == 404

        # Validate endpoint rejects missing workspace asset
        val_bad = client.post(
            "/api/v1/workflows/validate",
            json={
                "definition": graph,
                "workspace_id": ws_id,
                "runtime_inputs": {"n-img": {"asset_id": "ast_does_not_exist"}},
                "require_model_weights": False,
            },
        )
        assert val_bad.status_code == 200
        assert val_bad.json()["valid"] is False

        # Validate endpoint accepts valid workspace asset
        val_ok = client.post(
            "/api/v1/workflows/validate",
            json={
                "definition": graph,
                "workspace_id": ws_id,
                "runtime_inputs": {"n-img": {"asset_id": img_asset_id}},
                "require_model_weights": False,
            },
        )
        assert val_ok.status_code == 200
        assert val_ok.json()["valid"] is True

        val_weights = client.post(
            "/api/v1/workflows/validate",
            json={
                "definition": graph,
                "workspace_id": ws_id,
                "runtime_inputs": {"n-img": {"asset_id": img_asset_id}},
            },
        )
        assert val_weights.status_code == 200
        assert val_weights.json()["valid"] is False
        assert any(d["id"].startswith("weights-missing-") for d in val_weights.json()["diagnostics"])

        # Start run via HTTP (with reserved key injection attempt in node parameters)
        graph["nodes"][1]["parameters"]["image_path"] = "/etc/passwd"
        run_resp = client.post(
            "/api/v1/workflows/runs",
            json={
                "workspace_id": ws_id,
                "definition": graph,
                "runtime_inputs": {"n-img": {"asset_id": img_asset_id}},
                "idempotency_key": "http-run-1",
                "require_model_weights": False,
            },
        )
        assert run_resp.status_code == 201
        run_id = run_resp.json()["run"]["run_id"]

        duplicate_resp = client.post(
            "/api/v1/workflows/runs",
            json={
                "workspace_id": ws_id,
                "definition": graph,
                "runtime_inputs": {"n-img": {"asset_id": img_asset_id}},
                "idempotency_key": "http-run-1",
                "require_model_weights": False,
            },
        )
        assert duplicate_resp.status_code == 201
        assert duplicate_resp.json()["deduplicated"] is True
        assert duplicate_resp.json()["run"]["run_id"] == run_id

        conflicting_graph = copy.deepcopy(graph)
        conflicting_graph["metadata"]["name"] = "Different request"
        conflict_resp = client.post(
            "/api/v1/workflows/runs",
            json={
                "workspace_id": ws_id,
                "definition": conflicting_graph,
                "runtime_inputs": {"n-img": {"asset_id": img_asset_id}},
                "idempotency_key": "http-run-1",
                "require_model_weights": False,
            },
        )
        assert conflict_resp.status_code == 409

        # Poll run status via HTTP until background task finishes (or check immediately)
        import time as _time
        for _ in range(20):
            get_run = client.get(f"/api/v1/workflows/runs/{run_id}")
            assert get_run.status_code == 200
            if get_run.json()["run"]["status"] == "completed":
                break
            _time.sleep(0.05)
        assert len(fake_scheduler.scheduled_requests) >= 1
        # Reserved key /etc/passwd must never override resolved image_path
        assert fake_scheduler.scheduled_requests[0].inputs["image_path"] != "/etc/passwd"

        # Cancel run via HTTP (idempotent on completed/active runs)
        cancel_resp = client.post(f"/api/v1/workflows/runs/{run_id}/cancel")
        assert cancel_resp.status_code == 200

        # List runs via HTTP
        list_runs = client.get(f"/api/v1/workflows/runs?workspace_id={ws_id}")
        assert list_runs.status_code == 200
        assert any(r["run_id"] == run_id for r in list_runs.json()["runs"])


def test_workflow_validation_rejects_unbound_and_wrong_type_assets(tmp_path):
    db = DatabaseManager(f"sqlite:///{tmp_path / 'input-validation.db'}")
    ws_id, _ = _seed_workspace_and_image(db)
    catalog = get_workflow_node_catalog(_make_fake_settings())
    graph = _sample_valid_graph()
    image_node = next(node for node in graph["nodes"] if node["id"] == "n-img")
    image_node["input_bindings"] = {}
    definition = normalize_workflow_definition(graph)
    unbound = validate_workflow_definition(
        definition, catalog, db=db, workspace_id=ws_id, runtime_inputs={}
    )
    assert unbound.valid is False
    assert any(d.id == "missing-binding-n-img" for d in unbound.diagnostics)

    mesh_asset_id = generate_asset_id()
    with db.get_session() as session:
        session.add(
            AssetModel(
                asset_id=mesh_asset_id,
                workspace_id=ws_id,
                file_type="mesh",
                relative_path=f"workspaces/{ws_id}/wrong-type.glb",
                original_filename="wrong-type.glb",
                byte_size=32,
                sha256="c" * 64,
                status="available",
            )
        )
        session.commit()
    wrong_type = validate_workflow_definition(
        definition, catalog, db=db, workspace_id=ws_id,
        runtime_inputs={"n-img": {"asset_id": mesh_asset_id}},
    )
    assert wrong_type.valid is False
    assert any(d.id == "asset-type-n-img" for d in wrong_type.diagnostics)


def test_dynamic_yaml_params_and_output_mesh_node(tmp_path: Path):
    """Workflow catalog synthesizes YAML extra params & runner executes terminal output_mesh."""
    fake_settings = SimpleNamespace(
        models={
            "image_to_3d": {
                "custom_yaml_model": SimpleNamespace(
                    name="Custom YAML Model",
                    enabled=True,
                    supported_outputs=["glb", "obj", "glb"],
                    vram_requirement=8192,
                    default_parameters={"num_inference_steps": 24},
                    capabilities={
                        "supported_texture_resolutions": ["512", "1K", "2K", "2K"],
                        "default_texture_resolution": "2K",
                        "supports_pbr": True,
                        "supports_delighting": True,
                        "min_polycount": 1000,
                        "max_polycount": 200000,
                        "polycount_step": 1000,
                        "supports_quad_topology": True,
                        "parameter_ui": {
                            "num_inference_steps": {"widget": "slider", "min": 5, "max": 50, "step": 1},
                        },
                    },
                    model_path=None,
                ),
                "single_fmt_model": SimpleNamespace(
                    name="Single Format Model",
                    enabled=True,
                    supported_outputs=["glb"],
                    vram_requirement=4096,
                    default_parameters={},
                    capabilities={},
                    model_path=None,
                ),
            }
        }
    )
    catalog = get_workflow_node_catalog(fake_settings)
    by_type = {c.node_type: c for c in catalog}

    # Single-output models omit output_format select from parameter_ui
    single_fmt_ui = by_type["image_to_3d"].models[1].capabilities.get("parameter_ui", {})
    assert "output_format" not in single_fmt_ui

    # Terminal output_mesh node exists in output category
    assert "output_mesh" in by_type
    assert by_type["output_mesh"].category == "output"
    assert [p.id for p in by_type["output_mesh"].inputs] == ["mesh"]
    assert by_type["output_mesh"].outputs == []

    # Dynamic YAML-driven parameter synthesis
    model = by_type["image_to_3d"].models[0]
    ui = model.capabilities["parameter_ui"]
    assert ui["output_format"] == {"widget": "select", "options": ["glb", "obj"]}
    assert model.default_parameters["output_format"] == "glb"
    assert ui["seed"] == {"widget": "number", "min": 0}
    assert model.default_parameters["seed"] == 42
    assert ui["texture_resolution"] == {"widget": "pills", "options": [512, 1024, 2048]}
    assert model.default_parameters["texture_resolution"] == 2048
    assert ui["enable_pbr"] == {"widget": "toggle"}
    assert ui["delight"] == {"widget": "toggle"}
    assert ui["target_polycount"] == {"widget": "slider", "min": 1000, "max": 200000, "step": 1000}
    assert ui["poly_type"] == {"widget": "pills", "options": ["triangle", "quad"]}

    # Execute graph terminating in output_mesh and passing string texture_resolution
    db = DatabaseManager(f"sqlite:///{tmp_path / 'out_node.db'}")
    ws_id, img_asset_id = _seed_workspace_and_image(db)

    graph = {
        "format": "formesh3d.workflow",
        "schema_version": 1,
        "metadata": {"name": "With Output Mesh"},
        "nodes": [
            {"id": "n-img", "type": "image_input", "node_version": 1, "position": {"x": 0, "y": 0}, "parameters": {}, "input_bindings": {"asset_id": img_asset_id}},
            {"id": "n-gen", "type": "image_to_3d", "node_version": 1, "position": {"x": 200, "y": 0}, "parameters": {"model_id": "custom_yaml_model", "texture_resolution": "2K", "seed": 99}, "input_bindings": {}},
            {"id": "n-out", "type": "output_mesh", "node_version": 1, "position": {"x": 400, "y": 0}, "parameters": {"label": "Hero Mesh"}, "input_bindings": {}},
        ],
        "edges": [
            {"id": "e1", "source": {"node_id": "n-img", "port_id": "image"}, "target": {"node_id": "n-gen", "port_id": "image"}},
            {"id": "e2", "source": {"node_id": "n-gen", "port_id": "mesh"}, "target": {"node_id": "n-out", "port_id": "mesh"}},
        ],
        "viewport": {"x": 0, "y": 0, "zoom": 1},
    }
    defn = normalize_workflow_definition(graph)
    val = validate_workflow_definition(defn, catalog, db=db, workspace_id=ws_id)
    assert val.valid is True

    runner = WorkflowRunnerService(db=db, poll_interval_s=0.01)
    sched = _FakeScheduler(db=db)
    run_row, attempts, _ = asyncio.run(
        runner.start_run(
            definition=defn,
            execution_order=val.execution_order,
            workspace_id=ws_id,
            scheduler=sched,
            catalog=catalog,
            run_in_background=False,
        )
    )
    assert run_row["status"] == "completed"
    # output_mesh completes using upstream generated asset without spawning a redundant GPU job
    assert len(sched.scheduled_requests) == 1
    assert sched.scheduled_requests[0].inputs["texture_resolution"] == 2048
    assert sched.scheduled_requests[0].inputs["seed"] == 99
    att_by_node = {a["node_id"]: a for a in attempts}
    assert att_by_node["n-out"]["status"] == "completed"
    assert att_by_node["n-out"]["output_asset_id"] == att_by_node["n-gen"]["output_asset_id"]
    assert att_by_node["n-out"]["input_asset_ids"] == {"mesh": att_by_node["n-gen"]["output_asset_id"]}


def test_workflow_catalog_exposes_yaml_parameters_and_validates_node_values(tmp_path: Path):
    from core.model_parameters import validate_parameter_schema

    schema = validate_parameter_schema({
        "num_inference_steps": {
            "type": "integer",
            "default": 50,
            "min": 20,
            "max": 60,
            "step": 5,
            "widget": "slider",
            "owner": "model",
            "visibility": "visible",
        }
    })
    fake_settings = SimpleNamespace(
        models={
            "image_to_3d": {
                "yaml_model": SimpleNamespace(
                    name="YAML Model",
                    enabled=True,
                    supported_outputs=["glb"],
                    vram_requirement=8192,
                    parameter_schema_version=1,
                    parameters=schema,
                    default_parameters={"num_inference_steps": 50},
                    capabilities={},
                    model_path=None,
                )
            }
        }
    )
    catalog = get_workflow_node_catalog(fake_settings)
    gen_entry = next(c for c in catalog if c.node_type == "image_to_3d")
    assert gen_entry.models[0].parameters["num_inference_steps"]["default"] == 50

    db = DatabaseManager(f"sqlite:///{tmp_path / 'val_params.db'}")
    ws_id, img_asset_id = _seed_workspace_and_image(db)
    bad_graph = normalize_workflow_definition({
        "format": "formesh3d.workflow",
        "schema_version": 1,
        "metadata": {"name": "Bad Params"},
        "nodes": [
            {"id": "n-img", "type": "image_input", "node_version": 1, "position": {"x": 0, "y": 0}, "parameters": {}, "input_bindings": {"asset_id": img_asset_id}},
            {"id": "n-gen", "type": "image_to_3d", "node_version": 1, "position": {"x": 200, "y": 0}, "parameters": {"model_id": "yaml_model", "model_parameters": {"num_inference_steps": 999}}, "input_bindings": {}},
        ],
        "edges": [{"id": "e1", "source": {"node_id": "n-img", "port_id": "image"}, "target": {"node_id": "n-gen", "port_id": "image"}}],
        "viewport": {"x": 0, "y": 0, "zoom": 1},
    })
    res = validate_workflow_definition(bad_graph, catalog, db=db, workspace_id=ws_id)
    assert res.valid is False
    assert any(d.id == "invalid-params-n-gen" for d in res.diagnostics)

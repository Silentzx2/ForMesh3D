"""End-to-end 3D generation & production tests wired against the REAL FastAPI routers."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Dict, List

import httpx
import pytest
from agno.models.response import ModelResponse
from fastapi import FastAPI
from PIL import Image

from api.dependencies import verify_api_key
from api.routers import (
    agent as agent_router,
    motion_generation as motion_router,
    system as system_router,
    workflows as workflows_router,
)
from conftest import ScriptedAgnoModel, make_tool_call
from core.scheduler.database_manager import DatabaseManager
from core.utils import file_utils
from services import workflows as workflow_services
from services.agent import (
    AgnoAgentRuntime,
    ConversationManager,
    ModelMetadataClient,
    ToolExecutor,
)


class _DummyScheduler:
    """In-memory scheduler stand-in supporting real workflows & motion routers."""

    def __init__(self, jobs_status: str = "completed"):
        self.scheduled: List[Any] = []
        self.cancelled: List[str] = []
        self.jobs_status = jobs_status
        self.model_registry: Dict[str, Any] = {}

    async def schedule_job(self, job_request: Any) -> str:
        job_id = f"job_e2e_{len(self.scheduled) + 1}"
        self.scheduled.append((job_id, job_request))
        return job_id

    async def get_job_status(self, job_id: str) -> Dict[str, Any]:
        return {
            "job_id": job_id,
            "status": self.jobs_status,
            "progress": 1.0 if self.jobs_status == "completed" else 0.5,
        }

    async def cancel_job(self, job_id: str) -> bool:
        self.cancelled.append(job_id)
        return True

    def validate_model_preference(self, model_id: str, feature: str) -> bool:
        return True

    def get_available_models(self, feature: str | None = None) -> Dict[str, List[str]]:
        all_models = {
            "mesh_lod": ["meshoptimizer_lod"],
            "mesh_collision": ["coacd_collision"],
            "mesh_bake": ["blender_bake"],
            "motion_generation": ["ardy_motion_generation"],
        }
        if feature:
            return {feature: all_models.get(feature, [])}
        return all_models


def _parse_sse(raw_body: str) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    for block in raw_body.split("\n\n"):
        for line in block.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: "):]))
    return events


def _build_full_real_app(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    model_factory: Any = None,
) -> tuple[FastAPI, AgnoAgentRuntime, _DummyScheduler, Path]:
    storage_dir = tmp_path / "storage"
    storage_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("STORAGE_LOCAL_PATH", str(storage_dir))
    file_utils._workspace_storage_instance = None

    app = FastAPI()
    scheduler = _DummyScheduler()
    app.state.scheduler = scheduler
    app.state.file_store = None

    app.include_router(system_router.router, prefix="/api/v1/system")
    app.include_router(workflows_router.router, prefix="/api/v1")
    app.include_router(motion_router.router, prefix="/api/v1")
    app.include_router(agent_router.router, prefix="/api/v1")

    # Expose exact real /api/v1/file-upload/list JSON-array contract without pulling heavy optional deps
    @app.get("/api/v1/file-upload/list")
    async def list_uploads_contract(file_type: str | None = None):
        rows = [
            {
                "file_id": "file_robot_ws",
                "filename": "robot.png",
                "file_type": "image",
                "workspace_id": "ws_3d_real",
                "asset_id": "asset_img_robot",
            },
            {
                "file_id": "file_secret_other",
                "filename": "secret_other.png",
                "file_type": "image",
                "workspace_id": "ws_other",
                "asset_id": "asset_img_other",
            },
        ]
        if file_type:
            rows = [r for r in rows if r["file_type"] == file_type]
        return rows

    app.dependency_overrides[verify_api_key] = lambda: True

    transport = httpx.ASGITransport(app=app)
    runtime = AgnoAgentRuntime(
        metadata_client=ModelMetadataClient(request_timeout=30),
        conversation_manager=ConversationManager(max_history_tokens=4096, max_tool_result_bytes=16384),
        tool_executor=ToolExecutor(
            api_base_url="http://testserver",
            api_key=None,
            timeout=30,
            transport=transport,
        ),
        max_tool_rounds=10,
        max_wall_clock_seconds=60,
        model_factory=model_factory,
    )
    app.state.agent_orchestrator = runtime
    return app, runtime, scheduler, storage_dir


@pytest.mark.asyncio
async def test_real_routers_image_asset_to_3d_workflow_dag_lifecycle(
    isolated_data_dir: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    import importlib.util
    # Simulate installed weights on GPU host while exercising ALL real workflow validation/SQLite paths
    monkeypatch.setattr(workflow_services, "_check_weights_available", lambda _cfg: True)
    if importlib.util.find_spec("numpy") is None:
        async def _no_file_bindings(*_args, **_kwargs):
            return []
        monkeypatch.setattr(workflows_router, "_validate_uploaded_file_bindings", _no_file_bindings)

    def factory(hosted_config, reasoning_effort, http_client):
        leader_step = {"n": 0}
        wf_step = {"n": 0}
        state_bag: Dict[str, Any] = {}

        def handler(idx, messages, tools, effort):
            tool_names = {(t.get("function") or {}).get("name") for t in (tools or []) if isinstance(t, dict)}
            if "delegate_task_to_member" in tool_names:
                step = leader_step["n"]
                leader_step["n"] += 1
                if step == 0:
                    return ModelResponse(
                        role="assistant",
                        tool_calls=[make_tool_call("c_up", "list_uploads", {"workspace_id": "ws_3d_real", "file_type": "image"})],
                    )
                if step == 1:
                    # Verify list_uploads isolated ws_3d_real and excluded ws_other
                    up_data = json.loads(messages[-1].content)
                    assert [f["file_id"] for f in up_data["files"]] == ["file_robot_ws"]
                    return ModelResponse(
                        role="assistant",
                        tool_calls=[make_tool_call("c_del", "delegate_task_to_member", {
                            "member_id": "workflow_generation",
                            "task": "Discover ready 3D model, build image_input -> image_to_3d -> output_mesh workflow using asset_img_robot, validate, save, run, and inspect status.",
                        })],
                    )
                return ModelResponse(
                    role="assistant",
                    content=f"Started 3D generation workflow run `{state_bag.get('run_id')}` on workspace `ws_3d_real`.",
                )

            s = wf_step["n"]
            wf_step["n"] += 1
            if s == 0:
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_cat", "get_workflow_catalog", {})],
                )
            if s == 1:
                cat_msg = json.loads(messages[-1].content)
                assert len(cat_msg["nodes"]) >= 11
                img23d = next(n for n in cat_msg["nodes"] if n["node_type"] == "image_to_3d")
                model_id = next(m["id"] for m in img23d["models"] if m["ready"])
                defn = {
                    "nodes": [
                        {"id": "img1", "type": "image_input", "input_bindings": {"asset_id": "asset_img_robot"}},
                        {"id": "gen1", "type": "image_to_3d", "parameters": {"model_id": model_id}},
                        {"id": "out1", "type": "output_mesh"},
                    ],
                    "edges": [
                        {"source": {"node_id": "img1", "port_id": "image"}, "target": {"node_id": "gen1", "port_id": "image"}},
                        {"source": {"node_id": "gen1", "port_id": "mesh"}, "target": {"node_id": "out1", "port_id": "mesh"}},
                    ],
                }
                state_bag["defn"] = defn
                return ModelResponse(
                    role="assistant",
                    tool_calls=[
                        make_tool_call("c_val", "validate_workflow", {"workspace_id": "ws_3d_real", "definition": defn}),
                        make_tool_call("c_save", "save_workflow", {"name": "E2E Image to 3D", "definition": defn}),
                    ],
                )
            if s == 2:
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_run", "run_workflow", {
                        "workspace_id": "ws_3d_real",
                        "definition": state_bag["defn"],
                    })],
                )
            if s == 3:
                run_payload = json.loads(messages[-1].content)
                state_bag["run_id"] = run_payload["run_id"]
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_status", "get_workflow_run", {"run_id": run_payload["run_id"]})],
                )
            return ModelResponse(role="assistant", content=f"Workflow run {state_bag.get('run_id')} verified.")

        return ScriptedAgnoModel(handler=handler, reasoning_effort=reasoning_effort)

    app, runtime, _, storage_dir = _build_full_real_app(tmp_path, monkeypatch, model_factory=factory)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
        ws_resp = await client.post("/api/v1/system/workspaces", json={"workspace_id": "ws_3d_real", "name": "Real 3D"})
        assert ws_resp.status_code == 200

        # Persist source image file + SQLite AssetModel inside ws_3d_real storage
        ws_dir = storage_dir / "ws_3d_real" / "uploads"
        ws_dir.mkdir(parents=True, exist_ok=True)
        img_path = ws_dir / "robot.png"
        Image.new("RGB", (16, 16), color=(20, 180, 220)).save(img_path, format="PNG")

        import hashlib
        db = DatabaseManager()
        try:
            raw_bytes = img_path.read_bytes()
            db.add_asset(
                asset_id="asset_img_robot",
                workspace_id="ws_3d_real",
                file_type="image",
                relative_path="uploads/robot.png",
                original_filename="robot.png",
                byte_size=len(raw_bytes),
                sha256=hashlib.sha256(raw_bytes).hexdigest(),
                operation_id=None,
                operation_type="upload",
                asset_type="input_image",
            )
        finally:
            db.close()

        stream_resp = await client.post("/api/v1/agent/chat/stream", json={
            "message": "Generate a 3D mesh from my uploaded robot image",
            "conversation_id": "conv_real_3d",
            "workspace_id": "ws_3d_real",
            "context": {
                "workspace_id": "ws_3d_real",
            },
        })

    assert stream_resp.status_code == 200
    events = _parse_sse(stream_resp.text)
    assert events[-1]["type"] == "done"
    assert events[-1]["state"] == "completed"

    by_tool = {tc["tool"]: tc for tc in events[-1]["tool_calls"]}
    assert by_tool["list_uploads"]["status"] == "completed"
    assert by_tool["get_workflow_catalog"]["status"] == "completed"
    assert by_tool["validate_workflow"]["status"] == "completed"
    assert by_tool["save_workflow"]["status"] == "completed"
    assert by_tool["save_workflow"]["workflow_id"]
    assert by_tool["run_workflow"]["status"] == "completed"
    run_id = by_tool["run_workflow"]["run_id"]
    assert run_id
    assert by_tool["get_workflow_run"]["status"] == "completed"
    assert isinstance(by_tool["get_workflow_run"]["workflow_run"].get("node_attempts"), list)

    db = DatabaseManager()
    try:
        assert len(db.list_workflow_definitions()) == 1
        runs = db.list_workflow_runs(workspace_id="ws_3d_real")
        assert len(runs) == 1
        assert runs[0]["run_id"] == run_id
    finally:
        db.close()

    await runtime.aclose()


@pytest.mark.asyncio
async def test_real_routers_workspace_export_and_motion_contracts(
    isolated_data_dir: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    import importlib.util
    app, runtime, _, _ = _build_full_real_app(tmp_path, monkeypatch)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
        ws_resp = await client.post("/api/v1/system/workspaces", json={"workspace_id": "ws_inspect", "name": "Inspect WS"})
        assert ws_resp.status_code == 200

    from services.agent import AgentContext
    ctx = AgentContext(workspace_id="ws_inspect")

    ws_state = await runtime.tool_executor.execute("get_workspace_state", {"workspace_id": "ws_inspect"}, ctx)
    assert ws_state["workspace_id"] == "ws_inspect"
    assert isinstance(ws_state["assets"], list)

    if importlib.util.find_spec("numpy") is not None:
        profiles = await runtime.tool_executor.execute("get_export_profiles", {}, ctx)
        assert isinstance(profiles, dict)

    ckpts = await runtime.tool_executor.execute("list_motion_checkpoints", {}, ctx)
    assert isinstance(ckpts, dict)

    presets = await runtime.tool_executor.execute("list_motion_presets", {}, ctx)
    assert isinstance(presets, dict)

    await runtime.aclose()


@pytest.mark.asyncio
async def test_real_knowledge_fts5_db_search(isolated_data_dir: Path):
    executor = ToolExecutor()
    res = await executor.execute("search_knowledge_docs", {"query": "TeamMode coordinate workflows", "limit": 3})
    assert len(res["matches"]) >= 1
    assert "excerpts" in res and len(res["excerpts"]) > 20
    await executor.close()


@pytest.mark.asyncio
async def test_wall_clock_timeout_cancels_stalled_stream_and_releases_lease(
    isolated_data_dir: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from agno.models.message import Message

    class HangingModel(ScriptedAgnoModel):
        async def ainvoke_stream(
            self,
            messages: List[Message],
            assistant_message: Message,
            response_format: Any = None,
            tools: Any = None,
            tool_choice: Any = None,
            run_response: Any = None,
            **kwargs: Any,
        ):
            await asyncio.sleep(2.0)
            yield ModelResponse(role="assistant", content="too late")

    calls = {"n": 0}

    def factory(hosted_config, reasoning_effort, http_client):
        calls["n"] += 1
        if calls["n"] == 1:
            return HangingModel()
        return ScriptedAgnoModel(handler=lambda *_: ModelResponse(role="assistant", content="Recovered after timeout"))

    app, runtime, _, _ = _build_full_real_app(tmp_path, monkeypatch, model_factory=factory)
    runtime.max_wall_clock_seconds = 0.2  # type: ignore[assignment]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
        r1 = await client.post("/api/v1/agent/chat/stream", json={
            "conversation_id": "conv_timeout",
            "message": "Run stalled call",
        })
        assert r1.status_code == 200
        ev1 = _parse_sse(r1.text)
        assert ev1[-1]["type"] == "error"
        assert "wall-clock" in ev1[-1]["detail"]

        # Lease MUST be released cleanly so next turn succeeds instead of 409 Conflict
        runtime.max_wall_clock_seconds = 30
        r2 = await client.post("/api/v1/agent/chat/stream", json={
            "conversation_id": "conv_timeout",
            "message": "Second call succeeds",
        })
        assert r2.status_code == 200
        ev2 = _parse_sse(r2.text)
        assert ev2[-1]["type"] == "done"
        assert "Recovered after timeout" in ev2[-1]["message"]

    await runtime.aclose()

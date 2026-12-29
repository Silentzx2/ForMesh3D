"""Integration & regression tests for FastAPI /api/v1/agent/* routes and Agno Team orchestration."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List

import httpx
import pytest
from agno.models.response import ModelResponse

from conftest import MockBackendRouterTransport, ScriptedAgnoModel, build_test_app, make_tool_call
from core.scheduler.database_manager import DatabaseManager
from services.agent import AgentContext


def _parse_sse_events(raw_body: str) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    for block in raw_body.split("\n\n"):
        for line in block.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: "):]))
    return events


@pytest.mark.asyncio
async def test_stream_chat_specialist_delegation_and_sse_contract(isolated_data_dir):
    models_created: List[ScriptedAgnoModel] = []

    def factory(hosted_config, reasoning_effort, http_client):
        leader_calls = {"n": 0}
        specialist_calls = {"n": 0}

        def handler(idx, messages, tools, effort):
            tool_names = {(t.get("function") or {}).get("name") for t in (tools or []) if isinstance(t, dict)}
            if "delegate_task_to_member" in tool_names:
                step = leader_calls["n"]
                leader_calls["n"] += 1
                if step == 0:
                    return ModelResponse(
                        role="assistant",
                        tool_calls=[
                            make_tool_call("c_plan", "update_plan", {
                                "goal": "Generate medium LODs",
                                "steps": ["Check capability", "Generate LODs"],
                            }),
                            make_tool_call("c_del", "delegate_task_to_member", {
                                "member_id": "mesh_optimization",
                                "task": "Check LOD capability and generate medium LODs for asset_mesh_1",
                            }),
                        ],
                    )
                return ModelResponse(
                    role="assistant",
                    reasoning_content="Verified LOD job submission.",
                    content="Queued LOD generation (`job_lod_1`) for `asset_mesh_1`.",
                )

            # Specialist branch
            s_step = specialist_calls["n"]
            specialist_calls["n"] += 1
            if s_step == 0:
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_cap", "check_lod_capability", {
                        "workspace_id": "ws_alpha",
                        "asset_id": "asset_mesh_1",
                    })],
                )
            if s_step == 1:
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_lod", "generate_lods", {
                        "workspace_id": "ws_alpha",
                        "asset_id": "asset_mesh_1",
                        "lod_preset": "medium",
                        "lod_count": 3,
                    })],
                )
            return ModelResponse(role="assistant", content="LOD job job_lod_1 queued cleanly.")

        model = ScriptedAgnoModel(handler=handler, reasoning_effort=reasoning_effort)
        models_created.append(model)
        return model

    app, runtime, transport = build_test_app(model_factory=factory)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/api/v1/agent/chat/stream", json={
            "message": "Check LOD capability and generate medium LODs",
            "conversation_id": "conv_lod_stream",
            "workspace_id": "ws_alpha",
            "context": {
                "workspace_id": "ws_alpha",
                "active_asset_id": "asset_mesh_1",
                "reasoning_effort": "high",
            },
        })

    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    event_types = [e["type"] for e in events]
    assert "activity" in event_types
    assert "tool_call" in event_types
    assert "tool_result" in event_types
    assert "token" in event_types
    assert event_types[-1] == "done"

    done_evt = events[-1]
    assert done_evt["conversation_id"] == "conv_lod_stream"
    assert done_evt["state"] == "completed"
    assert "job_lod_1" in done_evt["message"]
    tools_done = {tc["tool"]: tc for tc in done_evt["tool_calls"]}
    assert "update_plan" in tools_done
    assert "check_lod_capability" in tools_done
    assert tools_done["generate_lods"]["job_id"] == "job_lod_1"
    assert tools_done["generate_lods"]["route_path"] == "/workspace/lod/ws_alpha"

    paths_hit = [r["path"] for r in transport.requests]
    assert "/api/v1/lod/capability" in paths_hit
    assert "/api/v1/lod" in paths_hit
    await runtime.aclose()


@pytest.mark.asyncio
async def test_destructive_tool_pause_approval_execute_and_deny(isolated_data_dir):
    def factory(hosted_config, reasoning_effort, http_client):
        def handler(idx, messages, tools, effort):
            if idx == 0:
                return ModelResponse(
                    role="assistant",
                    tool_calls=[make_tool_call("c_del_wf", "delegate_task_to_member", {
                        "member_id": "workflow_generation",
                        "task": "Cancel workflow run run_001",
                    })],
                )
            return ModelResponse(
                role="assistant",
                tool_calls=[make_tool_call("c_cancel", "cancel_workflow_run", {"run_id": "run_001"})],
            )
        return ScriptedAgnoModel(handler=handler)

    app, runtime, transport = build_test_app(model_factory=factory)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        stream_resp = await client.post("/api/v1/agent/chat/stream", json={
            "message": "Cancel workflow run_001",
            "conversation_id": "conv_approval_1",
            "workspace_id": "ws_alpha",
        })
        assert stream_resp.status_code == 200
        events = _parse_sse_events(stream_resp.text)

        # Must pause and NEVER call /cancel prior to user approval
        assert not any(r["path"].endswith("/cancel") for r in transport.requests)
        approval_evts = [e for e in events if e["type"] == "approval_required"]
        assert len(approval_evts) == 1
        approval_id = approval_evts[0]["approval_id"]
        assert re.fullmatch(r"ap_[a-f0-9]{32}", approval_id)
        assert events[-1]["state"] == "tool_calling"

        status_resp = await client.get(f"/api/v1/agent/tool-approvals/{approval_id}")
        assert status_resp.status_code == 200
        assert status_resp.json()["status"] == "pending"

        exec_resp = await client.post(f"/api/v1/agent/tool-approvals/{approval_id}/execute")
        assert exec_resp.status_code == 200
        exec_data = exec_resp.json()
        assert exec_data["status"] == "completed"
        assert exec_data["run_id"] == "run_001"
        assert any(r["path"] == "/api/v1/workflows/runs/run_001/cancel" for r in transport.requests)

        # Replay must return 409 Conflict
        replay_resp = await client.post(f"/api/v1/agent/tool-approvals/{approval_id}/execute")
        assert replay_resp.status_code == 409

        # Trigger a second pending approval and test /deny
        stream_resp2 = await client.post("/api/v1/agent/chat/stream", json={
            "message": "Cancel workflow run_001 again",
            "conversation_id": "conv_approval_2",
            "workspace_id": "ws_alpha",
        })
        events2 = _parse_sse_events(stream_resp2.text)
        approval_id2 = [e for e in events2 if e["type"] == "approval_required"][0]["approval_id"]
        deny_resp = await client.post(f"/api/v1/agent/tool-approvals/{approval_id2}/deny")
        assert deny_resp.status_code == 200
        assert deny_resp.json()["status"] == "denied"
        exec_after_deny = await client.post(f"/api/v1/agent/tool-approvals/{approval_id2}/execute")
        assert exec_after_deny.status_code == 409

    await runtime.aclose()


@pytest.mark.asyncio
async def test_sync_chat_sqlite_hydration_across_workers_and_resend(isolated_data_dir):
    recorded: List[ScriptedAgnoModel] = []

    def factory(hosted_config, reasoning_effort, http_client):
        def handler(idx, messages, tools, effort):
            return ModelResponse(role="assistant", content="Hydrated answer.")
        m = ScriptedAgnoModel(handler=handler)
        recorded.append(m)
        return m

    app, runtime, _ = build_test_app(model_factory=factory)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Save conversation into SQLite first as the UI does
        put_resp = await client.put("/api/v1/agent/conversations/conv_mw", json={
            "title": "Hydration test",
            "workspace_id": "ws_alpha",
            "messages": [
                {"id": "m1", "from": "user", "text": "Inspect my chair asset"},
                {"id": "m2", "from": "assistant", "text": "Found asset_mesh_1."},
            ],
        })
        assert put_resp.status_code == 200

        # Simulate brand-new worker with empty in-memory conversation_manager
        runtime.conversation_manager._conversations.clear()

        chat_resp = await client.post("/api/v1/agent/chat", json={
            "conversation_id": "conv_mw",
            "workspace_id": "ws_alpha",
            "message": "Now summarize its status",
        })
        assert chat_resp.status_code == 200
        assert chat_resp.json()["message"] == "Hydrated answer."

        last_msgs = recorded[-1].recorded_calls[-1]["messages"]
        user_contents = [m["content"] for m in last_msgs if m["role"] == "user"]
        assert "Inspect my chair asset" in user_contents
        assert "Now summarize its status" in user_contents

        # Simulate resend of last user message without duplicating it
        runtime.conversation_manager._conversations.clear()
        put2 = await client.put("/api/v1/agent/conversations/conv_mw", json={
            "title": "Hydration test",
            "workspace_id": "ws_alpha",
            "messages": [
                {"id": "m1", "from": "user", "text": "Inspect my chair asset"},
                {"id": "m2", "from": "assistant", "text": "Found asset_mesh_1."},
                {"id": "m3", "from": "user", "text": "Now summarize its status"},
            ],
        })
        assert put2.status_code == 200
        resend_resp = await client.post("/api/v1/agent/chat", json={
            "conversation_id": "conv_mw",
            "workspace_id": "ws_alpha",
            "message": "Now summarize its status",
            "resend": True,
        })
        assert resend_resp.status_code == 200
        resend_users = [m["content"] for m in recorded[-1].recorded_calls[-1]["messages"] if m["role"] == "user"]
        assert resend_users.count("Now summarize its status") == 1

    await runtime.aclose()


@pytest.mark.asyncio
async def test_active_lease_conflict_returns_409(isolated_data_dir):
    app, runtime, _ = build_test_app(model_factory=lambda *_: ScriptedAgnoModel())
    db = DatabaseManager()
    assert db.acquire_agent_conversation_lease("conv_locked", "other_worker", ttl_seconds=60)
    db.close()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/api/v1/agent/chat/stream", json={
            "conversation_id": "conv_locked",
            "message": "Hello",
        })
    assert resp.status_code == 409
    await runtime.aclose()


@pytest.mark.asyncio
async def test_expanded_tools_execute_cleanly_against_backend_contracts(isolated_data_dir):
    _, runtime, transport = build_test_app()
    ctx = AgentContext(workspace_id="ws_alpha", active_image_file_id="file_img_1")
    wf_def = {
        "nodes": [
            {"id": "n1", "type": "image_input", "input_bindings": {"file_id": "file_img_1"}},
            {"id": "n2", "type": "image_to_3d", "parameters": {"model_id": "trellis2_image_to_3d"}},
        ],
        "edges": [{"source": {"node_id": "n1", "port_id": "image"}, "target": {"node_id": "n2", "port_id": "image"}}],
    }

    wf_saved = await runtime.tool_executor.execute("save_workflow", {"name": "Hero WF", "definition": wf_def}, ctx)
    assert wf_saved["workflow_id"] == "wf_mock_01"

    wf_valid = await runtime.tool_executor.execute("validate_workflow", {"definition": wf_def}, ctx)
    assert wf_valid["valid"] is True

    wf_run = await runtime.tool_executor.execute("run_workflow", {"workspace_id": "ws_alpha", "workflow_id": "wf_mock_01"}, ctx)
    assert wf_run["run_id"] == "run_002"

    col = await runtime.tool_executor.execute("generate_collision", {"workspace_id": "ws_alpha", "asset_id": "asset_mesh_1", "method": "convex_decomposition"}, ctx)
    assert col["job_id"] == "job_col_1"

    bake = await runtime.tool_executor.execute("bake_textures", {"workspace_id": "ws_alpha", "high_asset_id": "asset_hi", "low_asset_id": "asset_mesh_1"}, ctx)
    assert bake["job_id"] == "job_bake_1"

    inv = await runtime.tool_executor.execute("check_export_inventory", {"workspace_id": "ws_alpha", "source_asset_id": "asset_mesh_1"}, ctx)
    assert inv["lod_count"] == 3 and inv["has_collision"] is True

    ckpts = await runtime.tool_executor.execute("list_motion_checkpoints", {}, ctx)
    assert ckpts["checkpoints"][0]["id"] == "hymotion-1.0"

    motion = await runtime.tool_executor.execute("generate_motion", {"workspace_id": "ws_alpha", "prompt": "walk forward", "input_asset_id": "asset_rig_1"}, ctx)
    assert motion["job_id"] == "job_motion_1"
    await runtime.aclose()


@pytest.mark.asyncio
async def test_unsupported_reasoning_effort_falls_back_cleanly(isolated_data_dir, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGENT_API_KEY", "sk-test-key-xyz")
    monkeypatch.setenv("AGENT_API_BASE_URL", "https://api.example.com/v1")
    monkeypatch.setenv("AGENT_MODEL", "mock-model")

    db = DatabaseManager()
    db.upsert_agent_settings({"reasoningEffort": "high"})
    db.close()

    attempts: List[Any] = []

    def factory(hosted_config, reasoning_effort, http_client):
        attempts.append(reasoning_effort)

        def err_cb(idx, effort):
            if effort is not None:
                return RuntimeError("Unsupported parameter: reasoning_effort")
            return None

        return ScriptedAgnoModel(
            reasoning_effort=reasoning_effort,
            error_on_call=err_cb,
            handler=lambda idx, msgs, tools, effort: ModelResponse(role="assistant", content="Recovered without reasoning_effort."),
        )

    app, runtime, _ = build_test_app(model_factory=factory)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/api/v1/agent/chat", json={
            "message": "Hello",
            "context": {"reasoning_effort": "high"},
        })
    assert resp.status_code == 200
    assert resp.json()["message"] == "Recovered without reasoning_effort."
    assert attempts == ["high", None]
    await runtime.aclose()

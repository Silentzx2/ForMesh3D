"""Unit tests for Agno Agent configuration, tools, team topology, metadata, and schemas."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import httpx
import pytest
from agno.models.message import Message
from agno.team.mode import TeamMode

from conftest import ScriptedAgnoModel, build_test_app
from core.scheduler.database_manager import DatabaseManager
from services.agent import (
    AgentContext,
    TurnToolTracker,
    build_agent_team,
    build_agno_functions,
    get_tool_registry,
    load_agent_config,
)
from services.agent.agno_tools import (
    format_tool_output_for_model,
    normalize_tool_arguments,
    populate_result_links,
)
from services.agent.exceptions import ToolValidationError
from services.agent.model_metadata import (
    ModelMetadataClient,
    build_model_options,
    redact_secret,
)
from services.agent.schemas import ToolCall, resolve_reasoning_effort
from services.agent.team_factory import (
    ANIMATION_TOOL_NAMES,
    LEADER_TOOL_NAMES,
    MESH_OPTIMIZATION_TOOL_NAMES,
    QA_INSPECTION_TOOL_NAMES,
    WORKFLOW_GENERATION_TOOL_NAMES,
)
from services.agent.tool_executor import ToolExecutor


def test_agent_config_loads_and_applies_env_overrides(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("P3D_AGENT_MAX_TOOL_ROUNDS", "12")
    monkeypatch.setenv("P3D_AGENT_MAX_WALL_CLOCK", "420")
    cfg = load_agent_config()
    assert cfg.enabled is True
    assert cfg.lifecycle.max_tool_rounds == 12
    assert cfg.lifecycle.max_wall_clock_seconds == 420


def test_registry_has_all_25_tools_and_team_scopes_only_registered_tools():
    reg = get_tool_registry()
    names = {t.name for t in reg.get_all()}
    assert len(names) == 25

    expected = {
        "update_plan",
        "get_workflow_catalog",
        "list_workflows",
        "list_uploads",
        "list_assets",
        "save_workflow",
        "validate_workflow",
        "run_workflow",
        "get_workflow_run",
        "cancel_workflow_run",
        "search_knowledge_docs",
        "get_workspace_state",
        "get_job_status",
        "get_operation_status",
        "check_lod_capability",
        "generate_lods",
        "check_collision_capability",
        "generate_collision",
        "check_bake_capability",
        "bake_textures",
        "get_export_profiles",
        "check_export_inventory",
        "list_motion_checkpoints",
        "list_motion_presets",
        "generate_motion",
    }
    assert names == expected
    confirmation_required = {
        "cancel_workflow_run",
        "generate_lods",
        "generate_collision",
        "bake_textures",
        "generate_motion",
    }
    assert {n for n in names if reg.get(n).destructive} == confirmation_required

    for scope in (
        LEADER_TOOL_NAMES,
        WORKFLOW_GENERATION_TOOL_NAMES,
        MESH_OPTIMIZATION_TOOL_NAMES,
        ANIMATION_TOOL_NAMES,
        QA_INSPECTION_TOOL_NAMES,
    ):
        assert set(scope) <= names


def test_registry_validation_enforces_required_and_enum_constraints():
    reg = get_tool_registry()
    ok, err = reg.validate_tool_call("generate_lods", {
        "workspace_id": "ws_alpha",
        "asset_id": "asset_1",
        "lod_preset": "unreal_standard",
    })
    assert not ok
    assert "lod_preset" in err

    ok2, err2 = reg.validate_tool_call("generate_lods", {
        "workspace_id": "ws_alpha",
        "asset_id": "asset_1",
        "lod_preset": "medium",
        "lod_count": 3,
    })
    assert ok2, err2


def test_normalize_tool_arguments_coerces_json_and_binds_server_context():
    ctx = AgentContext(
        workspace_id="ws_real",
        active_image_file_id="file_server_img",
        active_image_name="chair.png",
        active_asset_id="asset_mesh_real",
    )
    args = normalize_tool_arguments(
        "save_workflow",
        {
            "workspace_id": "ws_spoofed",
            "definition": json.dumps({
                "nodes": [
                    {"id": "n1", "type": "image_input"},
                    {"id": "n2", "type": "image_to_3d"},
                    {"id": "n3", "type": "mesh_input"},
                ],
                "edges": [],
            }),
        },
        ctx,
        "ws_real",
    )
    assert isinstance(args["definition"], dict)
    assert args["definition"]["nodes"][0]["input_bindings"]["file_id"] == "file_server_img"
    assert args["definition"]["nodes"][2]["input_bindings"]["asset_id"] == "asset_mesh_real"

    ws_args = normalize_tool_arguments(
        "list_assets",
        {"workspace_id": "ws_other"},
        ctx,
        "ws_real",
    )
    assert ws_args["workspace_id"] == "ws_real"


def test_format_tool_output_for_model_keeps_valid_bounded_json():
    huge = {"status": "ok", "message": "x" * 50000}
    encoded = format_tool_output_for_model(huge, max_bytes=1024)
    assert len(encoded.encode("utf-8")) <= 1024
    parsed = json.loads(encoded)
    assert parsed["truncated"] is True
    assert "summary" in parsed


def test_populate_result_links_sanitizes_unsafe_paths():
    tc = ToolCall(call_id="c1", tool="run_workflow", arguments={}, status="completed")
    populate_result_links(tc, {
        "route_path": "https://evil.example/redirect",
        "thumbnail_url": "http://169.254.169.254/latest/meta-data",
        "workspace_id": "ws_1",
        "run_id": "run_9",
    })
    assert tc.route_path is None
    assert tc.thumbnail_url is None
    assert tc.workspace_id == "ws_1"
    assert tc.run_id == "run_9"


def test_build_agno_functions_preserves_json_schema_and_confirmation_flag(isolated_data_dir):
    tracker = TurnToolTracker()
    executor = ToolExecutor()
    funcs = build_agno_functions(
        [
            "get_workflow_catalog",
            "cancel_workflow_run",
            "generate_lods",
            "generate_collision",
            "bake_textures",
            "generate_motion",
        ],
        tracker=tracker,
        tool_executor=executor,
        context=AgentContext(workspace_id="ws_1"),
        workspace_id="ws_1",
        conversation_id="conv_1",
        request_id="req_1",
    )
    by_name = {f.name: f for f in funcs}
    assert by_name["cancel_workflow_run"].requires_confirmation is True
    for name in ("generate_lods", "generate_collision", "bake_textures", "generate_motion"):
        assert by_name[name].requires_confirmation is True
    assert by_name["generate_lods"].skip_entrypoint_processing is True
    assert "lod_preset" in by_name["generate_lods"].parameters["properties"]


@pytest.mark.asyncio
async def test_build_agno_functions_blocks_duplicate_execution(isolated_data_dir):
    from services.agent.exceptions import ToolExecutionError

    tracker = TurnToolTracker()
    executor = ToolExecutor()
    funcs = build_agno_functions(
        ["get_export_profiles"],
        tracker=tracker,
        tool_executor=executor,
        context=AgentContext(workspace_id="ws_1"),
        workspace_id="ws_1",
        conversation_id="conv_dup",
        request_id="req_dup",
    )
    from conftest import MockBackendRouterTransport
    executor._transport = MockBackendRouterTransport()
    fn = funcs[0].entrypoint
    first = await fn()
    assert "unreal5" in first
    with pytest.raises(ToolExecutionError, match="Duplicate tool call blocked"):
        await fn()
    await executor.close()


def test_build_agent_team_coordinate_mode_and_pure_chat_pruning(isolated_data_dir):
    model = ScriptedAgnoModel()
    tracker = TurnToolTracker()
    executor = ToolExecutor()

    team_full = build_agent_team(
        model=model,
        tracker=tracker,
        tool_executor=executor,
        context=AgentContext(workspace_id="ws_1", agent_name="Nova", agent_tone="technical"),
        workspace_id="ws_1",
        conversation_id="conv_t1",
        request_id="req_t1",
        user_message="Check LOD capability and bake textures",
    )
    assert team_full.mode == TeamMode.coordinate
    assert team_full.stream_member_events is True
    assert len(team_full.members) == 4
    assert {m.id for m in team_full.members} == {
        "workflow_generation",
        "mesh_optimization",
        "animation_specialist",
        "qa_inspector",
    }

    team_greeting = build_agent_team(
        model=model,
        tracker=tracker,
        tool_executor=executor,
        context=None,
        workspace_id=None,
        conversation_id="conv_t2",
        request_id="req_t2",
        user_message="hi",
    )
    assert team_greeting.members == []
    assert team_greeting.tools == []


def test_model_metadata_and_reasoning_effort_helpers():
    assert redact_secret("Authorization: Bearer sk-secret-123 failed", "sk-secret-123") == "Authorization: Bearer [REDACTED] failed"
    opts = build_model_options(
        {"apiModel": "gpt-5", "configured": True},
        {"contextSize": 128000, "maxOutputTokens": 16384, "supportsReasoning": True},
    )
    assert opts.configured is True
    assert opts.contextSize == 128000
    assert opts.supportsReasoning is True
    assert resolve_reasoning_effort({"reasoningEffort": "medium"}, AgentContext(reasoning_effort="high"), opts) == "high"
    assert resolve_reasoning_effort({"reasoningEffort": "medium"}, None, opts) == "medium"

    client = ModelMetadataClient()
    cfg = {"apiBaseUrl": "https://api.example.com/v1", "apiModel": "m1"}
    assert client.should_send_effort(cfg, "auto", {"supportsReasoning": True}) is False
    assert client.should_send_effort(cfg, "high", {"supportsReasoning": True}) is True
    client.mark_effort_unsupported(cfg)
    assert client.should_send_effort(cfg, "high", {"supportsReasoning": True}) is False


def test_runtime_to_agno_messages_converts_openai_roles_and_fits_context(isolated_data_dir):
    _, runtime, _ = build_test_app()
    state = runtime.conversation_manager.get_or_create("conv_hist")
    state.add_message("user", "First " + ("a" * 3000))
    state.add_assistant_tool_calls([{"id": "call_1", "name": "list_assets", "arguments": {"workspace_id": "ws_1"}}])
    state.add_tool_result("call_1", "list_assets", {"assets": []})
    state.add_message("assistant", "No assets yet.")

    msgs = runtime._to_agno_messages(state, context_size=None)
    assert [m.role for m in msgs] == ["user", "assistant", "tool", "assistant"]
    assert msgs[1].tool_calls is not None
    assert msgs[2].tool_call_id == "call_1"

    fitted = runtime._to_agno_messages(state, context_size=2600)
    assert len(fitted) < len(msgs)


@pytest.mark.asyncio
async def test_search_knowledge_docs_reads_markdown_fallback_and_sqlite_fts(isolated_data_dir):
    executor = ToolExecutor()
    res = await executor.execute("search_knowledge_docs", {"query": "ForMesh3D workflow", "limit": 2})
    assert isinstance(res["matches"], list)
    assert isinstance(res["excerpts"], str)
    await executor.close()


@pytest.mark.asyncio
async def test_get_workspace_state_reads_sqlite_and_http_cleanly(isolated_data_dir):
    from conftest import MockBackendRouterTransport
    executor = ToolExecutor(transport=MockBackendRouterTransport())
    res = await executor.execute("get_workspace_state", {"workspace_id": "ws_alpha"}, AgentContext(workspace_id="ws_alpha"))
    assert res["workspace_id"] == "ws_alpha"
    assert res["active_mesh_asset_id"] == "asset_mesh_1"
    await executor.close()

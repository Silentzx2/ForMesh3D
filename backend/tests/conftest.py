"""Shared pytest fixtures, deterministic Agno Model stub, and mock backend transport."""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Callable, Dict, List, Optional, Type, Union

import httpx
import pytest
from agno.models.base import Model
from agno.models.message import Message
from agno.models.response import ModelResponse
from fastapi import FastAPI
from pydantic import BaseModel

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from api.dependencies import verify_api_key
from api.routers import agent as agent_router_module
from services.agent import (
    AgnoAgentRuntime,
    ConversationManager,
    ModelMetadataClient,
    ToolExecutor,
)


@pytest.fixture
def isolated_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isolate SQLite DatabaseManager state and hosted env vars per test."""
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.delenv("AGENT_API_KEY", raising=False)
    monkeypatch.delenv("AGENT_API_BASE_URL", raising=False)
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    if hasattr(agent_router_module._get_agent_config, "_cached_config"):
        delattr(agent_router_module._get_agent_config, "_cached_config")
    return data_dir


@dataclass
class ScriptedAgnoModel(Model):
    """Deterministic in-memory Agno Model for offline Team/Agent unit & API tests."""

    id: str = "mock-gpt"
    name: Optional[str] = "MockGPT"
    provider: Optional[str] = "mock"
    reasoning_effort: Optional[str] = None
    handler: Optional[Callable[[int, List[Message], Optional[List[Dict[str, Any]]], Optional[str]], ModelResponse]] = None
    stream_handler: Optional[
        Callable[[int, List[Message], Optional[List[Dict[str, Any]]], Optional[str]], List[ModelResponse]]
    ] = None
    error_on_call: Optional[Callable[[int, Optional[str]], Optional[Exception]]] = None
    recorded_calls: List[Dict[str, Any]] = field(default_factory=list)
    _call_index: int = 0

    def _record(
        self,
        messages: List[Message],
        tools: Optional[List[Dict[str, Any]]],
    ) -> int:
        idx = self._call_index
        self._call_index += 1
        self.recorded_calls.append({
            "call_index": idx,
            "reasoning_effort": self.reasoning_effort,
            "messages": [
                {
                    "role": m.role,
                    "content": m.content,
                    "tool_call_id": m.tool_call_id,
                    "tool_name": m.tool_name,
                    "tool_calls": m.tool_calls,
                }
                for m in messages
            ],
            "tool_names": [
                (t.get("function") or {}).get("name")
                for t in (tools or [])
                if isinstance(t, dict)
            ],
        })
        return idx

    def invoke(
        self,
        messages: List[Message],
        assistant_message: Message,
        response_format: Optional[Union[Dict, Type[BaseModel]]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Union[str, Dict[str, Any]]] = None,
        run_response: Optional[Any] = None,
        **kwargs: Any,
    ) -> ModelResponse:
        raise NotImplementedError("Use async ainvoke in tests")

    async def ainvoke(
        self,
        messages: List[Message],
        assistant_message: Message,
        response_format: Optional[Union[Dict, Type[BaseModel]]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Union[str, Dict[str, Any]]] = None,
        run_response: Optional[Any] = None,
        **kwargs: Any,
    ) -> ModelResponse:
        idx = self._record(messages, tools)
        if self.error_on_call is not None:
            err = self.error_on_call(idx, self.reasoning_effort)
            if err is not None:
                raise err
        if self.handler is not None:
            return self.handler(idx, messages, tools, self.reasoning_effort)
        return ModelResponse(role="assistant", content="OK")

    def invoke_stream(
        self,
        messages: List[Message],
        assistant_message: Message,
        response_format: Optional[Union[Dict, Type[BaseModel]]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Union[str, Dict[str, Any]]] = None,
        run_response: Optional[Any] = None,
        **kwargs: Any,
    ) -> Any:
        raise NotImplementedError("Use async ainvoke_stream in tests")

    async def ainvoke_stream(
        self,
        messages: List[Message],
        assistant_message: Message,
        response_format: Optional[Union[Dict, Type[BaseModel]]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Union[str, Dict[str, Any]]] = None,
        run_response: Optional[Any] = None,
        **kwargs: Any,
    ) -> AsyncIterator[ModelResponse]:
        idx = self._record(messages, tools)
        if self.error_on_call is not None:
            err = self.error_on_call(idx, self.reasoning_effort)
            if err is not None:
                raise err
        if self.stream_handler is not None:
            for chunk in self.stream_handler(idx, messages, tools, self.reasoning_effort):
                yield chunk
            return
        if self.handler is not None:
            resp = self.handler(idx, messages, tools, self.reasoning_effort)
            if resp.reasoning_content:
                yield ModelResponse(role="assistant", reasoning_content=resp.reasoning_content)
            if resp.content:
                yield ModelResponse(role="assistant", content=resp.content)
            if resp.tool_calls:
                yield ModelResponse(role="assistant", tool_calls=resp.tool_calls)
            return
        yield ModelResponse(role="assistant", content="OK")

    def _parse_provider_response(
        self,
        response: Any,
        response_format: Optional[Union[Dict, Type[BaseModel]]] = None,
    ) -> ModelResponse:
        return response if isinstance(response, ModelResponse) else ModelResponse(role="assistant", content=str(response))

    def _parse_provider_response_delta(self, response: Any) -> ModelResponse:
        return response if isinstance(response, ModelResponse) else ModelResponse(role="assistant", content=str(response))


def make_tool_call(call_id: str, name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": call_id,
        "type": "function",
        "function": {
            "name": name,
            "arguments": json.dumps(arguments, separators=(",", ":")),
        },
    }


class MockBackendRouterTransport(httpx.AsyncBaseTransport):
    """Mock internal HTTP transport simulating ForMesh3D FastAPI routers."""

    def __init__(self, overrides: Optional[Dict[str, Callable[[httpx.Request], httpx.Response]]] = None):
        self.requests: List[Dict[str, Any]] = []
        self.overrides = overrides or {}
        self.workflows: Dict[str, Dict[str, Any]] = {}
        self.workflow_runs: Dict[str, Dict[str, Any]] = {
            "run_001": {
                "run_id": "run_001",
                "status": "completed",
                "node_attempts": [{"node_id": "n1", "status": "completed"}],
            }
        }

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        body_text = request.content.decode("utf-8") if request.content else ""
        try:
            body_json = json.loads(body_text) if body_text else None
        except Exception:
            body_json = body_text

        self.requests.append({
            "method": request.method,
            "path": request.url.path,
            "query": str(request.url.query),
            "headers": dict(request.headers),
            "json": body_json,
        })

        if request.url.path in self.overrides:
            return self.overrides[request.url.path](request)

        path = request.url.path
        method = request.method.upper()

        if method == "GET" and path == "/api/v1/workflows/catalog":
            return httpx.Response(200, json={
                "nodes": [
                    {
                        "node_type": "image_input",
                        "inputs": [],
                        "outputs": [{"id": "image", "data_type": "image"}],
                        "models": [],
                    },
                    {
                        "node_type": "image_to_3d",
                        "inputs": [{"id": "image", "data_type": "image"}],
                        "outputs": [{"id": "mesh", "data_type": "mesh"}],
                        "models": [{"id": "trellis2_image_to_3d", "ready": True}],
                    },
                ]
            })
        if method == "GET" and path == "/api/v1/workflows":
            return httpx.Response(200, json={"workflows": list(self.workflows.values())})
        if method == "POST" and path == "/api/v1/workflows":
            wf_id = (body_json or {}).get("workflow_id") or "wf_mock_01"
            saved = {
                "workflow_id": wf_id,
                "name": ((body_json or {}).get("definition") or {}).get("metadata", {}).get("name", "Workflow"),
                "current_revision": 1,
                "definition": (body_json or {}).get("definition"),
            }
            self.workflows[wf_id] = saved
            return httpx.Response(200, json=saved)
        if method == "POST" and path == "/api/v1/workflows/validate":
            defn = (body_json or {}).get("definition") or {}
            nodes = defn.get("nodes") or []
            return httpx.Response(200, json={
                "valid": len(nodes) > 0,
                "diagnostics": [] if nodes else [{"severity": "error", "message": "Empty workflow"}],
                "execution_order": [n.get("id") for n in nodes if isinstance(n, dict)],
            })
        if method == "POST" and path.startswith("/api/v1/workflows/") and path.endswith("/run"):
            return httpx.Response(200, json={
                "run_id": "run_001",
                "status": "queued",
                "workspace_id": (body_json or {}).get("workspace_id"),
            })
        if method == "POST" and path == "/api/v1/workflows/runs":
            return httpx.Response(200, json={
                "run_id": "run_002",
                "status": "queued",
                "workspace_id": (body_json or {}).get("workspace_id"),
            })
        if method == "GET" and path.startswith("/api/v1/workflows/runs/"):
            run_id = path.rsplit("/", 1)[-1]
            return httpx.Response(200, json=self.workflow_runs.get(run_id, {"run_id": run_id, "status": "running"}))
        if method == "POST" and path.startswith("/api/v1/workflows/runs/") and path.endswith("/cancel"):
            run_id = path.split("/")[-2]
            return httpx.Response(200, json={"run_id": run_id, "status": "cancelled"})

        if method == "GET" and path == "/api/v1/file-upload/list":
            return httpx.Response(200, json={
                "files": [{"file_id": "file_img_1", "filename": "hero.png", "file_type": "image"}]
            })
        if method == "GET" and path == "/api/v1/system/workspace/ws_alpha":
            return httpx.Response(200, json={
                "workspace_id": "ws_alpha",
                "active_mesh_asset_id": "asset_mesh_1",
                "assets": [
                    {"asset_id": "asset_mesh_1", "name": "hero.glb", "operation_type": "image_to_3d"},
                    {"asset_id": "asset_rig_1", "name": "hero_rig.glb", "operation_type": "auto_rig"},
                ],
            })
        if method == "GET" and path.startswith("/api/v1/system/workspace/operations/"):
            op_id = path.rsplit("/", 1)[-1]
            return httpx.Response(200, json={"operation_id": op_id, "status": "completed"})
        if method == "GET" and path.startswith("/api/v1/system/workspace/"):
            ws_id = path.rsplit("/", 1)[-1]
            return httpx.Response(200, json={"workspace_id": ws_id, "assets": []})
        if method == "GET" and path.startswith("/api/v1/system/jobs/"):
            job_id = path.rsplit("/", 1)[-1]
            return httpx.Response(200, json={"job_id": job_id, "status": "completed", "progress": 1.0})

        if method == "GET" and path == "/api/v1/lod/capability":
            return httpx.Response(200, json={"eligible": True, "reasons": [], "presets": ["high", "medium", "low"]})
        if method == "POST" and path == "/api/v1/lod":
            return httpx.Response(200, json={"job_id": "job_lod_1", "operation_id": "op_lod_1", "status": "queued"})
        if method == "GET" and path == "/api/v1/collision/capability":
            return httpx.Response(200, json={"eligible": True, "reasons": [], "methods": ["coacd"]})
        if method == "POST" and path == "/api/v1/collision":
            return httpx.Response(200, json={"job_id": "job_col_1", "operation_id": "op_col_1", "status": "queued"})
        if method == "GET" and path == "/api/v1/bake/capability":
            return httpx.Response(200, json={"eligible": True, "reasons": []})
        if method == "POST" and path == "/api/v1/bake":
            return httpx.Response(200, json={"job_id": "job_bake_1", "operation_id": "op_bake_1", "status": "queued"})
        if method == "GET" and path == "/api/v1/system/export/profiles":
            return httpx.Response(200, json={"profiles": [{"id": "unreal5"}, {"id": "unity"}, {"id": "godot4"}]})
        if method == "GET" and path.startswith("/api/v1/system/workspaces/") and path.endswith("/export-inventory"):
            return httpx.Response(200, json={
                "has_baked": True,
                "lod_count": 3,
                "lod_labels": ["LOD0", "LOD1", "LOD2"],
                "has_collision": True,
                "source_asset_id": "asset_mesh_1",
            })
        if method == "GET" and path == "/api/v1/motion/checkpoints":
            return httpx.Response(200, json={"checkpoints": [{"id": "hymotion-1.0"}]})
        if method == "GET" and path == "/api/v1/motion/presets":
            return httpx.Response(200, json={"presets": [{"id": "walk_cycle", "label": "Walk Cycle"}]})
        if method == "POST" and path == "/api/v1/motion":
            return httpx.Response(200, json={"job_id": "job_motion_1", "operation_id": "op_motion_1", "status": "queued"})

        return httpx.Response(404, json={"detail": f"Unhandled mock route {method} {path}"})


def build_test_app(
    *,
    model_factory: Optional[Callable[..., Model]] = None,
    transport: Optional[httpx.AsyncBaseTransport] = None,
    auth_bypass: bool = True,
    max_wall_clock_seconds: int = 300,
) -> tuple[FastAPI, AgnoAgentRuntime, MockBackendRouterTransport]:
    """Create a FastAPI app wired with AgnoAgentRuntime and an isolated mock backend."""
    mock_transport = transport if isinstance(transport, MockBackendRouterTransport) else None
    if transport is None:
        mock_transport = MockBackendRouterTransport()
        transport = mock_transport

    metadata_client = ModelMetadataClient(request_timeout=30)
    conversation_manager = ConversationManager(max_history_tokens=4096, max_tool_result_bytes=16384)
    tool_executor = ToolExecutor(
        api_base_url="http://127.0.0.1:7842",
        api_key="internal-test-secret",
        timeout=30,
        transport=transport,
    )
    runtime = AgnoAgentRuntime(
        metadata_client=metadata_client,
        conversation_manager=conversation_manager,
        tool_executor=tool_executor,
        max_tool_rounds=8,
        max_wall_clock_seconds=max_wall_clock_seconds,
        model_factory=model_factory,
    )
    app = FastAPI()
    app.include_router(agent_router_module.router, prefix="/api/v1")
    app.state.agent_orchestrator = runtime
    if auth_bypass:
        app.dependency_overrides[verify_api_key] = lambda: True
    return app, runtime, mock_transport  # type: ignore[return-value]

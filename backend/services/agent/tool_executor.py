"""Tool executor - validates, authorizes, and dispatches Agent planning, discovery, and workflow tools."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from typing import Any, Dict, Optional

import httpx

from .tool_registry import get_tool_registry
from .schemas import AgentContext
from .exceptions import ToolNotFoundError, ToolValidationError, ToolExecutionError
from core.scheduler.database_manager import DatabaseManager

logger = logging.getLogger(__name__)
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")
_IDEMPOTENT_TOOL_NAMES = {"save_workflow", "run_workflow", "cancel_workflow_run"}


def _safe_id(tool_name: str, field: str, value: Any) -> str:
    clean = str(value or "").strip()
    if not _SAFE_ID_RE.fullmatch(clean):
        raise ToolValidationError(tool_name, f"Invalid {field}")
    return clean


def _normalize_definition(raw: Dict[str, Any], name: Optional[str] = None, description: Optional[str] = None) -> Dict[str, Any]:
    """Normalize LLM-emitted workflow dicts into canonical WorkflowDefinitionV1 shape."""
    src_def = dict(raw or {})
    meta = dict(src_def.get("metadata") or {}) if isinstance(src_def.get("metadata"), dict) else {}
    resolved_name = name or meta.get("name") or src_def.get("name") or "Agent Workflow"
    meta["name"] = str(resolved_name)[:128]
    if description is not None:
        meta["description"] = description
    elif "description" not in meta and src_def.get("description") is not None:
        meta["description"] = src_def.get("description")

    norm_nodes: List[Dict[str, Any]] = []
    for idx, raw_node in enumerate(src_def.get("nodes") or []):
        if not isinstance(raw_node, dict):
            continue
        node_type = str(raw_node.get("type") or raw_node.get("node_type") or "image_to_3d")
        params = dict(raw_node.get("parameters") or {}) if isinstance(raw_node.get("parameters"), dict) else {}
        if raw_node.get("model_id") and "model_id" not in params:
            params["model_id"] = raw_node["model_id"]
        bindings = dict(raw_node.get("input_bindings") or {}) if isinstance(raw_node.get("input_bindings"), dict) else {}
        if isinstance(raw_node.get("inputs"), dict):
            for k, v in raw_node["inputs"].items():
                bindings.setdefault(k, v)
        pos = raw_node.get("position") if isinstance(raw_node.get("position"), dict) else {}
        norm_nodes.append({
            "id": str(raw_node.get("id") or f"node-{idx + 1}"),
            "type": node_type,
            "node_version": int(raw_node.get("node_version") or 1),
            "position": {
                "x": float(pos.get("x", 80 + idx * 250)),
                "y": float(pos.get("y", 180)),
            },
            "parameters": params,
            "input_bindings": bindings,
        })

    norm_edges: List[Dict[str, Any]] = []
    for idx, raw_edge in enumerate(src_def.get("edges") or []):
        if not isinstance(raw_edge, dict):
            continue
        src = raw_edge.get("source") if isinstance(raw_edge.get("source"), dict) else {}
        tgt = raw_edge.get("target") if isinstance(raw_edge.get("target"), dict) else {}
        src_node = str(src.get("node_id") or raw_edge.get("source_node_id") or (raw_edge.get("source") if isinstance(raw_edge.get("source"), str) else "") or "")
        tgt_node = str(tgt.get("node_id") or raw_edge.get("target_node_id") or (raw_edge.get("target") if isinstance(raw_edge.get("target"), str) else "") or "")
        src_port = str(src.get("port_id") or raw_edge.get("source_port") or "mesh").split(":", 1)[0].strip().lower() or "mesh"
        tgt_port = str(tgt.get("port_id") or raw_edge.get("target_port") or src_port).split(":", 1)[0].strip().lower() or src_port
        norm_edges.append({
            "id": str(raw_edge.get("id") or f"edge-{idx + 1}"),
            "source": {"node_id": src_node, "port_id": src_port},
            "target": {"node_id": tgt_node, "port_id": tgt_port},
        })

    return {
        "format": str(src_def.get("format") or "formesh3d.workflow"),
        "schema_version": int(src_def.get("schema_version") or 1),
        "metadata": meta,
        "nodes": norm_nodes,
        "edges": norm_edges,
    }


class ToolExecutor:
    """Executes Agent planning, discovery, and workflow tools."""

    def __init__(
        self,
        api_base_url: str = "http://127.0.0.1:7842",
        api_key: Optional[str] = None,
        timeout: int = 120,
    ):
        self.api_base_url = api_base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._registry = get_tool_registry()
        self._client: Optional[httpx.AsyncClient] = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
            self._client = httpx.AsyncClient(
                base_url=self.api_base_url,
                headers=headers,
                timeout=httpx.Timeout(self.timeout),
            )
        return self._client

    async def close(self) -> None:
        if self._client:
            await self._client.aclose()
            self._client = None

    async def execute(
        self,
        tool_name: str,
        arguments: Dict[str, Any],
        context: Optional[AgentContext] = None,
        approval_id: Optional[str] = None,
        conversation_id: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> Any:
        tool = self._registry.get(tool_name)
        if not tool:
            raise ToolNotFoundError(tool_name)

        valid, error = self._registry.validate_tool_call(tool_name, arguments)
        if not valid:
            raise ToolValidationError(tool_name, error)

        workspace_id = arguments.get("workspace_id")
        if tool.requires_workspace and not workspace_id:
            raise ToolValidationError(tool_name, "workspace_id is required")
        if tool.requires_workspace and context and context.workspace_id and workspace_id != context.workspace_id:
            raise ToolValidationError(tool_name, "workspace_id does not match the active Agent workspace")

        if tool.destructive:
            if not approval_id or not conversation_id:
                raise ToolValidationError(tool_name, "Explicit one-time approval is required")
            encoded = json.dumps(arguments, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
            db = DatabaseManager()
            try:
                approval = db.consume_agent_tool_approval(
                    approval_id=approval_id,
                    conversation_id=conversation_id,
                    tool_name=tool_name,
                    workspace_id=workspace_id or (context.workspace_id if context else None),
                    arguments_hash=hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
                )
            finally:
                db.close()
            if not approval:
                raise ToolValidationError(tool_name, "Approval is expired, mismatched, or already used")

        invocation_key = None
        if tool_name in _IDEMPOTENT_TOOL_NAMES and request_id and conversation_id:
            encoded = json.dumps(arguments, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
            db = DatabaseManager()
            try:
                invocation = db.begin_agent_tool_invocation(
                    conversation_id=conversation_id,
                    request_id=request_id,
                    tool_name=tool_name,
                    arguments_hash=hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
                )
            finally:
                db.close()
            if invocation["status"] == "completed":
                return invocation.get("result")
            if invocation["status"] == "failed":
                raise ToolExecutionError(tool_name, invocation.get("error") or "Previous invocation failed")
            if invocation["status"] != "started":
                raise ToolExecutionError(
                    tool_name,
                    "This exact tool invocation is already running or has an uncertain outcome.",
                )
            invocation_key = invocation["key"]

        try:
            result = await self._dispatch_tool(tool_name, arguments)
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(
                        invocation_key,
                        "completed",
                        result=result if isinstance(result, dict) else {"value": result},
                    )
                finally:
                    db.close()
            return result
        except asyncio.CancelledError:
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(
                        invocation_key,
                        "failed",
                        error="Tool invocation was interrupted; check workflow run status before retrying.",
                    )
                finally:
                    db.close()
            raise
        except ToolValidationError as exc:
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(invocation_key, "failed", error=str(exc))
                finally:
                    db.close()
            raise
        except httpx.HTTPStatusError as exc:
            message = f"API error {exc.response.status_code}: {exc.response.text[:500]}"
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(invocation_key, "failed", error=message)
                finally:
                    db.close()
            raise ToolExecutionError(tool_name, message) from exc
        except httpx.RequestError as exc:
            message = f"Request failed: {exc}"
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(invocation_key, "failed", error=message)
                finally:
                    db.close()
            raise ToolExecutionError(tool_name, message) from exc
        except Exception as exc:
            message = f"Execution failed: {exc}"
            if invocation_key:
                db = DatabaseManager()
                try:
                    db.finish_agent_tool_invocation(invocation_key, "failed", error=message)
                finally:
                    db.close()
            raise ToolExecutionError(tool_name, message) from exc

    async def _dispatch_tool(self, tool_name: str, arguments: Dict[str, Any]) -> Any:
        if tool_name == "update_plan":
            return {
                "status": "updated",
                "goal": arguments.get("goal"),
                "plan_steps": arguments.get("steps") or [],
            }
        client = await self._get_client()
        if tool_name == "get_workflow_catalog":
            resp = await client.get("/api/v1/workflows/catalog")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "list_workflows":
            resp = await client.get("/api/v1/workflows")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "list_uploads":
            return await self._list_uploads(client, arguments)
        if tool_name == "list_assets":
            ws_id = _safe_id("list_assets", "workspace_id", arguments["workspace_id"])
            resp = await client.get(f"/api/v1/system/workspace/{ws_id}")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "save_workflow":
            return await self._save_workflow(client, arguments)
        if tool_name == "validate_workflow":
            defn = _normalize_definition(arguments.get("definition") or {})
            resp = await client.post("/api/v1/workflows/validate", json={"definition": defn})
            resp.raise_for_status()
            data = resp.json()
            data["workflow_definition"] = defn
            return data
        if tool_name == "run_workflow":
            return await self._run_workflow(client, arguments)
        if tool_name == "get_workflow_run":
            return await self._get_workflow_run(client, arguments)
        if tool_name == "cancel_workflow_run":
            run_id = _safe_id("cancel_workflow_run", "run_id", arguments["run_id"])
            resp = await client.post(f"/api/v1/workflows/runs/{run_id}/cancel")
            resp.raise_for_status()
            data = resp.json()
            run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
            return {"status": run.get("status", "cancelled") if isinstance(run, dict) else "cancelled", "run_id": run_id, "workflow_run": run}
        raise ToolNotFoundError(tool_name)

    async def _list_uploads(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        params: Dict[str, Any] = {"workspace_id": _safe_id("list_uploads", "workspace_id", args["workspace_id"])}
        if args.get("file_type"):
            params["file_type"] = args["file_type"]
        resp = await client.get("/api/v1/file-upload/list", params=params)
        resp.raise_for_status()
        return resp.json()

    async def _save_workflow(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        defn = _normalize_definition(args.get("definition") or {}, args.get("name"), args.get("description"))
        workflow_id = str(args.get("workflow_id") or "").strip()
        if workflow_id:
            safe_wf_id = _safe_id("save_workflow", "workflow_id", workflow_id)
            cur_resp = await client.get(f"/api/v1/workflows/{safe_wf_id}")
            cur_resp.raise_for_status()
            cur_data = cur_resp.json()
            cur_wf = cur_data.get("workflow") if isinstance(cur_data, dict) else cur_data
            expected_rev = int((cur_wf or {}).get("current_revision") or 1)
            resp = await client.put(
                f"/api/v1/workflows/{safe_wf_id}",
                json={
                    "name": args["name"],
                    "description": args.get("description"),
                    "expected_revision": expected_rev,
                    "definition": defn,
                },
            )
        else:
            resp = await client.post(
                "/api/v1/workflows",
                json={"name": args["name"], "description": args.get("description"), "definition": defn},
            )
        resp.raise_for_status()
        data = resp.json()
        wf = data.get("workflow") if isinstance(data, dict) else None
        resolved_id = (wf or data).get("workflow_id") if isinstance(wf or data, dict) else None
        resolved_def = (wf or {}).get("definition") or defn
        return {
            "status": "saved",
            "workflow_id": resolved_id,
            "name": args["name"],
            "workflow_definition": resolved_def,
            "route_path": "/workspace/workflows",
        }

    async def _run_workflow(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"workspace_id": _safe_id("run_workflow", "workspace_id", args["workspace_id"])}
        workflow_id = str(args.get("workflow_id") or "").strip()
        defn = args.get("definition")
        if workflow_id:
            payload["workflow_id"] = _safe_id("run_workflow", "workflow_id", workflow_id)
        if isinstance(defn, dict):
            defn = _normalize_definition(defn)
            payload["definition"] = defn
        if not workflow_id and not defn:
            raise ToolValidationError("run_workflow", "Either workflow_id or definition is required")

        resp = await client.post("/api/v1/workflows/runs", json=payload)
        resp.raise_for_status()
        data = resp.json()
        run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
        run_id = run.get("run_id") if isinstance(run, dict) else None
        return {
            "status": run.get("status", "queued") if isinstance(run, dict) else "queued",
            "run_id": run_id,
            "workflow_id": (run.get("workflow_id") if isinstance(run, dict) else None) or workflow_id or None,
            "workspace_id": payload["workspace_id"],
            "workflow_definition": defn,
            "workflow_run": run if isinstance(run, dict) else None,
            "route_path": "/workspace/workflows",
        }

    async def _get_workflow_run(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        run_id = _safe_id("get_workflow_run", "run_id", args["run_id"])
        resp = await client.get(f"/api/v1/workflows/runs/{run_id}")
        resp.raise_for_status()
        data = resp.json()
        run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
        asset_id = None
        if isinstance(run, dict):
            for attempt in reversed(run.get("node_attempts") or []):
                if isinstance(attempt, dict) and attempt.get("output_asset_id"):
                    asset_id = attempt.get("output_asset_id")
                    break
        return {
            "status": run.get("status") if isinstance(run, dict) else "unknown",
            "run_id": run_id,
            "workflow_id": run.get("workflow_id") if isinstance(run, dict) else None,
            "workspace_id": run.get("workspace_id") if isinstance(run, dict) else None,
            "asset_id": asset_id,
            "workflow_run": run if isinstance(run, dict) else None,
            "route_path": "/workspace/workflows",
        }

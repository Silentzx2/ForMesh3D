"""Tool executor - validates, authorizes, and dispatches Agent planning, discovery, and workflow tools."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from .tool_registry import get_tool_registry
from .schemas import AgentContext
from .exceptions import ToolNotFoundError, ToolValidationError, ToolExecutionError
from core.scheduler.database_manager import DatabaseManager

logger = logging.getLogger(__name__)
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")
_IDEMPOTENT_TOOL_NAMES = {
    "save_workflow",
    "run_workflow",
    "cancel_workflow_run",
    "generate_lods",
    "generate_collision",
    "bake_textures",
    "generate_motion",
}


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
        if isinstance(raw_node.get("model_parameters"), dict) and "model_parameters" not in params:
            params["model_parameters"] = dict(raw_node["model_parameters"])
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
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ):
        self.api_base_url = api_base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._transport = transport
        self._registry = get_tool_registry()
        self._client: Optional[httpx.AsyncClient] = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
            kwargs: Dict[str, Any] = {
                "base_url": self.api_base_url,
                "headers": headers,
                "timeout": httpx.Timeout(self.timeout),
                "follow_redirects": False,
            }
            if self._transport is not None:
                kwargs["transport"] = self._transport
            self._client = httpx.AsyncClient(**kwargs)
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
        if tool.requires_workspace:
            active_workspace_id = str(getattr(context, "workspace_id", "") or "").strip()
            if not active_workspace_id:
                raise ToolValidationError(tool_name, "An active Agent workspace is required")
            if not workspace_id:
                raise ToolValidationError(tool_name, "workspace_id is required")
            if workspace_id != active_workspace_id:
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
            result = await self._dispatch_tool(tool_name, arguments, request_id=request_id)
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

    async def _dispatch_tool(
        self,
        tool_name: str,
        arguments: Dict[str, Any],
        *,
        request_id: Optional[str] = None,
    ) -> Any:
        if tool_name == "update_plan":
            return {
                "status": "updated",
                "goal": arguments.get("goal"),
                "plan_steps": arguments.get("steps") or [],
            }
        if tool_name == "search_knowledge_docs":
            return self._search_knowledge_docs(
                str(arguments.get("query") or ""),
                int(arguments.get("limit") or 4),
            )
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
        if tool_name in ("list_assets", "get_workspace_state"):
            ws_id = _safe_id(tool_name, "workspace_id", arguments["workspace_id"])
            resp = await client.get(f"/api/v1/system/workspace/{ws_id}")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "get_job_status":
            job_id = _safe_id("get_job_status", "job_id", arguments["job_id"])
            resp = await client.get(f"/api/v1/system/jobs/{job_id}")
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict) and isinstance(data.get("data"), dict):
                data = data["data"]
            if isinstance(data, dict):
                data.setdefault("job_id", job_id)
            return data
        if tool_name == "get_operation_status":
            op_id = _safe_id("get_operation_status", "operation_id", arguments["operation_id"])
            resp = await client.get(f"/api/v1/system/workspace/operations/{op_id}")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "save_workflow":
            return await self._save_workflow(client, arguments)
        if tool_name == "validate_workflow":
            defn = _normalize_definition(arguments.get("definition") or {})
            val_payload: Dict[str, Any] = {"definition": defn}
            if arguments.get("workspace_id"):
                val_payload["workspace_id"] = _safe_id("validate_workflow", "workspace_id", arguments["workspace_id"])
            resp = await client.post("/api/v1/workflows/validate", json=val_payload)
            resp.raise_for_status()
            data = resp.json()
            data["workflow_definition"] = defn
            return data
        if tool_name == "run_workflow":
            return await self._run_workflow(client, arguments, request_id=request_id)
        if tool_name == "get_workflow_run":
            return await self._get_workflow_run(client, arguments)
        if tool_name == "cancel_workflow_run":
            run_id = _safe_id("cancel_workflow_run", "run_id", arguments["run_id"])
            resp = await client.post(f"/api/v1/workflows/runs/{run_id}/cancel")
            resp.raise_for_status()
            data = resp.json()
            run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
            return {"status": run.get("status", "cancelled") if isinstance(run, dict) else "cancelled", "run_id": run_id, "workflow_run": run}
        if tool_name == "check_lod_capability":
            params: Dict[str, Any] = {"workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"])}
            if arguments.get("asset_id"):
                params["asset_id"] = _safe_id(tool_name, "asset_id", arguments["asset_id"])
            resp = await client.get("/api/v1/lod/capability", params=params)
            resp.raise_for_status()
            return resp.json()
        if tool_name == "generate_lods":
            payload: Dict[str, Any] = {"workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"])}
            if arguments.get("asset_id"):
                payload["asset_id"] = _safe_id(tool_name, "asset_id", arguments["asset_id"])
            if arguments.get("lod_preset"):
                payload["lod_preset"] = arguments["lod_preset"]
            if arguments.get("lod_count") is not None:
                payload["lod_count"] = int(arguments["lod_count"])
            resp = await client.post("/api/v1/lod", json=payload)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                data.setdefault("route_path", f"/workspace/lod/{payload['workspace_id']}")
            return data
        if tool_name == "check_collision_capability":
            params = {"workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"])}
            if arguments.get("asset_id"):
                params["asset_id"] = _safe_id(tool_name, "asset_id", arguments["asset_id"])
            resp = await client.get("/api/v1/collision/capability", params=params)
            resp.raise_for_status()
            return resp.json()
        if tool_name == "generate_collision":
            payload = {"workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"])}
            if arguments.get("asset_id"):
                payload["asset_id"] = _safe_id(tool_name, "asset_id", arguments["asset_id"])
            if arguments.get("method"):
                payload["method"] = arguments["method"]
            if arguments.get("quality"):
                payload["quality"] = arguments["quality"]
            resp = await client.post("/api/v1/collision", json=payload)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                data.setdefault("route_path", f"/workspace/collision/{payload['workspace_id']}")
            return data
        if tool_name == "check_bake_capability":
            params = {
                "workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"]),
                "low_asset_id": _safe_id(tool_name, "low_asset_id", arguments["low_asset_id"]),
            }
            if arguments.get("high_asset_id"):
                params["high_asset_id"] = _safe_id(tool_name, "high_asset_id", arguments["high_asset_id"])
            resp = await client.get("/api/v1/bake/capability", params=params)
            resp.raise_for_status()
            return resp.json()
        if tool_name == "bake_textures":
            payload = {
                "workspace_id": _safe_id(tool_name, "workspace_id", arguments["workspace_id"]),
                "high_asset_id": _safe_id(tool_name, "high_asset_id", arguments["high_asset_id"]),
                "low_asset_id": _safe_id(tool_name, "low_asset_id", arguments["low_asset_id"]),
            }
            for opt in ("quality", "resolution", "normal_convention"):
                if arguments.get(opt) is not None:
                    payload[opt] = arguments[opt]
            resp = await client.post("/api/v1/bake", json=payload)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                data.setdefault("route_path", f"/workspace/bake/{payload['workspace_id']}")
            return data
        if tool_name == "get_export_profiles":
            resp = await client.get("/api/v1/system/export/profiles")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "check_export_inventory":
            ws_id = _safe_id(tool_name, "workspace_id", arguments["workspace_id"])
            src_id = _safe_id(tool_name, "source_asset_id", arguments["source_asset_id"])
            resp = await client.get(
                f"/api/v1/system/workspaces/{ws_id}/export-inventory",
                params={"source_asset_id": src_id},
            )
            resp.raise_for_status()
            return resp.json()
        if tool_name == "list_motion_checkpoints":
            resp = await client.get("/api/v1/motion/checkpoints")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "list_motion_presets":
            resp = await client.get("/api/v1/motion/presets")
            resp.raise_for_status()
            return resp.json()
        if tool_name == "generate_motion":
            ws_id = _safe_id(tool_name, "workspace_id", arguments["workspace_id"])
            payload = {
                "workspace_id": ws_id,
                "prompt": str(arguments["prompt"]).strip(),
            }
            if arguments.get("duration") is not None:
                payload["duration"] = float(arguments["duration"])
            if arguments.get("input_asset_id"):
                payload["input_asset_id"] = _safe_id(tool_name, "input_asset_id", arguments["input_asset_id"])
            if arguments.get("checkpoint"):
                payload["checkpoint"] = str(arguments["checkpoint"]).strip()[:120]
            if arguments.get("seed") is not None:
                payload["seed"] = int(arguments["seed"])
            resp = await client.post("/api/v1/motion", json=payload)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict):
                data.setdefault("route_path", f"/workspace/animate/{ws_id}")
            return data
        raise ToolNotFoundError(tool_name)

    def _search_knowledge_docs(self, query: str, limit: int = 4) -> Dict[str, Any]:
        """Search the read-only FTS5 knowledge DB (or maintained Markdown docs fallback)."""
        clean_query = " ".join(re.findall(r"[a-zA-Z0-9_-]{2,}", query or ""))[:200]
        capped_limit = max(1, min(int(limit or 4), 8))
        if not clean_query:
            return {"matches": [], "excerpts": "No searchable query terms provided."}

        data_dir = Path(__file__).resolve().parents[2] / "data"
        db_path = data_dir / "agent_knowledge.db"
        if db_path.is_file():
            try:
                uri = f"file:{db_path.as_posix()}?mode=ro"
                with sqlite3.connect(uri, uri=True) as conn:
                    fts_query = " OR ".join(clean_query.split()[:8])
                    rows = conn.execute(
                        "SELECT title, source_path, section, content "
                        "FROM knowledge_fts WHERE knowledge_fts MATCH ? "
                        "ORDER BY bm25(knowledge_fts) LIMIT ?",
                        (fts_query, capped_limit),
                    ).fetchall()
                matches = [
                    {
                        "title": r[0],
                        "source_path": r[1],
                        "section": r[2],
                        "excerpt": str(r[3])[:600],
                    }
                    for r in rows
                ]
                excerpts = "\n\n".join(
                    f"[{m['source_path']} :: {m['section']}]\n{m['excerpt']}"
                    for m in matches
                )
                return {"matches": matches, "excerpts": excerpts[:2400]}
            except sqlite3.Error as exc:
                logger.warning("Knowledge FTS5 search failed, falling back to docs scan: %s", exc)

        # Fallback: scan maintained Docs if agent_knowledge.db was not built
        repo_root = Path(__file__).resolve().parents[3]
        terms = [t.lower() for t in clean_query.split()[:6]]
        scored: List[tuple[int, str, str]] = []
        for rel in ("README.md", "Docs/ARCHITECTURE.md", "Docs/api-documentation.md", "Docs/PRD.md"):
            doc = repo_root / rel
            if not doc.is_file():
                continue
            text = doc.read_text(encoding="utf-8", errors="ignore")
            for idx in range(0, len(text), 1200):
                chunk = text[idx : idx + 1200]
                low = chunk.lower()
                score = sum(1 for t in terms if t in low)
                if score > 0:
                    scored.append((score, rel, chunk[:600]))
        scored.sort(key=lambda item: item[0], reverse=True)
        top = scored[:capped_limit]
        return {
            "matches": [{"source_path": rel, "excerpt": ex} for _, rel, ex in top],
            "excerpts": "\n\n".join(f"[{rel}]\n{ex}" for _, rel, ex in top)[:2400],
        }

    async def _list_uploads(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        target_ws = _safe_id("list_uploads", "workspace_id", args["workspace_id"])
        params: Dict[str, Any] = {}
        if args.get("file_type"):
            params["file_type"] = args["file_type"]
        resp = await client.get("/api/v1/file-upload/list", params=params)
        resp.raise_for_status()
        raw = resp.json()
        items = raw if isinstance(raw, list) else (raw.get("files") if isinstance(raw, dict) else [])
        # Fail closed: legacy uploads without an explicit workspace owner must not
        # become visible in every workspace.
        scoped = [
            f for f in (items or [])
            if isinstance(f, dict) and f.get("workspace_id") == target_ws
        ]
        return {"workspace_id": target_ws, "files": scoped}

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
            create_payload: Dict[str, Any] = {
                "name": args["name"],
                "description": args.get("description"),
                "definition": defn,
            }
            if args.get("workspace_id"):
                create_payload["workspace_id"] = _safe_id("save_workflow", "workspace_id", args["workspace_id"])
            resp = await client.post("/api/v1/workflows", json=create_payload)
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

    async def _run_workflow(
        self,
        client: httpx.AsyncClient,
        args: Dict[str, Any],
        *,
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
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
        if request_id:
            payload["idempotency_key"] = str(request_id)[:128]

        resp = await client.post("/api/v1/workflows/runs", json=payload)
        resp.raise_for_status()
        data = resp.json()
        run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
        attempts = data.get("attempts") if isinstance(data, dict) and isinstance(data.get("attempts"), list) else None
        workflow_run = dict(run) if isinstance(run, dict) else None
        if workflow_run is not None and attempts is not None and "node_attempts" not in workflow_run:
            workflow_run["node_attempts"] = attempts
        run_id = run.get("run_id") if isinstance(run, dict) else None
        return {
            "status": run.get("status", "queued") if isinstance(run, dict) else "queued",
            "run_id": run_id,
            "workflow_id": (run.get("workflow_id") if isinstance(run, dict) else None) or workflow_id or None,
            "workspace_id": payload["workspace_id"],
            "workflow_definition": defn,
            "workflow_run": workflow_run,
            "route_path": "/workspace/workflows",
        }

    async def _get_workflow_run(self, client: httpx.AsyncClient, args: Dict[str, Any]) -> Dict[str, Any]:
        run_id = _safe_id("get_workflow_run", "run_id", args["run_id"])
        resp = await client.get(f"/api/v1/workflows/runs/{run_id}")
        resp.raise_for_status()
        data = resp.json()
        run = data.get("run") if isinstance(data, dict) and isinstance(data.get("run"), dict) else data
        attempts = (
            data.get("attempts")
            if isinstance(data, dict) and isinstance(data.get("attempts"), list)
            else (run.get("node_attempts") if isinstance(run, dict) else [])
        ) or []
        workflow_run = dict(run) if isinstance(run, dict) else None
        if workflow_run is not None and "node_attempts" not in workflow_run:
            workflow_run["node_attempts"] = attempts
        asset_id = None
        for attempt in reversed(attempts):
            if isinstance(attempt, dict) and (attempt.get("output_asset_id") or attempt.get("asset_id")):
                asset_id = attempt.get("output_asset_id") or attempt.get("asset_id")
                break
        return {
            "status": run.get("status") if isinstance(run, dict) else "unknown",
            "run_id": run_id,
            "workflow_id": run.get("workflow_id") if isinstance(run, dict) else None,
            "workspace_id": run.get("workspace_id") if isinstance(run, dict) else None,
            "asset_id": asset_id,
            "workflow_run": workflow_run,
            "route_path": "/workspace/workflows",
        }

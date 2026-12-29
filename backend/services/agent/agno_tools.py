"""Agno Function adapters with server-side validation, context binding, and bounded outputs."""

from __future__ import annotations

import json
import logging
import re
import uuid
from collections import defaultdict, deque
from typing import Any, Deque, Dict, List, Optional, Tuple

from agno.tools.function import Function

from .exceptions import ToolExecutionError, ToolNotFoundError, ToolValidationError
from .schemas import AgentContext, ToolCall
from .tool_executor import ToolExecutor
from .tool_registry import get_tool_registry

logger = logging.getLogger(__name__)


def _canonical_args_key(arguments: Dict[str, Any]) -> str:
    return json.dumps(arguments or {}, sort_keys=True, separators=(",", ":"), default=str)


def normalize_tool_arguments(
    tool_name: str,
    arguments: Dict[str, Any],
    context: Optional[AgentContext],
    workspace_id: Optional[str],
) -> Dict[str, Any]:
    """Coerce stringified JSON fields and enforce server-owned workspace/file context."""
    args = dict(arguments or {})
    tool_def = get_tool_registry().get(tool_name)
    props = (tool_def.parameters.get("properties") or {}) if tool_def else {}

    for key, prop_schema in props.items():
        val = args.get(key)
        expected_type = prop_schema.get("type") if isinstance(prop_schema, dict) else None
        if isinstance(val, str) and expected_type in ("object", "array"):
            cleaned = val.strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE).strip()
            parsed: Any = cleaned
            for _ in range(2):
                if not isinstance(parsed, str):
                    break
                try:
                    parsed = json.loads(parsed)
                except (TypeError, ValueError):
                    break
            if (expected_type == "object" and isinstance(parsed, dict)) or (
                expected_type == "array" and isinstance(parsed, list)
            ):
                args[key] = parsed
            else:
                logger.warning(
                    "Failed to coerce %s.%s (len=%d) to %s",
                    tool_name,
                    key,
                    len(val),
                    expected_type,
                )

    if tool_name in ("save_workflow", "validate_workflow") and not isinstance(args.get("definition"), dict):
        if isinstance(args.get("nodes"), list):
            args["definition"] = {
                "nodes": args.pop("nodes"),
                "edges": args.pop("edges", []) if isinstance(args.get("edges"), list) else [],
            }

    effective_ws = workspace_id or (getattr(context, "workspace_id", None) if context else None)
    if effective_ws and "workspace_id" in props:
        # Workspace ownership is server context, never model-invented text.
        args["workspace_id"] = effective_ws

    if tool_name in ("save_workflow", "validate_workflow", "run_workflow") and isinstance(args.get("definition"), dict):
        image_file_id = getattr(context, "active_image_file_id", None) if context else None
        active_asset_id = getattr(context, "active_asset_id", None) if context else None
        for node in args["definition"].get("nodes") or []:
            if not isinstance(node, dict):
                continue
            node_kind = node.get("type") or node.get("node_type")
            if node_kind == "image_input" and image_file_id:
                bindings = node.setdefault("input_bindings", {})
                if isinstance(bindings, dict) and not bindings.get("file_id") and not bindings.get("asset_id"):
                    bindings["file_id"] = image_file_id
            elif node_kind == "mesh_input" and active_asset_id:
                bindings = node.setdefault("input_bindings", {})
                if isinstance(bindings, dict) and not bindings.get("asset_id") and not bindings.get("file_id"):
                    bindings["asset_id"] = active_asset_id

    return args


def extract_operation_id(result: Any) -> Optional[str]:
    if isinstance(result, dict):
        op_id = result.get("operation_id")
        return op_id.strip() if isinstance(op_id, str) and op_id.strip() else None
    return None


def populate_result_links(tool_call: ToolCall, result: Any) -> None:
    if not isinstance(result, dict):
        return
    for field in ("job_id", "workspace_id", "asset_id", "route_path", "thumbnail_url", "workflow_id", "run_id"):
        value = result.get(field)
        if isinstance(value, str) and value.strip():
            setattr(tool_call, field, value.strip())
    if isinstance(result.get("plan_steps"), list):
        tool_call.plan_steps = result["plan_steps"]
    if isinstance(result.get("workflow_definition"), dict):
        tool_call.workflow_definition = result["workflow_definition"]
    if isinstance(result.get("workflow_run"), dict):
        tool_call.workflow_run = result["workflow_run"]
    if not tool_call.workspace_id:
        workspace_id = tool_call.arguments.get("workspace_id")
        if isinstance(workspace_id, str) and workspace_id.strip():
            tool_call.workspace_id = workspace_id.strip()
    if tool_call.route_path and not tool_call.route_path.startswith("/workspace/"):
        tool_call.route_path = None
    if tool_call.thumbnail_url and not tool_call.thumbnail_url.startswith("/api/v1/"):
        tool_call.thumbnail_url = None


def summarize_tool_result(result: Any) -> Optional[str]:
    if not isinstance(result, dict):
        return str(result)[:200] if result is not None else None
    if isinstance(result.get("excerpts"), str) and result["excerpts"].strip():
        return result["excerpts"][:1800]
    if isinstance(result.get("nodes"), list):
        compact_nodes = [
            {
                "node_type": n.get("node_type"),
                "inputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("inputs") or []) if isinstance(p, dict)],
                "outputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("outputs") or []) if isinstance(p, dict)],
                "models": [
                    {"id": m.get("id"), "ready": m.get("ready")}
                    for m in (n.get("models") or [])
                    if isinstance(m, dict)
                ],
            }
            for n in result["nodes"]
            if isinstance(n, dict)
        ]
        return json.dumps({"nodes": compact_nodes}, separators=(",", ":"))
    if isinstance(result.get("files"), list):
        compact_files = [
            {"file_id": f.get("file_id"), "filename": f.get("filename"), "file_type": f.get("file_type")}
            for f in result["files"]
            if isinstance(f, dict)
        ]
        return json.dumps({"files": compact_files}, separators=(",", ":"))[:3000]
    if isinstance(result.get("assets"), list):
        compact_assets = [
            {
                "asset_id": a.get("asset_id") or a.get("id"),
                "name": a.get("name"),
                "type": a.get("type") or a.get("operation_type"),
            }
            for a in result["assets"]
            if isinstance(a, dict)
        ]
        return json.dumps({"workspace_id": result.get("workspace_id"), "assets": compact_assets}, separators=(",", ":"))[:3000]
    if isinstance(result.get("workflows"), list):
        compact_wfs = [
            {
                "workflow_id": w.get("workflow_id"),
                "name": w.get("name"),
                "description": w.get("description"),
                "current_revision": w.get("current_revision"),
            }
            for w in result["workflows"]
            if isinstance(w, dict)
        ]
        return json.dumps({"workflows": compact_wfs}, separators=(",", ":"))[:3000]
    parts: List[str] = []
    for key in ("status", "execution_status", "message"):
        if result.get(key):
            parts.append(str(result[key]))
            break
    if result.get("progress") is not None:
        try:
            parts.append(f"progress {float(result['progress']) * 100:.0f}%")
        except (TypeError, ValueError):
            pass
    for key in ("stage", "operation_id", "job_id", "asset_id", "error"):
        if result.get(key):
            parts.append(f"{key}={result[key]}")
    if not parts:
        return json.dumps(result, default=str)[:1800]
    return " · ".join(parts)[:400]


def format_tool_output_for_model(result: Any, max_bytes: int = 16384) -> str:
    """Serialize a tool result deterministically within max_bytes for model context."""
    summary = summarize_tool_result(result)
    if isinstance(result, dict):
        # Include compact structured fields needed by downstream agents without bloating context.
        compact: Dict[str, Any] = {}
        for key in (
            "status",
            "execution_status",
            "valid",
            "diagnostics",
            "execution_order",
            "eligible",
            "reasons",
            "workspace_id",
            "active_mesh_asset_id",
            "asset_id",
            "source_asset_id",
            "operation_id",
            "job_id",
            "workflow_id",
            "run_id",
            "progress",
            "stage",
            "has_baked",
            "lod_count",
            "lod_labels",
            "has_collision",
            "profiles",
            "checkpoints",
            "presets",
            "excerpts",
            "matches",
            "files",
            "assets",
            "workflows",
            "workflow_run",
            "message",
            "error",
        ):
            if key in result and result[key] is not None:
                compact[key] = result[key]
        if isinstance(result.get("nodes"), list):
            compact["nodes"] = [
                {
                    "node_type": n.get("node_type"),
                    "inputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("inputs") or []) if isinstance(p, dict)],
                    "outputs": [f"{p.get('id')}:{p.get('data_type')}" for p in (n.get("outputs") or []) if isinstance(p, dict)],
                    "models": [
                        {
                            "id": m.get("id"),
                            "name": m.get("name"),
                            "ready": bool(m.get("ready")),
                            "enabled": bool(m.get("enabled", True)),
                            "weights_available": bool(m.get("weights_available", False)),
                        }
                        for m in (n.get("models") or [])
                        if isinstance(m, dict)
                    ],
                }
                for n in result["nodes"]
                if isinstance(n, dict)
            ]
        if not compact:
            compact = dict(result)
        encoded = json.dumps(compact, ensure_ascii=False, separators=(",", ":"), default=str)
    else:
        encoded = str(result if result is not None else summary or "")
    raw_bytes = encoded.encode("utf-8")
    if len(raw_bytes) <= max_bytes:
        return encoded
    # Keep a valid JSON wrapper when truncating large payloads.
    preview = (summary or encoded[: max(256, max_bytes // 2)])[: max(256, max_bytes // 2)]
    return json.dumps({"truncated": True, "summary": preview}, ensure_ascii=False)


class TurnToolTracker:
    """Correlates Agno tool executions during a turn with rich ForMesh3D ToolCall records."""

    def __init__(self) -> None:
        self.executed_signatures: set[str] = set()
        self.records: List[ToolCall] = []
        self._by_key: Dict[Tuple[str, str], Deque[ToolCall]] = defaultdict(deque)

    def record(self, tool_call: ToolCall) -> None:
        self.records.append(tool_call)
        key = (tool_call.tool, _canonical_args_key(tool_call.arguments))
        self._by_key[key].append(tool_call)

    def pop_matching(self, tool_name: str, raw_args: Optional[Dict[str, Any]], call_id: Optional[str] = None) -> Optional[ToolCall]:
        if call_id:
            for item in self.records:
                if item.call_id == call_id:
                    return item
        key = (tool_name, _canonical_args_key(raw_args or {}))
        queue = self._by_key.get(key)
        if queue:
            return queue.popleft()
        for item in reversed(self.records):
            if item.tool == tool_name:
                return item
        return None


def build_agno_functions(
    tool_names: List[str],
    *,
    tracker: TurnToolTracker,
    tool_executor: ToolExecutor,
    context: Optional[AgentContext],
    workspace_id: Optional[str],
    conversation_id: str,
    request_id: str,
    max_tool_result_bytes: int = 16384,
) -> List[Function]:
    """Wrap server-authorized ForMesh3D tools as Agno Function objects."""
    registry = get_tool_registry()
    functions: List[Function] = []
    for tool_def in registry.get_definitions_for_names(tool_names):
        name = tool_def.name

        async def _entrypoint(_tool_name: str = name, **kwargs: Any) -> str:
            normalized_args = normalize_tool_arguments(_tool_name, kwargs, context, workspace_id)
            signature = json.dumps({"tool": _tool_name, "arguments": normalized_args}, sort_keys=True, default=str)
            call_id = f"call_{uuid.uuid4().hex[:12]}"

            if signature in tracker.executed_signatures:
                err_msg = "Duplicate tool call blocked; the identical call already ran in this turn."
                tracker.record(
                    ToolCall(
                        call_id=call_id,
                        tool=_tool_name,
                        arguments=normalized_args,
                        status="failed",
                        error=err_msg,
                    )
                )
                raise ToolExecutionError(_tool_name, err_msg)

            tracker.executed_signatures.add(signature)
            tc = ToolCall(
                call_id=call_id,
                tool=_tool_name,
                arguments=normalized_args,
                status="pending",
            )
            try:
                result = await tool_executor.execute(
                    _tool_name,
                    normalized_args,
                    context=context,
                    conversation_id=conversation_id,
                    request_id=request_id,
                )
                tc.status = "completed"
                tc.operation_id = extract_operation_id(result)
                populate_result_links(tc, result)
                if not tc.workspace_id and (workspace_id or (context and context.workspace_id)):
                    tc.workspace_id = workspace_id or (context.workspace_id if context else None)
                tc.result_summary = summarize_tool_result(result)
                tracker.record(tc)
                return format_tool_output_for_model(result, max_bytes=max_tool_result_bytes)
            except (ToolNotFoundError, ToolValidationError, ToolExecutionError) as exc:
                tc.status = "failed"
                tc.error = str(exc)
                tracker.record(tc)
                raise
            except Exception as exc:
                tc.status = "failed"
                tc.error = f"Unexpected error: {exc}"
                tracker.record(tc)
                raise ToolExecutionError(_tool_name, str(exc)) from exc

        functions.append(
            Function(
                name=tool_def.name,
                description=tool_def.description,
                parameters=dict(tool_def.parameters),
                entrypoint=_entrypoint,
                skip_entrypoint_processing=True,
                requires_confirmation=bool(tool_def.destructive),
            )
        )
    return functions

"""
Phase 2 Workflow Services:
- Canonical workflow JSON schemas & normalization (formesh3d.workflow v1)
- Server-side node catalog backed by models.yaml & runtime readiness
- DAG validation & topological ordering using stdlib graphlib.TopologicalSorter
- Sequential scheduler-backed workflow runner with cancellation, fail-fast, and retry
"""

from __future__ import annotations

import asyncio
import graphlib
import json
import logging
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Set, Tuple

from pydantic import BaseModel, ConfigDict, Field

from core.utils.file_utils import get_storage_base_dir
from core.scheduler.database_manager import DatabaseManager
from core.scheduler.database_models import (
    AssetModel,
    classify_operation_error,
    generate_operation_id,
)
from core.scheduler.job_queue import JobRequest

logger = logging.getLogger(__name__)

WORKFLOW_FORMAT = "formesh3d.workflow"
SUPPORTED_SCHEMA_VERSION = 1
MAX_WORKFLOW_NODES = 50
MAX_WORKFLOW_EDGES = 100
MAX_WORKFLOW_JSON_BYTES = 262_144
MAX_PARAM_DEPTH = 5

PortDataType = Literal["IMAGE", "MESH", "TEXT"]
NodeCategory = Literal["input", "generation", "mesh_processing"]


class WorkflowPortSpec(BaseModel):
    id: str
    label: str
    data_type: PortDataType
    required: bool = False
    multiple: bool = False


class WorkflowModelOption(BaseModel):
    id: str
    name: str
    enabled: bool = True
    weights_available: bool = False
    ready: bool = False
    vram_requirement: Optional[int] = None
    default_parameters: Dict[str, Any] = Field(default_factory=dict)
    capabilities: Dict[str, Any] = Field(default_factory=dict)


class WorkflowNodeCatalogEntry(BaseModel):
    node_type: str
    node_version: int = 1
    label: str
    category: NodeCategory
    description: str
    feature_type: Optional[str] = None
    operation_type: Optional[str] = None
    supports_model_selection: bool = False
    inputs: List[WorkflowPortSpec] = Field(default_factory=list)
    outputs: List[WorkflowPortSpec] = Field(default_factory=list)
    default_parameters: Dict[str, Any] = Field(default_factory=dict)
    models: List[WorkflowModelOption] = Field(default_factory=list)


class WorkflowPosition(BaseModel):
    x: float = 0.0
    y: float = 0.0


class WorkflowNodeSpec(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)
    type: str = Field(..., min_length=1, max_length=64)
    node_version: int = Field(1, ge=1, le=10)
    position: WorkflowPosition = Field(default_factory=WorkflowPosition)
    parameters: Dict[str, Any] = Field(default_factory=dict)
    input_bindings: Dict[str, Any] = Field(default_factory=dict)


class WorkflowEdgeEndpoint(BaseModel):
    node_id: str = Field(..., min_length=1, max_length=128)
    port_id: str = Field(..., min_length=1, max_length=64)


class WorkflowEdgeSpec(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)
    source: WorkflowEdgeEndpoint
    target: WorkflowEdgeEndpoint


class WorkflowViewport(BaseModel):
    x: float = 0.0
    y: float = 0.0
    zoom: float = 1.0


class WorkflowMetadata(BaseModel):
    name: str = Field("Untitled Workflow", min_length=1, max_length=128)
    description: Optional[str] = Field(None, max_length=1000)


class WorkflowDefinitionV1(BaseModel):
    format: str = WORKFLOW_FORMAT
    schema_version: int = SUPPORTED_SCHEMA_VERSION
    metadata: WorkflowMetadata = Field(default_factory=WorkflowMetadata)
    nodes: List[WorkflowNodeSpec] = Field(default_factory=list)
    edges: List[WorkflowEdgeSpec] = Field(default_factory=list)
    viewport: WorkflowViewport = Field(default_factory=WorkflowViewport)


class WorkflowDiagnostic(BaseModel):
    id: str
    severity: Literal["error", "warning"]
    message: str
    node_id: Optional[str] = None
    port_id: Optional[str] = None


class WorkflowValidationResult(BaseModel):
    valid: bool
    execution_order: List[str] = Field(default_factory=list)
    diagnostics: List[WorkflowDiagnostic] = Field(default_factory=list)


# Static node-type definitions; model availability/defaults are merged dynamically from settings.models
_BASE_NODE_DEFINITIONS: List[Dict[str, Any]] = [
    {
        "node_type": "image_input",
        "node_version": 1,
        "label": "Image Input",
        "category": "input",
        "description": "Reference image slot bound at run time or from a workspace asset.",
        "inputs": [],
        "outputs": [{"id": "image", "label": "Image", "data_type": "IMAGE"}],
        "default_parameters": {},
    },
    {
        "node_type": "mesh_input",
        "node_version": 1,
        "label": "Mesh Input",
        "category": "input",
        "description": "Workspace 3D mesh asset reference.",
        "inputs": [],
        "outputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH"}],
        "default_parameters": {},
    },
    {
        "node_type": "text_input",
        "node_version": 1,
        "label": "Text Prompt",
        "category": "input",
        "description": "Reusable prompt text for tools that accept text guidance.",
        "inputs": [],
        "outputs": [{"id": "text", "label": "Text", "data_type": "TEXT"}],
        "default_parameters": {"prompt": ""},
    },
    {
        "node_type": "image_to_3d",
        "node_version": 1,
        "label": "Image to 3D",
        "category": "generation",
        "description": "Generate a 3D mesh from a single reference image.",
        "feature_type": "image_to_3d",
        "operation_type": "image_to_3d",
        "supports_model_selection": True,
        "inputs": [
            {"id": "image", "label": "Image", "data_type": "IMAGE", "required": True},
            {"id": "text", "label": "Prompt", "data_type": "TEXT", "required": False},
        ],
        "outputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH"}],
    },
    {
        "node_type": "texture_pbr",
        "node_version": 1,
        "label": "Texture / PBR",
        "category": "generation",
        "description": "Paint PBR textures onto an existing 3D mesh.",
        "feature_type": "image_mesh_painting",
        "operation_type": "texture",
        "supports_model_selection": True,
        "inputs": [
            {"id": "mesh", "label": "Mesh", "data_type": "MESH", "required": True},
            {"id": "image", "label": "Reference Image", "data_type": "IMAGE", "required": False},
            {"id": "text", "label": "Prompt", "data_type": "TEXT", "required": False},
        ],
        "outputs": [{"id": "mesh", "label": "Textured Mesh", "data_type": "MESH"}],
    },
    {
        "node_type": "retopology",
        "node_version": 1,
        "label": "Retopology",
        "category": "mesh_processing",
        "description": "Clean quad/triangle remeshing via registered retopology models.",
        "feature_type": "mesh_retopology",
        "operation_type": "retopology",
        "supports_model_selection": True,
        "inputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH", "required": True}],
        "outputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH"}],
    },
    {
        "node_type": "uv_unwrap",
        "node_version": 1,
        "label": "UV Unwrap",
        "category": "mesh_processing",
        "description": "Automatic UV unwrapping and island packing.",
        "feature_type": "uv_unwrapping",
        "operation_type": "uv_unwrap",
        "supports_model_selection": True,
        "inputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH", "required": True}],
        "outputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH"}],
    },
    {
        "node_type": "segmentation",
        "node_version": 1,
        "label": "Segmentation",
        "category": "mesh_processing",
        "description": "Segment a 3D mesh into semantic parts.",
        "feature_type": "mesh_segmentation",
        "operation_type": "segmentation",
        "supports_model_selection": True,
        "inputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH", "required": True}],
        "outputs": [{"id": "mesh", "label": "Segmented Mesh", "data_type": "MESH"}],
    },
    {
        "node_type": "auto_rig",
        "node_version": 1,
        "label": "Auto-Rig",
        "category": "mesh_processing",
        "description": "Predict skeleton joints and skinning weights.",
        "feature_type": "auto_rig",
        "operation_type": "rigging",
        "supports_model_selection": True,
        "inputs": [{"id": "mesh", "label": "Mesh", "data_type": "MESH", "required": True}],
        "outputs": [{"id": "mesh", "label": "Rigged Mesh", "data_type": "MESH"}],
    },
]


def _check_weights_available(model_config: Any) -> bool:
    """Reuse system router's manifest weights checker without circular import risk."""
    try:
        from api.routers.system import _is_model_weights_available
        return bool(_is_model_weights_available(model_config))
    except Exception:
        return False


def get_workflow_node_catalog(settings: Any) -> List[WorkflowNodeCatalogEntry]:
    """Build live server-side node catalog from settings.models and weights readiness."""
    entries: List[WorkflowNodeCatalogEntry] = []
    models_by_feature = getattr(settings, "models", {}) or {}

    for raw in _BASE_NODE_DEFINITIONS:
        feature = raw.get("feature_type")
        models: List[WorkflowModelOption] = []
        if feature and feature in models_by_feature:
            for model_id, cfg in models_by_feature[feature].items():
                enabled = bool(getattr(cfg, "enabled", True))
                weights_ok = _check_weights_available(cfg)
                display_name = (
                    getattr(cfg, "name", None)
                    or getattr(cfg, "ui_label", None)
                    or getattr(cfg, "model_name", None)
                    or model_id
                )
                models.append(
                    WorkflowModelOption(
                        id=model_id,
                        name=str(display_name),
                        enabled=enabled,
                        weights_available=weights_ok,
                        ready=enabled and weights_ok,
                        vram_requirement=getattr(cfg, "vram_requirement", None),
                        default_parameters=dict(getattr(cfg, "default_parameters", {}) or {}),
                        capabilities=dict(getattr(cfg, "capabilities", {}) or {}),
                    )
                )

        entries.append(
            WorkflowNodeCatalogEntry(
                node_type=raw["node_type"],
                node_version=raw["node_version"],
                label=raw["label"],
                category=raw["category"],
                description=raw["description"],
                feature_type=feature,
                operation_type=raw.get("operation_type"),
                supports_model_selection=bool(raw.get("supports_model_selection", False)),
                inputs=[WorkflowPortSpec(**p) for p in raw.get("inputs", [])],
                outputs=[WorkflowPortSpec(**p) for p in raw.get("outputs", [])],
                default_parameters=dict(raw.get("default_parameters", {})),
                models=models,
            )
        )
    return entries


def _max_nesting_depth(value: Any, depth: int = 0) -> int:
    if depth > MAX_PARAM_DEPTH + 2:
        return depth
    if isinstance(value, dict):
        if not value:
            return depth
        return max(_max_nesting_depth(v, depth + 1) for v in value.values())
    if isinstance(value, list):
        if not value:
            return depth
        return max(_max_nesting_depth(v, depth + 1) for v in value)
    return depth


def normalize_workflow_definition(raw_payload: Dict[str, Any]) -> WorkflowDefinitionV1:
    """Validate payload byte size and normalize into canonical WorkflowDefinitionV1."""
    serialized = json.dumps(raw_payload)
    if len(serialized.encode("utf-8")) > MAX_WORKFLOW_JSON_BYTES:
        raise ValueError(f"Workflow payload exceeds {MAX_WORKFLOW_JSON_BYTES} byte limit.")
    definition = WorkflowDefinitionV1.model_validate(raw_payload)
    if definition.format != WORKFLOW_FORMAT:
        raise ValueError(f"Unsupported workflow format '{definition.format}'. Expected '{WORKFLOW_FORMAT}'.")
    if definition.schema_version != SUPPORTED_SCHEMA_VERSION:
        raise ValueError(
            f"Unsupported workflow schema_version {definition.schema_version}. Expected {SUPPORTED_SCHEMA_VERSION}."
        )
    return definition


def validate_workflow_definition(
    definition: WorkflowDefinitionV1,
    catalog: List[WorkflowNodeCatalogEntry],
    db: Optional[DatabaseManager] = None,
    workspace_id: Optional[str] = None,
    runtime_inputs: Optional[Dict[str, Any]] = None,
    require_model_weights: bool = False,
) -> WorkflowValidationResult:
    """
    Validate graph topology (via graphlib.TopologicalSorter), ports, models, limits,
    and workspace asset bindings.
    """
    diagnostics: List[WorkflowDiagnostic] = []
    catalog_map = {entry.node_type: entry for entry in catalog}

    if len(definition.nodes) > MAX_WORKFLOW_NODES:
        diagnostics.append(
            WorkflowDiagnostic(
                id="limit-nodes",
                severity="error",
                message=f"Workflow exceeds maximum of {MAX_WORKFLOW_NODES} nodes.",
            )
        )
    if len(definition.edges) > MAX_WORKFLOW_EDGES:
        diagnostics.append(
            WorkflowDiagnostic(
                id="limit-edges",
                severity="error",
                message=f"Workflow exceeds maximum of {MAX_WORKFLOW_EDGES} edges.",
            )
        )

    node_map: Dict[str, WorkflowNodeSpec] = {}
    for node in definition.nodes:
        if node.id in node_map:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"dup-node-{node.id}",
                    severity="error",
                    node_id=node.id,
                    message=f"Duplicate node ID '{node.id}'.",
                )
            )
            continue
        node_map[node.id] = node

        if _max_nesting_depth(node.parameters) > MAX_PARAM_DEPTH:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"param-depth-{node.id}",
                    severity="error",
                    node_id=node.id,
                    message=f"Node '{node.id}' parameters exceed max nesting depth ({MAX_PARAM_DEPTH}).",
                )
            )

        spec = catalog_map.get(node.type)
        if not spec:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"unknown-node-{node.id}",
                    severity="error",
                    node_id=node.id,
                    message=f"Unknown node type '{node.type}'.",
                )
            )
            continue

        if spec.supports_model_selection:
            model_id = node.parameters.get("model_id")
            if not model_id:
                diagnostics.append(
                    WorkflowDiagnostic(
                        id=f"missing-model-{node.id}",
                        severity="error",
                        node_id=node.id,
                        message=f"{spec.label}: no model selected.",
                    )
                )
            else:
                model_opt = next((m for m in spec.models if m.id == model_id), None)
                if not model_opt:
                    diagnostics.append(
                        WorkflowDiagnostic(
                            id=f"unknown-model-{node.id}",
                            severity="error",
                            node_id=node.id,
                            message=f"{spec.label}: model '{model_id}' is not registered.",
                        )
                    )
                elif not model_opt.enabled:
                    diagnostics.append(
                        WorkflowDiagnostic(
                            id=f"disabled-model-{node.id}",
                            severity="error",
                            node_id=node.id,
                            message=f"{spec.label}: model '{model_opt.name}' is disabled in models.yaml.",
                        )
                    )
                elif require_model_weights and not model_opt.weights_available:
                    diagnostics.append(
                        WorkflowDiagnostic(
                            id=f"weights-missing-{node.id}",
                            severity="error",
                            node_id=node.id,
                            message=f"{spec.label}: model '{model_opt.name}' weights are not installed.",
                        )
                    )

        # Validate bound workspace assets if db + workspace_id are provided
        if db and workspace_id and node.type in ("image_input", "mesh_input"):
            bound = (runtime_inputs or {}).get(node.id) or node.input_bindings or {}
            asset_id = bound.get("asset_id") if isinstance(bound, dict) else None
            if asset_id:
                with db.get_session() as session:
                    asset = (
                        session.query(AssetModel)
                        .filter_by(asset_id=asset_id, workspace_id=workspace_id)
                        .first()
                    )
                    if not asset or asset.status != "available":
                        diagnostics.append(
                            WorkflowDiagnostic(
                                id=f"missing-asset-{node.id}",
                                severity="error",
                                node_id=node.id,
                                message=f"{spec.label}: asset '{asset_id}' not found in workspace '{workspace_id}'.",
                            )
                        )

    # Validate edges and build TopologicalSorter graph (target -> set of source predecessors)
    deps: Dict[str, Set[str]] = {nid: set() for nid in node_map}
    incoming_ports: Set[Tuple[str, str]] = set()

    for edge in definition.edges:
        src_id = edge.source.node_id
        tgt_id = edge.target.node_id
        if src_id == tgt_id:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"self-edge-{edge.id}",
                    severity="error",
                    node_id=tgt_id,
                    message=f"Self-connection is not allowed on node '{src_id}'.",
                )
            )
            continue

        src_node = node_map.get(src_id)
        tgt_node = node_map.get(tgt_id)
        if not src_node or not tgt_node:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"dangling-edge-{edge.id}",
                    severity="error",
                    message=f"Edge '{edge.id}' references missing node.",
                )
            )
            continue

        src_spec = catalog_map.get(src_node.type)
        tgt_spec = catalog_map.get(tgt_node.type)
        if not src_spec or not tgt_spec:
            continue

        out_port = next((p for p in src_spec.outputs if p.id == edge.source.port_id), None)
        in_port = next((p for p in tgt_spec.inputs if p.id == edge.target.port_id), None)
        if not out_port or not in_port:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"bad-port-{edge.id}",
                    severity="error",
                    node_id=tgt_id,
                    port_id=edge.target.port_id,
                    message=f"Edge '{edge.id}' references an unknown port.",
                )
            )
            continue

        if out_port.data_type != in_port.data_type:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"type-mismatch-{edge.id}",
                    severity="error",
                    node_id=tgt_id,
                    port_id=in_port.id,
                    message=f"Port type mismatch: {out_port.data_type} cannot connect to {in_port.data_type}.",
                )
            )
            continue

        port_key = (tgt_id, in_port.id)
        if not in_port.multiple and port_key in incoming_ports:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"dup-input-{edge.id}",
                    severity="error",
                    node_id=tgt_id,
                    port_id=in_port.id,
                    message=f"Input '{in_port.label}' on '{tgt_spec.label}' accepts only one connection.",
                )
            )
            continue
        incoming_ports.add(port_key)
        deps[tgt_id].add(src_id)

    # Check required inputs
    for node_id, node in node_map.items():
        spec = catalog_map.get(node.type)
        if not spec:
            continue
        for port in spec.inputs:
            if port.required and (node_id, port.id) not in incoming_ports:
                diagnostics.append(
                    WorkflowDiagnostic(
                        id=f"req-input-{node_id}-{port.id}",
                        severity="error",
                        node_id=node_id,
                        port_id=port.id,
                        message=f"{spec.label}: required \"{port.label}\" ({port.data_type}) input is not connected.",
                    )
                )

    # Cycle detection & topological order via stdlib graphlib.TopologicalSorter
    execution_order: List[str] = []
    try:
        sorter = graphlib.TopologicalSorter(deps)
        execution_order = list(sorter.static_order())
    except graphlib.CycleError as exc:
        diagnostics.append(
            WorkflowDiagnostic(
                id="cycle-detected",
                severity="error",
                message=f"Graph contains a cycle: {' -> '.join(exc.args[1]) if len(exc.args) > 1 else 'cycle'}.",
            )
        )

    return WorkflowValidationResult(
        valid=not any(d.severity == "error" for d in diagnostics),
        execution_order=execution_order,
        diagnostics=diagnostics,
    )


class WorkflowRunnerService:
    """
    Sequential, scheduler-backed workflow executor.
    Owns run/attempt state in SQLite while delegating GPU/worker execution to the existing scheduler.
    """

    def __init__(self, db: DatabaseManager, poll_interval_s: float = 0.25):
        self.db = db
        self.poll_interval_s = poll_interval_s
        self._active_tasks: Dict[str, asyncio.Task] = {}
        self._cancelled_runs: Set[str] = set()

    def _resolve_workspace_asset(self, workspace_id: str, asset_id: str) -> Optional[Dict[str, Any]]:
        with self.db.get_session() as session:
            asset = (
                session.query(AssetModel)
                .filter_by(asset_id=asset_id, workspace_id=workspace_id, status="available")
                .first()
            )
            return asset.to_dict() if asset else None

    def _resolve_storage_asset_path(self, workspace_id: str, relative_path: Optional[str]) -> Optional[str]:
        if not relative_path:
            return None
        storage_base = get_storage_base_dir().resolve()
        rel = Path(relative_path)
        if rel.is_absolute():
            cand = rel.resolve()
        elif relative_path.startswith(f"{workspace_id}/") or relative_path.startswith("workspaces/"):
            cand = (storage_base / rel).resolve()
        else:
            cand = (storage_base / workspace_id / rel).resolve()
        return str(cand) if cand.is_relative_to(storage_base) else None

    def _is_run_cancelled(self, run_id: str) -> bool:
        if run_id in self._cancelled_runs:
            return True
        data = self.db.get_workflow_run(run_id)
        if data and data[0].get("status") == "cancelled":
            self._cancelled_runs.add(run_id)
            return True
        return False

    def _resolve_operation_output_asset(self, operation_id: str, workspace_id: str) -> Optional[Dict[str, Any]]:
        with self.db.get_session() as session:
            asset = (
                session.query(AssetModel)
                .filter_by(operation_id=operation_id, workspace_id=workspace_id, status="available")
                .order_by(AssetModel.created_at.desc())
                .first()
            )
            return asset.to_dict() if asset else None

    async def start_run(
        self,
        definition: WorkflowDefinitionV1,
        execution_order: List[str],
        workspace_id: str,
        scheduler: Any,
        catalog: List[WorkflowNodeCatalogEntry],
        workflow_id: Optional[str] = None,
        revision_number: Optional[int] = None,
        runtime_inputs: Optional[Dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
        run_in_background: bool = True,
    ) -> Tuple[Dict[str, Any], List[Dict[str, Any]], bool]:
        """Create an immutable run snapshot and launch sequential execution."""
        node_map = {n.id: n for n in definition.nodes}
        node_specs = [(nid, node_map[nid].type) for nid in execution_order]
        snapshot = {
            "definition": definition.model_dump(),
            "execution_order": execution_order,
            "runtime_inputs": runtime_inputs or {},
        }
        run_dict, attempts, is_new = self.db.create_workflow_run(
            workspace_id=workspace_id,
            snapshot=snapshot,
            node_specs=node_specs,
            workflow_id=workflow_id,
            revision_number=revision_number,
            idempotency_key=idempotency_key,
        )
        if not is_new:
            return run_dict, attempts, False

        if run_in_background:
            task = asyncio.create_task(
                self.execute_run(run_dict["run_id"], scheduler=scheduler, catalog=catalog)
            )
            self._active_tasks[run_dict["run_id"]] = task
            task.add_done_callback(lambda _t, rid=run_dict["run_id"]: self._active_tasks.pop(rid, None))
        else:
            await self.execute_run(run_dict["run_id"], scheduler=scheduler, catalog=catalog)
            refreshed = self.db.get_workflow_run(run_dict["run_id"])
            if refreshed:
                return refreshed[0], refreshed[1], True

        return run_dict, attempts, True

    async def cancel_run(self, run_id: str, scheduler: Any = None) -> Optional[Dict[str, Any]]:
        """Cancel an active workflow run and its currently scheduled job."""
        self._cancelled_runs.add(run_id)
        data = self.db.get_workflow_run(run_id)
        if not data:
            return None
        run_dict, attempts = data
        if run_dict["status"] in ("completed", "failed", "cancelled", "interrupted"):
            return run_dict

        now = datetime.utcnow()
        for att in attempts:
            if att["status"] in ("queued", "running") and att.get("job_id") and scheduler is not None:
                try:
                    await scheduler.cancel_job(att["job_id"])
                except Exception as exc:
                    logger.warning("Failed to cancel scheduler job %s: %s", att.get("job_id"), exc)
            if att["status"] in ("pending", "queued", "running"):
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status="cancelled",
                    completed_at=now,
                )

        return self.db.update_workflow_run_status(
            run_id,
            status="cancelled",
            error={"code": "JOB_CANCELLED", "message": "Workflow run cancelled by user.", "retryable": False},
            completed_at=now,
        )

    async def execute_run(
        self,
        run_id: str,
        scheduler: Any,
        catalog: List[WorkflowNodeCatalogEntry],
    ) -> None:
        """Execute a run's DAG sequentially, handing off persisted asset IDs downstream."""
        loaded = self.db.get_workflow_run(run_id)
        if not loaded:
            return
        run_dict, attempts = loaded
        if run_dict["status"] == "cancelled" or run_id in self._cancelled_runs:
            return

        snapshot = run_dict["snapshot"]
        definition = WorkflowDefinitionV1.model_validate(snapshot["definition"])
        execution_order: List[str] = snapshot["execution_order"]
        runtime_inputs: Dict[str, Any] = snapshot.get("runtime_inputs") or {}
        workspace_id: str = run_dict["workspace_id"]

        catalog_map = {c.node_type: c for c in catalog}
        node_map = {n.id: n for n in definition.nodes}
        attempt_by_node = {a["node_id"]: a for a in attempts}

        # Map (target_node_id, target_port_id) -> (source_node_id, source_port_id)
        incoming_map: Dict[Tuple[str, str], Tuple[str, str]] = {}
        for edge in definition.edges:
            incoming_map[(edge.target.node_id, edge.target.port_id)] = (
                edge.source.node_id,
                edge.source.port_id,
            )

        self.db.update_workflow_run_status(run_id, status="running", started_at=datetime.utcnow())
        node_outputs: Dict[Tuple[str, str], Dict[str, Any]] = {}
        failed_or_cancelled = False

        for idx, node_id in enumerate(execution_order):
            if self._is_run_cancelled(run_id):
                failed_or_cancelled = True
                break

            node = node_map[node_id]
            spec = catalog_map.get(node.type)
            att = attempt_by_node[node_id]
            now = datetime.utcnow()

            if not spec:
                err = classify_operation_error(f"VALIDATION_FAILED: Unknown node type '{node.type}'")
                self.db.update_workflow_node_attempt(att["attempt_id"], status="failed", error=err, started_at=now, completed_at=now)
                self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=now)
                failed_or_cancelled = True
                break

            # Input-only nodes resolve bound workspace asset or text without scheduler jobs
            if node.type in ("image_input", "mesh_input"):
                bound = runtime_inputs.get(node_id) or node.input_bindings or {}
                asset_id = bound.get("asset_id") if isinstance(bound, dict) else None
                if not asset_id:
                    err = classify_operation_error(f"INPUT_NOT_FOUND: {spec.label} '{node_id}' has no bound workspace asset_id.")
                    self.db.update_workflow_node_attempt(att["attempt_id"], status="failed", error=err, started_at=now, completed_at=now)
                    self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=now)
                    failed_or_cancelled = True
                    break

                asset = self._resolve_workspace_asset(workspace_id, asset_id)
                if not asset:
                    err = classify_operation_error(f"INPUT_NOT_FOUND: Asset '{asset_id}' not found in workspace '{workspace_id}'.")
                    self.db.update_workflow_node_attempt(att["attempt_id"], status="failed", error=err, started_at=now, completed_at=now)
                    self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=now)
                    failed_or_cancelled = True
                    break

                out_port = spec.outputs[0].id
                node_outputs[(node_id, out_port)] = {"asset_id": asset["asset_id"], "relative_path": asset["relative_path"]}
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status="completed",
                    output_asset_id=asset["asset_id"],
                    started_at=now,
                    completed_at=datetime.utcnow(),
                )
                continue

            if node.type == "text_input":
                prompt = str((runtime_inputs.get(node_id) or {}).get("prompt") or node.parameters.get("prompt") or "").strip()
                node_outputs[(node_id, "text")] = {"text": prompt}
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status="completed",
                    started_at=now,
                    completed_at=datetime.utcnow(),
                )
                continue

            # Gather upstream input assets
            input_assets: Dict[str, str] = {}
            resolved_inputs: Dict[str, Any] = {}
            for in_port in spec.inputs:
                src_pair = incoming_map.get((node_id, in_port.id))
                if not src_pair:
                    continue
                src_val = node_outputs.get(src_pair, {})
                if "asset_id" in src_val:
                    input_assets[in_port.id] = src_val["asset_id"]
                resolved_inputs[in_port.id] = src_val

            primary_input_asset_id = input_assets.get("mesh") or input_assets.get("image")
            model_id = node.parameters.get("model_id")
            model_params = dict(node.parameters.get("model_parameters") or {})
            # Allow flat parameter overrides stored directly on node.parameters
            for k, v in node.parameters.items():
                if k not in ("model_id", "model_parameters"):
                    model_params.setdefault(k, v)

            if scheduler is None:
                err = classify_operation_error("WORKER_CRASHED: Scheduler is unavailable.")
                self.db.update_workflow_node_attempt(att["attempt_id"], status="failed", error=err, started_at=now, completed_at=now)
                self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=now)
                failed_or_cancelled = True
                break

            operation_id = generate_operation_id()
            op_row, _ = self.db.enqueue_operation(
                operation_id=operation_id,
                workspace_id=workspace_id,
                operation_type=spec.operation_type or node.type,
                input_asset_id=primary_input_asset_id,
                settings={"model_id": model_id, **model_params},
            )
            operation_id = op_row.operation_id

            job_inputs: Dict[str, Any] = {
                **model_params,
                "workspace_id": workspace_id,
                "operation_id": operation_id,
            }
            if "image" in resolved_inputs:
                job_inputs["image_asset_id"] = resolved_inputs["image"].get("asset_id")
                job_inputs["image_path"] = self._resolve_storage_asset_path(
                    workspace_id, resolved_inputs["image"].get("relative_path")
                )
            if "mesh" in resolved_inputs:
                job_inputs["mesh_asset_id"] = resolved_inputs["mesh"].get("asset_id")
                job_inputs["mesh_path"] = self._resolve_storage_asset_path(
                    workspace_id, resolved_inputs["mesh"].get("relative_path")
                )
            if "text" in resolved_inputs and resolved_inputs["text"].get("text"):
                job_inputs["prompt"] = resolved_inputs["text"]["text"]

            job_request = JobRequest(
                feature=spec.feature_type or node.type,
                inputs=job_inputs,
                model_preference=model_id,
                priority=1,
                metadata={
                    "feature_type": spec.feature_type or node.type,
                    "workspace_id": workspace_id,
                    "operation_id": operation_id,
                    "workflow_run_id": run_id,
                    "node_attempt_id": att["attempt_id"],
                },
            )

            try:
                job_id = await scheduler.schedule_job(job_request)
            except Exception as exc:
                err = classify_operation_error(str(exc))
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status="failed",
                    operation_id=operation_id,
                    input_asset_ids=input_assets,
                    error=err,
                    started_at=now,
                    completed_at=datetime.utcnow(),
                )
                self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=datetime.utcnow())
                failed_or_cancelled = True
                break

            self.db.update_workflow_node_attempt(
                att["attempt_id"],
                status="running",
                operation_id=operation_id,
                job_id=job_id,
                input_asset_ids=input_assets,
                started_at=now,
            )

            # Poll scheduler job until terminal
            terminal_status = None
            job_info: Dict[str, Any] = {}
            while True:
                if self._is_run_cancelled(run_id):
                    try:
                        await scheduler.cancel_job(job_id)
                    except Exception:
                        pass
                    terminal_status = "cancelled"
                    break

                job_info = await scheduler.get_job_status(job_id) or {}
                status_val = str(job_info.get("status") or "").lower()
                if status_val in ("completed", "failed", "cancelled", "interrupted"):
                    terminal_status = status_val
                    break
                await asyncio.sleep(self.poll_interval_s)

            if terminal_status != "completed":
                err = classify_operation_error(job_info.get("error") or f"Job ended with status '{terminal_status}'")
                att_status = "cancelled" if terminal_status == "cancelled" else "failed"
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status=att_status,
                    error=err,
                    completed_at=datetime.utcnow(),
                )
                self.db.update_workflow_run_status(
                    run_id,
                    status=att_status,
                    error=err,
                    completed_at=datetime.utcnow(),
                )
                failed_or_cancelled = True
                break

            # Resolve output asset persisted by the operation/job
            out_asset = self._resolve_operation_output_asset(operation_id, workspace_id)
            out_asset_id = out_asset["asset_id"] if out_asset else (job_info.get("result") or {}).get("asset_id")
            out_rel_path = out_asset["relative_path"] if out_asset else (job_info.get("result") or {}).get("mesh_path")

            if not out_asset_id and not out_rel_path:
                err = classify_operation_error("OPERATION_FAILED: Node completed without a persisted output asset.")
                self.db.update_workflow_node_attempt(
                    att["attempt_id"],
                    status="failed",
                    error=err,
                    completed_at=datetime.utcnow(),
                )
                self.db.update_workflow_run_status(run_id, status="failed", error=err, completed_at=datetime.utcnow())
                failed_or_cancelled = True
                break

            if spec.outputs:
                node_outputs[(node_id, spec.outputs[0].id)] = {
                    "asset_id": out_asset_id,
                    "relative_path": out_rel_path,
                }
            self.db.update_workflow_node_attempt(
                att["attempt_id"],
                status="completed",
                output_asset_id=out_asset_id,
                completed_at=datetime.utcnow(),
            )

        # Fail-fast: mark remaining pending downstream attempts as skipped/cancelled
        if failed_or_cancelled:
            end_time = datetime.utcnow()
            skip_status = "cancelled" if run_id in self._cancelled_runs else "skipped"
            for att in attempts:
                refreshed = self.db.get_workflow_run(run_id)
                if refreshed:
                    curr = next((a for a in refreshed[1] if a["attempt_id"] == att["attempt_id"]), None)
                    if curr and curr["status"] == "pending":
                        self.db.update_workflow_node_attempt(att["attempt_id"], status=skip_status, completed_at=end_time)
            return

        self.db.update_workflow_run_status(run_id, status="completed", completed_at=datetime.utcnow())

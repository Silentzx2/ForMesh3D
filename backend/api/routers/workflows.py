"""
Phase 2 Workflow API Router (/api/v1/workflows).
Provides isolated node catalog, validation, CRUD with optimistic revisions,
import/export normalization, and sequential scheduler-backed run execution.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from api.dependencies import (
    get_current_settings,
    get_database_manager,
    get_file_store,
    get_scheduler,
    sanitize_error_message,
    verify_api_key,
)
from core.scheduler.database_manager import (
    DatabaseManager,
    WorkflowRunIdempotencyConflict,
)
from core.scheduler.database_models import WorkspaceModel
from services.workflows import (
    WorkflowDefinitionV1,
    WorkflowDiagnostic,
    WorkflowRunnerService,
    WorkflowValidationResult,
    get_workflow_node_catalog,
    normalize_workflow_definition,
    validate_runtime_inputs,
    validate_workflow_definition,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/workflows", tags=["Workflows"])

_runner_instances: Dict[str, WorkflowRunnerService] = {}
_RUNNER_INSTANCE_LIMIT = 64


def get_workflow_runner(db: DatabaseManager = Depends(get_database_manager)) -> WorkflowRunnerService:
    """Return a process-scoped WorkflowRunnerService keyed by database URL."""
    key = str(getattr(db, "database_url", "default"))
    runner = _runner_instances.get(key)
    if runner is None:
        if len(_runner_instances) >= _RUNNER_INSTANCE_LIMIT:
            _runner_instances.pop(next(iter(_runner_instances)))
        runner = WorkflowRunnerService(db=db)
        _runner_instances[key] = runner
    return runner


def _assert_workspace_exists(db: DatabaseManager, workspace_id: str) -> None:
    with db.get_session() as session:
        ws = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
        if not ws or ws.status == "deleted":
            raise HTTPException(status_code=404, detail=f"Workspace '{workspace_id}' not found.")


async def _validate_uploaded_file_bindings(
    definition: WorkflowDefinitionV1,
    runtime_inputs: Optional[Dict[str, Any]],
) -> List[WorkflowDiagnostic]:
    """Reject stale or incorrectly typed uploaded-file references before run creation."""
    from api.routers.file_upload import resolve_file_id_async
    from core.utils.file_utils import SUPPORTED_IMAGE_FORMATS, SUPPORTED_MESH_FORMATS

    diagnostics: List[WorkflowDiagnostic] = []
    for node in definition.nodes:
        if node.type not in ("image_input", "mesh_input"):
            continue
        bound = (runtime_inputs or {}).get(node.id) or node.input_bindings or {}
        if not isinstance(bound, dict) or bound.get("asset_id"):
            continue
        file_id = bound.get("file_id")
        if not file_id:
            continue
        resolved = await resolve_file_id_async(str(file_id))
        expected_type = "image" if node.type == "image_input" else "mesh"
        allowed_extensions = SUPPORTED_IMAGE_FORMATS if expected_type == "image" else SUPPORTED_MESH_FORMATS
        suffix = Path(resolved).suffix.lower() if resolved else ""
        if not resolved or not Path(resolved).is_file():
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"missing-file-{node.id}",
                    severity="error",
                    node_id=node.id,
                    message=f"{node.type.replace('_', ' ').title()}: uploaded file '{file_id}' is missing or expired.",
                )
            )
        elif suffix not in allowed_extensions:
            diagnostics.append(
                WorkflowDiagnostic(
                    id=f"file-type-{node.id}",
                    severity="error",
                    node_id=node.id,
                    message=f"{node.type.replace('_', ' ').title()}: uploaded file type '{suffix or 'unknown'}' is not supported.",
                )
            )
    return diagnostics


class WorkflowValidateRequest(BaseModel):
    definition: Dict[str, Any]
    workspace_id: Optional[str] = None
    runtime_inputs: Optional[Dict[str, Any]] = None
    require_model_weights: bool = True


class WorkflowCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    description: Optional[str] = Field(None, max_length=1000)
    workspace_id: Optional[str] = None
    definition: Dict[str, Any]


class WorkflowUpdateRequest(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=128)
    description: Optional[str] = Field(None, max_length=1000)
    expected_revision: int = Field(..., ge=1)
    definition: Dict[str, Any]


class WorkflowImportRequest(BaseModel):
    definition: Dict[str, Any]


class WorkflowRunCreateRequest(BaseModel):
    workspace_id: str = Field(..., min_length=1, max_length=64)
    workflow_id: Optional[str] = None
    definition: Optional[Dict[str, Any]] = None
    runtime_inputs: Optional[Dict[str, Any]] = None
    idempotency_key: Optional[str] = Field(None, max_length=128)
    require_model_weights: bool = True


# ------------------------------------------------------------------------------
# Static routes (declared before /{workflow_id} to avoid path collisions)
# ------------------------------------------------------------------------------

@router.get("/catalog", summary="Get server-side workflow node catalog")
async def get_catalog(
    settings=Depends(get_current_settings),
    _: bool = Depends(verify_api_key),
):
    catalog = get_workflow_node_catalog(settings)
    return {"nodes": [entry.model_dump() for entry in catalog]}


@router.post("/validate", response_model=WorkflowValidationResult, summary="Validate a workflow graph")
async def validate_workflow(
    payload: WorkflowValidateRequest,
    settings=Depends(get_current_settings),
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    try:
        definition = normalize_workflow_definition(payload.definition)
        if getattr(payload, "runtime_inputs", None) is not None:
            validate_runtime_inputs(getattr(payload, "runtime_inputs"))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=sanitize_error_message(str(exc)))

    if payload.workspace_id:
        _assert_workspace_exists(db, payload.workspace_id)

    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(
        definition=definition,
        catalog=catalog,
        db=db,
        workspace_id=payload.workspace_id,
        runtime_inputs=payload.runtime_inputs,
        require_model_weights=payload.require_model_weights,
    )
    file_diagnostics = await _validate_uploaded_file_bindings(definition, payload.runtime_inputs)
    if file_diagnostics:
        validation.diagnostics.extend(file_diagnostics)
        validation.valid = False
    return validation


@router.post("/import", summary="Normalize and validate an imported workflow JSON")
async def import_workflow(
    payload: WorkflowImportRequest,
    settings=Depends(get_current_settings),
    _: bool = Depends(verify_api_key),
):
    try:
        definition = normalize_workflow_definition(payload.definition)
        if getattr(payload, "runtime_inputs", None) is not None:
            validate_runtime_inputs(getattr(payload, "runtime_inputs"))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=sanitize_error_message(str(exc)))

    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(definition=definition, catalog=catalog)
    return {
        "definition": definition.model_dump(),
        "validation": validation.model_dump(),
    }


@router.post("/runs", status_code=201, summary="Start a sequential workflow run")
async def create_workflow_run(
    payload: WorkflowRunCreateRequest,
    http_request: Request,
    settings=Depends(get_current_settings),
    db: DatabaseManager = Depends(get_database_manager),
    runner: WorkflowRunnerService = Depends(get_workflow_runner),
    _: bool = Depends(verify_api_key),
):
    _assert_workspace_exists(db, payload.workspace_id)

    raw_def = payload.definition
    revision_number: Optional[int] = None
    saved_workflow = None
    if payload.workflow_id:
        wf = db.get_workflow_definition(payload.workflow_id)
        if not wf:
            raise HTTPException(status_code=404, detail=f"Workflow '{payload.workflow_id}' not found.")
        saved_workflow = wf
        if raw_def is None:
            raw_def = wf["definition"]
            revision_number = wf["current_revision"]

    if raw_def is None:
        raise HTTPException(status_code=422, detail="Either workflow_id or definition must be provided.")

    try:
        definition = normalize_workflow_definition(raw_def)
        if getattr(payload, "runtime_inputs", None) is not None:
            validate_runtime_inputs(getattr(payload, "runtime_inputs"))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=sanitize_error_message(str(exc)))

    if saved_workflow is not None and revision_number is None:
        try:
            saved_definition = normalize_workflow_definition(saved_workflow["definition"])
            if saved_definition.model_dump() == definition.model_dump():
                revision_number = saved_workflow["current_revision"]
        except Exception:
            revision_number = None

    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(
        definition=definition,
        catalog=catalog,
        db=db,
        workspace_id=payload.workspace_id,
        runtime_inputs=payload.runtime_inputs,
        require_model_weights=payload.require_model_weights,
    )
    file_diagnostics = await _validate_uploaded_file_bindings(definition, payload.runtime_inputs)
    if file_diagnostics:
        validation.diagnostics.extend(file_diagnostics)
        validation.valid = False
    if not validation.valid:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Workflow validation failed.",
                "diagnostics": [d.model_dump() for d in validation.diagnostics],
            },
        )

    try:
        scheduler = await get_scheduler(http_request)
    except HTTPException:
        scheduler = None
    try:
        file_store = await get_file_store(http_request)
    except Exception:
        file_store = None

    try:
        run_dict, attempts, is_new = await runner.start_run(
            definition=definition,
            execution_order=validation.execution_order,
            workspace_id=payload.workspace_id,
            scheduler=scheduler,
            catalog=catalog,
            workflow_id=payload.workflow_id,
            revision_number=revision_number,
            runtime_inputs=payload.runtime_inputs,
            idempotency_key=payload.idempotency_key,
            run_in_background=True,
            file_store=file_store,
        )
    except WorkflowRunIdempotencyConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"run": run_dict, "attempts": attempts, "deduplicated": not is_new}


@router.get("/runs", summary="List workflow runs")
async def list_workflow_runs(
    workspace_id: Optional[str] = Query(None),
    workflow_id: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    runs = db.list_workflow_runs(workspace_id=workspace_id, workflow_id=workflow_id, limit=limit)
    return {"runs": runs}


@router.get("/runs/{run_id}", summary="Get workflow run state and node attempts")
async def get_workflow_run(
    run_id: str,
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    data = db.get_workflow_run(run_id)
    if not data:
        raise HTTPException(status_code=404, detail=f"Workflow run '{run_id}' not found.")
    run_dict, attempts = data
    return {"run": run_dict, "attempts": attempts}


@router.post("/runs/{run_id}/cancel", summary="Cancel an active workflow run")
async def cancel_workflow_run(
    run_id: str,
    http_request: Request,
    runner: WorkflowRunnerService = Depends(get_workflow_runner),
    _: bool = Depends(verify_api_key),
):
    try:
        scheduler = await get_scheduler(http_request)
    except HTTPException:
        scheduler = None
    updated = await runner.cancel_run(run_id, scheduler=scheduler)
    if not updated:
        raise HTTPException(status_code=404, detail=f"Workflow run '{run_id}' not found.")
    return {"run": updated}


@router.post("/runs/{run_id}/retry", status_code=201, summary="Retry a failed, cancelled, or interrupted run")
async def retry_workflow_run(
    run_id: str,
    http_request: Request,
    settings=Depends(get_current_settings),
    db: DatabaseManager = Depends(get_database_manager),
    runner: WorkflowRunnerService = Depends(get_workflow_runner),
    _: bool = Depends(verify_api_key),
):
    prev = db.get_workflow_run(run_id)
    if not prev:
        raise HTTPException(status_code=404, detail=f"Workflow run '{run_id}' not found.")
    prev_run, _ = prev
    if prev_run["status"] not in ("failed", "cancelled", "interrupted"):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot retry workflow run in status '{prev_run['status']}'.",
        )

    snapshot = prev_run["snapshot"]
    definition = WorkflowDefinitionV1.model_validate(snapshot["definition"])
    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(
        definition=definition,
        catalog=catalog,
        db=db,
        workspace_id=prev_run["workspace_id"],
        runtime_inputs=snapshot.get("runtime_inputs"),
        require_model_weights=True,
    )
    file_diagnostics = await _validate_uploaded_file_bindings(definition, snapshot.get("runtime_inputs"))
    if file_diagnostics:
        validation.diagnostics.extend(file_diagnostics)
        validation.valid = False
    if not validation.valid:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Workflow retry validation failed.",
                "diagnostics": [d.model_dump() for d in validation.diagnostics],
            },
        )

    try:
        scheduler = await get_scheduler(http_request)
    except HTTPException:
        scheduler = None
    try:
        file_store = await get_file_store(http_request)
    except Exception:
        file_store = None

    new_run, attempts, _ = await runner.start_run(
        definition=definition,
        execution_order=validation.execution_order,
        workspace_id=prev_run["workspace_id"],
        scheduler=scheduler,
        catalog=catalog,
        workflow_id=prev_run.get("workflow_id"),
        revision_number=prev_run.get("revision_number"),
        runtime_inputs=snapshot.get("runtime_inputs"),
        run_in_background=True,
        file_store=file_store,
    )
    return {"run": new_run, "attempts": attempts}


# ------------------------------------------------------------------------------
# Workflow Definition CRUD
# ------------------------------------------------------------------------------

@router.post("", status_code=201, summary="Save a new workflow definition")
async def create_workflow(
    payload: WorkflowCreateRequest,
    settings=Depends(get_current_settings),
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    if payload.workspace_id:
        _assert_workspace_exists(db, payload.workspace_id)
    try:
        definition = normalize_workflow_definition(payload.definition)
        if getattr(payload, "runtime_inputs", None) is not None:
            validate_runtime_inputs(getattr(payload, "runtime_inputs"))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=sanitize_error_message(str(exc)))

    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(definition=definition, catalog=catalog)
    if not validation.valid:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Workflow validation failed.",
                "diagnostics": [d.model_dump() for d in validation.diagnostics],
            },
        )

    wf = db.create_workflow_definition(
        name=payload.name.strip(),
        definition=definition.model_dump(),
        workspace_id=payload.workspace_id,
        description=payload.description,
    )
    return {"workflow": wf}


@router.get("", summary="List saved workflow definitions")
async def list_workflows(
    workspace_id: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    return {"workflows": db.list_workflow_definitions(workspace_id=workspace_id, limit=limit)}


@router.get("/{workflow_id}", summary="Get a saved workflow definition")
async def get_workflow(
    workflow_id: str,
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    wf = db.get_workflow_definition(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found.")
    return {"workflow": wf}


@router.put("/{workflow_id}", summary="Update workflow definition with optimistic revision check")
async def update_workflow(
    workflow_id: str,
    payload: WorkflowUpdateRequest,
    settings=Depends(get_current_settings),
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    try:
        definition = normalize_workflow_definition(payload.definition)
        if getattr(payload, "runtime_inputs", None) is not None:
            validate_runtime_inputs(getattr(payload, "runtime_inputs"))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=sanitize_error_message(str(exc)))

    catalog = get_workflow_node_catalog(settings)
    validation = validate_workflow_definition(definition=definition, catalog=catalog)
    if not validation.valid:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Workflow validation failed.",
                "diagnostics": [d.model_dump() for d in validation.diagnostics],
            },
        )

    updated, conflict = db.update_workflow_definition(
        workflow_id=workflow_id,
        name=payload.name.strip() if payload.name else None,
        definition=definition.model_dump(),
        expected_revision=payload.expected_revision,
        description=payload.description,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found.")
    if conflict:
        raise HTTPException(
            status_code=409,
            detail={
                "message": f"Revision conflict: expected {payload.expected_revision}, current is {updated['current_revision']}.",
                "current_revision": updated["current_revision"],
            },
        )
    return {"workflow": updated}


@router.delete("/{workflow_id}", summary="Soft-delete a workflow definition")
async def delete_workflow(
    workflow_id: str,
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    deleted = db.delete_workflow_definition(workflow_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found.")
    return {"deleted": True, "workflow_id": workflow_id}


@router.get("/{workflow_id}/revisions", summary="List immutable revisions for a workflow")
async def list_revisions(
    workflow_id: str,
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    wf = db.get_workflow_definition(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found.")
    return {"revisions": db.list_workflow_revisions(workflow_id)}


@router.get("/{workflow_id}/export", summary="Export canonical normalized workflow JSON")
async def export_workflow(
    workflow_id: str,
    db: DatabaseManager = Depends(get_database_manager),
    _: bool = Depends(verify_api_key),
):
    wf = db.get_workflow_definition(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found.")
    return wf["definition"]

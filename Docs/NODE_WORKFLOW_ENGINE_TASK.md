# ForMesh3D — Node Workflow Engine
## Product Vision, Architecture & Four-Phase Implementation Task

> **Status:** Planned — not implemented  
> **Planning baseline:** 2026-12-05  
> **Target branch:** \`feature/node-workflow-engine-task\`  
> **Base branch:** \`dev\`  
> **Scope of this task file:** Define the complete product, UI, data, execution, API, safety, testing, and phased delivery contract. This document does not authorize implementation changes outside the phase being worked on.

---

## 1. Executive Vision

Build one ComfyUI-style, fully customizable node graph editor inside ForMesh3D. The graph is the workflow: users add nodes, connect typed inputs and outputs, configure each node—including model ID and model-specific values—and execute the resulting graph. They can save workflows, reopen them, export/import them as JSON, and reuse the same setup with another input asset.

This is **one node graph experience only**. Do not create separate Simple Mode and Advanced Mode experiences, a second workflow builder, or a parallel generation application.

The node graph is an orchestration layer over the existing ForMesh3D product. It must reuse the existing model manifest, adapters, generation/tool endpoints, scheduler, worker/resource planning, operation/job lifecycle, and SQLite-backed workspace asset system. It must not replace or rewrite the current image-to-3D, texture, retopology, UV, segmentation, rigging, or motion pipelines.

### Product outcome

A user should be able to build a graph such as:

\`Image Input → Image-to-3D → Retopology → UV Unwrap → Texture Generation → Result\`

They can change the graph order where the data contracts allow it, add optional branches, change a model inside a node, configure its parameters, save the graph as a reusable template, and execute it again without manually opening each tool panel.

The example above is illustrative. A connection is valid only when the registered output and input types are compatible and the receiving tool supports that input. The UI must not imply that every operation can be connected to every other operation.

### Definition of success

- A graph is a saved, versioned, reusable workflow definition—not just a temporary canvas arrangement.
- Nodes represent registered ForMesh3D capabilities, not arbitrary code snippets.
- Every model-backed node uses the current model catalogue and its supported capabilities/defaults.
- Backend validation is authoritative; frontend connection checks are an early usability aid only.
- A workflow run produces real scheduler jobs and existing workspace operations/assets with traceable lineage.
- One failed node cannot silently mark the entire workflow as successful.
- Re-executing a downstream part should reuse valid persisted upstream results where safe, rather than regenerate everything.
- Existing Generate and specialist tools continue to work independently as they do today.

---

## 2. Repository Baseline and Reuse Findings

The following findings were checked against the \`dev\` branch during planning. Re-check the implementation and live OpenAPI schema before each implementation phase; the repository may evolve.

| Existing project area | Verified baseline | Workflow-engine implication |
|---|---|---|
| Frontend stack | Next.js / React application; React 19; Bun-managed dependencies | Integrate into the existing app and workspace route conventions. |
| Graph UI dependency | \`@xyflow/react\` is already declared as version \`12.12.0\` in \`package.json\` and pinned in \`bun.lock\`. | Use the installed version. Do not add another graph library or upgrade React Flow just for this task. |
| Workspace UI | \`features/workspace/WorkspaceShell.tsx\`, existing panels, shared UI primitives, Hugeicons, and design tokens | Add one graph page/surface using existing app conventions. Do not build a parallel shell or theme. |
| Workspace state | Split contexts in \`features/workspace/store/WorkspaceContext.tsx\` / \`workspaceSlices.ts\`, plus existing Zustand stores | Keep fast-changing node-canvas interaction state local to this feature/editor store. Do not put every drag/selection event into broad workspace context. |
| Model catalogue | \`backend/config/models.yaml\` provides IDs, enabled flags, input/output support, capabilities, parameter UI metadata, defaults, and resource requirements. | Use it as canonical model metadata; do not hardcode model lists or parameter ranges in node components. |
| Adapter registry | \`backend/core/scheduler/model_factory.py\` maps model IDs to adapter classes; \`backend/adapters/\` holds model adapters. | Model nodes must resolve through this existing registry and adapter pathway. |
| Scheduler and workers | \`backend/core/scheduler/multiprocess_scheduler.py\` and \`job_queue.py\` own job scheduling, worker assignment, resource planning, status, progress, cancellation, and queue behavior. | Workflow orchestration must call into this machinery; it must not create a second GPU scheduler or worker pool. |
| Existing tool APIs | Generation, texture, retopology, UV unwrap, segmentation, rigging, and motion routes already exist under \`/api/v1\`. | Extract/reuse internal application services where necessary; preserve current public routes and request/response contracts. |
| Workspace persistence | \`WorkspaceModel\`, \`AssetModel\`, \`OperationModel\`, and \`JobModel\` are persisted in SQLite. | SQLite remains authoritative for workflows/runs and existing asset/job/operation records. |
| Operation lifecycle | Operations track execution and persistence separately, plus input asset, parent operation, settings snapshot, result, error, and progress logs. | Keep execution status separate from artifact persistence status; preserve lineage and current semantics. |
| Existing asset identity | Workspace Asset IDs, uploaded file IDs, Operation IDs, and scheduler Job IDs are distinct identities. | Never use these identifiers interchangeably; keep explicit typed references. |
| API client/proxy | \`services/apiClient.ts\` and \`app/api/v1/[...path]/route.ts\` provide the current frontend-to-backend path. | Add typed methods and proxy coverage only in Phase 3 wiring, after Phase 2 contracts exist. |
| Existing design rules | Dark neutral studio surfaces, gold primary accent, CSS tokens in \`app/globals.css\`, shared controls and interaction conventions | Reuse project tokens, components, icon system, accessibility, and motion rules. |

### Existing operations that can be surfaced as nodes

Use the live model registry and route implementation to confirm exact models/inputs before enabling a node. The current project contains model/tool support for:

- Image-to-3D generation.
- Mesh texture/PBR painting.
- Mesh retopology (including the registered TriFlow adapter).
- UV unwrapping (including the registered PartUV adapter).
- Mesh segmentation (PartField).
- Auto-rigging (SkinTokens and UniRig).
- Motion generation (ARDY), subject to its supported input/output contract.

Do not treat a model being present in \`models.yaml\` as proof that it is ready. A model must be enabled, checkpoint/runtime-ready, compatible with the requested input/output, and validated for the actual execution path. Disabled or unstable entries must not be offered as normal choices.

### Existing code that is not a generic workflow engine

The existing scheduler has some compound workflows and child-job concepts, but this does not establish that a general-purpose user-authored DAG engine already exists. Audit those paths before implementation; reuse only the parts that genuinely fit. Do not claim a reusable DAG runtime exists without finding and testing it.

---

## 3. Product and UX Contract

### 3.1 One editor, one graph

The complete feature is a single node graph page/surface. No separate basic/advanced interface, no second pipeline builder, and no hidden alternative workflow mode.

The canvas is the main workspace. The user constructs the workflow directly on it.

### 3.2 Page layout

**A. Top workflow toolbar**

- Workflow title/name.
- Unsaved/dirty indicator and saved revision indicator.
- Save and Save As.
- Load/open workflow.
- Import JSON and Export JSON.
- Validate graph.
- Run workflow.
- Cancel active workflow run.
- Compact execution summary/status.
- Optional undo/redo only if it can use the existing graph editor state reliably in Phase 1.

Do not show a success toast for an API action that has not been connected or confirmed by the backend. During Phase 1, any non-functional action must be clearly marked as a UI placeholder or disabled.

**B. Left node library / palette**

- Search nodes by name or capability.
- Group nodes by category.
- Drag a node onto the canvas.
- Show a concise description and required input/output types.
- Mark unavailable model choices clearly; do not advertise disabled/unstable models as ready.
- Search results must not imply that a model can run when its checkpoint/runtime is missing.

**C. Central graph canvas**

- React Flow canvas with pan, zoom, selection, node dragging, edge connections, minimap and canvas controls.
- Visible typed input/output handles with readable labels.
- Distinct visual states for valid, invalid, selected and executing nodes.
- Context menu/quick-add for adding a node to the graph.
- Node duplication, delete, reconnect and multi-select where practical.
- Support graph navigation and fit-to-view.
- Use project design tokens and shared icon/control components.

**D. Right node inspector**

- Shows settings for the selected node.
- Model selector (where applicable).
- Model-specific parameters sourced from model capability metadata and defaults.
- Node-specific settings.
- Input binding/source information.
- Validation errors and compatibility warnings.
- No duplicated hardcoded settings UI for every model.

**E. Bottom execution / validation drawer**

- Graph validation results.
- Workflow run status.
- Per-node state and actual progress from the scheduler.
- Job/operation references for diagnostics, not interchangeable identifiers.
- Recent logs and actionable error summaries.
- Expand/collapse and resize behavior.
- Do not add another global telemetry polling system or change the current 5-second GPU/VRAM/system telemetry behavior.

### 3.3 Interaction essentials

- Add node from palette, connect handles, edit node values, delete node/edge, duplicate node, rename workflow, save, reload, import/export JSON.
- Warn before destructive edits if a run is active or there are unsaved graph changes.
- Prevent accidental duplicate execution from rapid repeated clicks.
- Explain why a connection is invalid instead of silently rejecting it.
- Preserve keyboard focus, keyboard navigation where supported, Escape behavior, touch usability, visible focus, and accessible labels.
- Handle empty graph, incomplete graph, no selected node, missing model, missing input, loading, validation failure, save failure, running, partial completion, cancellation, and failed run states.
- Use compact, clear error copy; internal stack traces remain in logs.

### 3.4 Node presentation

Each node card should show only the most useful summary on the canvas: node name, selected model/short settings, input/output sockets, and state. Detailed settings belong in the inspector or a deliberate node expansion, not a huge card that makes the graph unreadable.

A node should identify:
- Node type and node version.
- Display name and short description.
- Input and output ports.
- Current model (when applicable).
- Short useful configuration summary.
- Current execution state and error indicator.
- Output artifact reference/preview only when a persisted output exists and can be resolved safely.

---

## 4. Node Catalogue and Feature Scope

The following is the planned V1 catalogue. A node is exposed only when its operation and I/O contract are real and verified. Start with a small reliable catalogue and add nodes through the registry.

### 4.1 Input nodes

| Node | Inputs | Outputs | Main settings/behavior |
|---|---|---|---|
| Image Input | None | \`IMAGE\` | Select/upload an image using the existing file-upload flow; optionally bind a valid workspace input. |
| Mesh Input | None | \`MESH\` | Select/upload a supported mesh asset; bind to a workspace asset ID, not a raw path. |
| Text / Prompt Input | None | \`TEXT\` | Reusable prompt text. Only connect it to tools that actually accept text. It does not create an unsupported text-to-3D capability. |

Input nodes must not serialize raw file bytes, base64 blobs, arbitrary local filesystem paths, or signed/private URLs in the workflow template. Use validated file/asset references and an explicit input-binding step when running a reusable workflow.

### 4.2 Generation nodes

| Node | Inputs | Outputs | Main settings/behavior |
|---|---|---|---|
| Image-to-3D | \`IMAGE\` (required) | \`MESH\` and available material/texture references only when actually produced | Model ID, model parameters, seed, output format, supported resolution/quality controls, generation options that are present in the actual API schema. |
| Texture / PBR Generation | \`MESH\` required; \`IMAGE\` or \`TEXT\` optional/required only when selected model contract says so | Textured \`MESH\` and/or texture/material references actually persisted by the current tool | Model ID, style, texture resolution, seed, map/options exposed by that model. |
| Mesh Refinement / existing post-process | \`MESH\` | \`MESH\` | Include only existing, independently callable, verified processing stages. Do not invent a generic “AI Refiner” when no independent endpoint/service exists. |

For Image-to-3D, preserve existing request fields and semantic choices. A model that produces native textured output may not need a separate Texture node; the node registry should describe actual model capabilities instead of forcing an artificial stage.

### 4.3 Mesh processing nodes

| Node | Input | Output | Main settings |
|---|---|---|---|
| Retopology | \`MESH\` | \`MESH\` | Model ID, target polycount, topology type/ratio and the model's supported parameters. |
| UV Unwrap | \`MESH\` | \`MESH\` with verified UV data / UV artifact reference | Model ID, atlas resolution, unwrap strategy, pack method, island margin, supported model parameters. |
| Segmentation | \`MESH\` | \`MESH\` or typed segmented-part/asset references, based on actual endpoint result | Model ID, part count/method and supported parameters. |
| Auto-Rig | \`MESH\` | Rigged \`MESH\` / skeletal asset reference | Model ID, rig type and settings supported by the selected adapter. |

A tool output port must not claim that a UV map, skeleton, material, or separate part asset exists unless the corresponding backend operation actually returns and persists it.

### 4.4 Motion and later domain nodes

- Motion Generation (ARDY) can be considered when a valid text/motion input and output contract is defined.
- Animation application/retargeting is not automatically implied by motion generation; inspect the current clip and animation workflow before adding an executable node.
- Blender/Unity DCC Bridge integration is a separate future expansion, not a Phase 1 dependency.
- Do not add speculative nodes for physics, LOD, collision, baking, rigging or VFX unless their backend operation, parameters, asset output and readiness are verified.

### 4.5 Output and persistence behavior

The workflow does not need a duplicate mesh Export node. Existing operations already persist their successful outputs to the workspace; the current Mesh Viewer bottom-dock Export entry remains the canonical export UX.

Provide a simple workflow Result/Output node only if users need to explicitly identify which branch output should be treated as the final selected result. It must select/register the result, not create a second download/export entry. If unnecessary, omit it from V1.

Workflow JSON Save/Load is handled by the workflow toolbar and workflow library, not by a graph node.

### 4.6 Useful control nodes

V1 should stay simple:
- Reroute node for reducing long wire crossings, if inexpensive and purely presentational.
- Note/Comment node to label a section of the graph.
- Group/Frame node for organizing sections, provided it does not change execution semantics.
- No executable If/Else, loops, arbitrary Python, shell, script, or user-authored code node in V1.
- No cycles in V1; all executable graphs are directed acyclic graphs (DAGs).

---

## 5. Typed Node and Adapter Contract

### 5.1 Single source of truth

Create a backend-owned, allowlisted node registry. Each registry entry should describe:

- Stable \`node_type\` and \`node_version\`.
- Category, label, description and UI group.
- Input and output ports: stable port IDs, display labels, type, required/optional status, cardinality, and supported source types.
- Settings schema/defaults and validation rules.
- Optional model capability group and compatible model discovery mapping.
- Executor/use-case key that maps to an existing ForMesh3D operation.
- Readiness requirements and an explanation when unavailable.
- Whether the node is deterministic/cacheable (default false until proven).
- Output contract and persistence/lineage behavior.

Frontend may receive a sanitized version of the registry for palette and UI rendering. The server must not trust client-submitted registry metadata.

### 5.2 Initial data types

Use explicit types, not only color-coded wires:

- \`IMAGE\`
- \`MESH\`
- \`TEXT\`
- \`TEXTURE_SET\` / \`MATERIAL\` (only if a stable persisted representation exists)
- \`SEGMENTED_ASSET_SET\` (only if the API returns stable part assets)
- \`RIGGED_MESH\` / \`SKELETON_ASSET\` (only if the API exposes a stable output reference)
- \`MOTION_CLIP\` (when the existing motion clip contract is compatible)
- \`ASSET_REF\` for stable workspace asset references
- Optional \`MODEL_CONFIG\` only for internal validated configuration transfer; it is not an arbitrary object-input escape hatch.

The registry decides compatibility. A generic \`ANY\` input should not be used to bypass validation.

### 5.3 Model settings

- Query the current model discovery/parameter contracts; use \`GET /api/v1/system/models\` and the existing model parameter metadata.
- Model ID must be an ID from the backend registry, not a frontend display name.
- Render parameter controls from manifest \`capabilities.parameter_ui\` and \`default_parameters\`.
- Save model ID, explicitly chosen parameter values, and a schema/node version in the workflow JSON.
- At execution, snapshot effective parameters (explicit user values plus the correct manifest defaults) into the workflow node run and corresponding existing operation settings snapshot.
- Preserve explicit values; do not silently overwrite them with defaults.
- Revalidate model enablement, readiness, capability, range and parameter shape at run time.
- An installed model's weights and actual inference path must be verified before a normal node becomes runnable.
- Never store checkpoint binaries, secrets, API keys, local machine paths or arbitrary Python objects in the workflow definition.

### 5.4 No user code execution

The node registry maps known node types to approved application services. A JSON workflow may select and configure registered nodes only. Reject unknown node types, arbitrary import paths, Python source, shell commands, command-line arguments, dynamic URLs or user-supplied executor names.

Custom node/plugin ecosystems may be considered later only with an explicit trust, packaging, versioning, permission and sandbox design. They are not part of this task's V1.

---

## 6. Workflow JSON, Save/Load and Reuse

### 6.1 Canonical JSON format

Define a ForMesh3D-owned, versioned workflow format. Do not persist raw React Flow objects as the canonical backend schema; map between the editor representation and the stable application format.

Illustrative schema (field names may be refined during Phase 2, but semantics must remain):

\`\`\`json
{
  "format": "formesh3d.workflow",
  "schema_version": 1,
  "metadata": {
    "name": "Game Ready Asset",
    "description": "Generate and prepare a reusable game asset"
  },
  "nodes": [
    {
      "id": "node-image",
      "type": "image_input",
      "node_version": 1,
      "position": { "x": 80, "y": 160 },
      "parameters": {},
      "input_bindings": {}
    },
    {
      "id": "node-generate",
      "type": "image_to_3d",
      "node_version": 1,
      "position": { "x": 360, "y": 160 },
      "parameters": {
        "model_id": "stable_fast_3d_image_to_3d",
        "model_parameters": {},
        "output_format": "glb"
      },
      "input_bindings": {}
    }
  ],
  "edges": [
    {
      "id": "edge-image-mesh",
      "source": { "node_id": "node-image", "port_id": "image" },
      "target": { "node_id": "node-generate", "port_id": "image" }
    }
  ],
  "viewport": { "x": 0, "y": 0, "zoom": 1.0 }
}
\`\`\`

The example model ID is illustrative only; actual model discovery, enabled/readiness state and feature compatibility are authoritative. Never present an ID in a template if it is not enabled and verified at the time of shipping.

### 6.2 What gets saved

Save:
- Workflow schema version.
- Workflow name/description and revision.
- Node IDs, stable node types, node versions and canvas positions.
- Edges with explicit source/target port IDs.
- Model IDs and model-specific user values.
- Node settings and relevant UI presentation metadata.
- Viewport position/zoom.
- Optional input-slot metadata such as “Image input” or “Mesh input”.

Do not save:
- Model checkpoint weights or binaries.
- Raw image/mesh bytes, base64 payloads or browser Blob URLs.
- Local filesystem paths or user-controlled storage paths.
- API keys, tokens, cookies, secrets or credentials.
- Runtime worker/queue/GPU objects.
- Live React Flow selection, dragging, hover, error or progress state.
- Volatile job/operation IDs as if they were reusable asset IDs.

### 6.3 Input binding and reusable templates

Support two distinct concepts:

1. **Saved workflow template:** graph topology and node parameters; input nodes expose required slots. When the template is loaded, the user binds a fresh image/mesh or selects a valid asset.
2. **Workspace-bound workflow:** may retain a stable workspace asset reference for convenience, but the backend validates that the asset still exists and belongs to the intended workspace at execution.

Exported templates must not silently depend on an inaccessible workspace asset. Clearly mark required unbound inputs after import. If a portable export strips workspace-specific references, importing it must show the binding slots that need user input.

File upload IDs and workspace asset IDs are not interchangeable. Resolve them using the existing upload/asset service and store the canonical reference appropriate to the lifecycle.

### 6.4 Persistence authority and revisions

- Store saved workflow definitions and revisions in SQLite; do not treat localStorage or a JSON file in the workspace folder as the authority.
- JSON import/export is a portable interchange/backup format.
- Use optimistic revision/version checks to prevent silent overwrites from two tabs or stale edits.
- Keep workflow definition, workflow run, node run attempt, scheduler job, operation, and asset identities distinct.
- A workflow definition can be edited while an earlier run is executing; that run must use an immutable execution snapshot.
- Deleting a workflow definition must not delete generated workspace assets or historical operations by accident.

### 6.5 Compatibility and migration

- Include \`schema_version\` and per-node \`node_version\`.
- Reject unsupported future schema versions with a clear message.
- Provide explicit migrations for known older schema versions; never silently reinterpret parameters.
- Preserve unknown non-executable presentation metadata only if safe and bounded; unknown executable nodes must fail closed.
- Keep JSON size, number of nodes, edges and nested parameter size under configured limits.

---

## 7. Graph Validation and Execution Semantics

### 7.1 Validation must happen twice

**Frontend validation** provides instant feedback while connecting nodes.

**Backend validation** is authoritative before save/import/run and must independently verify the entire graph and the user's permissions.

Validation includes:
- Supported workflow schema version.
- Node type and node version allowlist.
- Unique node and edge IDs.
- Source and target nodes/ports exist.
- Port type compatibility.
- Required/optional inputs and cardinality.
- No duplicate connections where not supported.
- No self-edge or graph cycle.
- Required input slots are bound before execution.
- Model ID exists, is enabled, ready and supports this feature/input/output.
- Model parameter values match the current schema/ranges.
- Asset IDs belong to the authorized workspace and are available/retained.
- Output type is actually produced and can be persisted.
- Maximum graph complexity and payload bounds.
- No filesystem path, code, URL or executor injection.
- No stale workflow revision / invalid run state.

Return node/port-specific diagnostics so the user can locate an error on the graph.

### 7.2 DAG execution engine

V1 execution is a directed acyclic graph.

Use Python's built-in \`graphlib.TopologicalSorter\` to validate cycles and derive ready nodes/topological order. It has been available since Python 3.9, so it fits the project's Python 3.10 baseline without a new dependency.

Start with **sequential node execution** to preserve predictable GPU/VRAM use and make failure/cancellation behavior easy to reason about. Independent branch parallelism may be added only after the existing scheduler/resource planner can safely account for aggregate GPU and worker demand. A graph library's ability to return several ready nodes does not mean ForMesh3D should immediately execute all of them concurrently.

### 7.3 Executor boundary

- Workflow executor resolves a ready registered node, its validated inputs and immutable settings snapshot.
- It invokes a known internal application service/use case, which uses the existing scheduler and operation path.
- It does not instantiate model adapters directly.
- It does not call its own public HTTP endpoint through loopback HTTP.
- It does not create a separate model pool, worker pool, GPU allocator or queue.
- Existing public endpoints remain valid and continue to work.
- Where current route handlers contain application logic, Phase 2 may extract the minimal reusable service function. Existing endpoint handlers must call that same service so behavior and contracts stay aligned.
- Pass references/metadata for persisted artifacts between nodes, not large tensors, in-memory Python objects or unbounded payload copies.
- Do not accept browser-supplied raw paths. Resolve files/assets through existing authenticated backend helpers.

### 7.4 Scheduler and resource ownership

The existing scheduler/resource planner remains the only owner of:
- model worker assignment and worker lifecycle;
- GPU/device placement;
- VRAM/resource requirements;
- model loading/unloading;
- job queueing and cancellation;
- worker execution and real job progress.

Workflow orchestration determines dependency order and which node is eligible. It does not override scheduler decisions. If a node cannot be scheduled, the workflow reports a handled resource/readiness failure rather than silently choosing CPU or bypassing resource checks.

### 7.5 Node data handoff

A successful node returns a typed, stable reference to the persisted result:
- workspace asset ID for an asset;
- file/upload reference only when the existing downstream endpoint requires it and its lifecycle is valid;
- operation ID for lineage/status lookup;
- scheduler Job ID for job progress/status.

The workflow runner validates and resolves these references before passing them to the next node. Never infer an asset from a Job ID or an operation from a similarly named ID.

### 7.6 Reuse, cache and partial execution

Useful V1 behavior:
- If an unchanged node and all its input references/parameters/model version match an earlier successful run and its persisted output still exists and validates, the executor may reuse that output.
- A changed downstream node should not force regeneration of all unchanged upstream nodes.
- A changed upstream node invalidates the affected descendants.
- A changed model ID, model parameter, node version, input asset hash, or relevant capability invalidates the cached node result.
- Failed, cancelled, interrupted or persistence-failed outputs are not cache hits.
- Cache only operations proven safe and idempotent; default every node to non-cacheable until verified.
- Store a cache/signature decision and the reused artifact lineage so the UI can explain “reused” vs “executed”.
- Never use volatile local paths or a filename alone as an input fingerprint.

### 7.7 Failure, retry and cancellation

Default V1 policy: fail fast on a failed node.

- A failed node prevents its dependent descendants from starting.
- Independent branches may be marked blocked/skipped with an explicit reason; do not mislabel them completed.
- Successfully completed earlier nodes and their persisted assets remain available in the workspace.
- Retry creates a new child operation/attempt with traceable lineage; terminal operation states are not reverted to processing.
- Cancellation prevents new nodes from dispatching and requests cancellation of the active scheduler job using the existing cancellation path.
- Cancellation is cooperative where the worker/tool only supports cooperative cancellation; report actual final state.
- A workflow definition update does not mutate an in-flight execution snapshot.
- A failed persistence step is not reported as a successful saved asset merely because model inference finished.

### 7.8 Explicit state machines

**Workflow run states**
\`draft → validating → queued → running → completed | failed | cancellation_requested → cancelled\`

Define allowed transitions, guards, and terminal states in code. If the final persistence check is a separate state/dimension, do not overload execution status.

**Node run states**
\`pending → ready → queued → running → succeeded | failed | skipped | blocked | cancellation_requested → cancelled\`

**Existing job and operation states**
Retain the established scheduler job and operation lifecycles. Do not merge:
- workflow_run_id
- node_run_id / node_attempt_id
- operation_id
- job_id
- asset_id
- file/upload ID

Document how each state maps to its canonical scheduler/operation state and how recovery works after process restart.

---

## 8. Backend Services, Persistence and Endpoint Plan

Phase 2 builds these services and endpoints independently from the frontend. Phase 3 connects the graph UI to them.

### 8.1 Proposed isolated service boundaries

Names are conceptual; align them with existing module conventions during the Phase 2 code audit.

- **WorkflowDefinitionService:** create/read/update/delete workflow definitions, revision checks, import/export serialization.
- **NodeRegistryService:** serve the allowlisted node catalogue and current availability/capability metadata.
- **WorkflowValidationService:** schema validation, typed port compatibility, cycle detection, asset/model checks, useful diagnostics.
- **WorkflowExecutionService:** create immutable run snapshot, execute ready nodes, track run and attempts, handle retry/cancel/failure.
- **NodeExecutorRegistry:** maps known node types to approved internal application-service functions.
- **WorkflowPersistenceRepository:** SQLite-backed definitions, revisions, runs and node attempts.
- **WorkflowEvent/Status projection:** expose run/node state via supported status polling or current project event patterns. Do not introduce server WebSocket mesh streaming as a side effect.

Do not create generic infrastructure abstractions until there is a real second consumer. Keep services small and domain-specific.

### 8.2 Candidate API surface

Place workflow routes in a dedicated FastAPI router, proposed prefix \`/api/v1/workflows\`. Exact names, response schemas, permissions and statuses must be finalized against the actual router conventions and generated OpenAPI schema in Phase 2.

| Method | Candidate route | Purpose |
|---|---|---|
| GET | \`/api/v1/workflows/catalog\` | Sanitized node types, port schemas, categories, capability/readiness information. |
| GET | \`/api/v1/workflows\` | List saved workflow definitions available in the current self-hosted scope. |
| POST | \`/api/v1/workflows\` | Create a saved workflow from validated JSON. |
| GET | \`/api/v1/workflows/{workflow_id}\` | Fetch a workflow and current revision. |
| PUT/PATCH | \`/api/v1/workflows/{workflow_id}\` | Update with optimistic revision check. |
| DELETE | \`/api/v1/workflows/{workflow_id}\` | Delete definition only; preserve runs/assets by default. |
| POST | \`/api/v1/workflows/validate\` | Validate a graph without executing it. |
| POST | \`/api/v1/workflows/{workflow_id}/runs\` | Create an immutable run snapshot and queue execution. |
| GET | \`/api/v1/workflows/runs/{run_id}\` | Read workflow run and node-attempt statuses. |
| POST | \`/api/v1/workflows/runs/{run_id}/cancel\` | Cancel active run safely. |
| POST | \`/api/v1/workflows/runs/{run_id}/nodes/{node_id}/retry\` | Retry a failed node/descendants when inputs and policy allow. |
| GET | \`/api/v1/workflows/runs\` | Optional paginated history, if useful and consistent with project patterns. |

A workflow endpoint is not a second implementation of generation/retopology/texture. It accepts a graph definition and orchestrates existing use cases.

### 8.3 Proposed persistence entities

Perform a schema/migration audit before deciding whether new tables or existing tables can safely support workflow metadata.

Likely logical records:

- **WorkflowDefinition:** workflow ID, name, description, schema version, current revision, serialized validated graph, created/updated timestamps, archive/deleted status if needed.
- **WorkflowRevision** (optional if immutable snapshots or revision JSON is stored with definition): workflow ID, revision, JSON snapshot, hash, created timestamp.
- **WorkflowRun:** run ID, workflow ID/revision, workspace ID, immutable graph snapshot, execution status, timestamps, aggregate progress/status summary, cancellation state, idempotency key.
- **WorkflowNodeRun / NodeAttempt:** node-run ID, run ID, node ID, attempt number, resolved inputs, effective settings snapshot, node state, linked operation ID/job ID/output asset references, start/completion times, error details, cache/reuse signature.

Use foreign-key/relationship rules and indexes appropriate to run listing, node status and workspace history. SQLite remains authoritative. Migrations must be safe for existing databases and have a rollback/recovery plan.

Do not store the only copy of a workflow's definition in filesystem metadata. Do not mutate existing asset, job or operation schemas casually; link to them with stable IDs and reuse their authoritative records.

### 8.4 Existing operation and asset lineage

For each node execution:
- create or link an existing operation using the current operation lifecycle;
- record the parent/input asset reference and settings snapshot;
- schedule the existing worker job;
- persist output through existing workspace asset persistence;
- record the resulting asset ID and operation/job IDs on the node attempt;
- only make the asset available as a downstream node input after the backend verifies its persistence state and file record.

Use existing output routes and asset loaders for previews. Do not create duplicate asset tables, storage roots, mesh export actions or alternate workspace asset selection state.

### 8.5 Authentication and access checks

- Reuse the configured API authentication/key dependency and current local/self-hosted trust model.
- Validate every workspace and asset reference against the authoritative SQLite record before file access.
- Verify an asset belongs to the requested workspace and is in a usable persisted state.
- Validate access to workflow definitions/runs in the current deployment scope.
- Apply request size and graph complexity limits.
- Do not disclose filesystem paths, secrets or internal stack traces.
- Reject traversal, arbitrary path and URL-based file references.
- Do not assume local UI visibility is authorization.

---

## 9. AI-Assisted Workflow Drafting

AI assistance is a useful feature but it must use the same graph editor and the same registered-node system. It is not a separate mode or a separate execution engine.

Possible user request:

> “Make a game-ready asset from this image. Generate the mesh, retopologize it, create UVs and apply a PBR texture.”

AI workflow drafting can:
1. interpret the user's target and constraints;
2. inspect the approved node catalogue and available compatible models;
3. propose a graph using only registered node types;
4. fill only parameters supported by the selected nodes;
5. show the proposed graph on the same canvas;
6. run backend validation and surface incompatible/missing inputs;
7. let the user edit and explicitly approve the graph;
8. execute only after the user presses Run.

Safety and correctness:
- AI produces structured workflow JSON, not Python/shell code or dynamic executor definitions.
- Backend validates every node, edge, model and parameter.
- AI cannot enable a disabled/unstable model or bypass readiness checks.
- AI must not claim that unsupported capabilities (for example, text-to-3D) exist.
- AI-generated graph is a draft until user approval.
- No automatic execution from a natural-language prompt in V1.
- If no compatible graph exists, explain what is unsupported instead of inventing a node.

Target this after the manual node catalog and manual graph execution are reliable. The graph and backend validation remain authoritative.

---

## 10. Useful Built-In Templates

Templates should be ordinary saved graphs that users can edit—not hidden pipeline modes.

Initial candidate templates:
1. **Image → 3D Mesh:** image input plus one compatible image-to-3D node.
2. **Mesh Cleanup:** mesh input → retopology.
3. **Mesh → UV:** mesh input → UV unwrap.
4. **Mesh → Texture:** mesh input + any required image/prompt input → a compatible texture model.
5. **Character Preparation:** mesh input → compatible auto-rig node.
6. **Custom Blank Graph:** an empty canvas.

Only include a template if each edge, model choice, input contract, persistence behavior and output type has been verified. A template is a convenience, not proof that a model is ready on the user's machine. Do not hardcode a disabled model into a standard template.

---

## 11. Execution Status, Logs and UX Feedback

- Display real status from the workflow run and underlying scheduler job/operation.
- Show which node is pending, ready, queued, running, succeeded, failed, blocked, skipped, reused or cancelled.
- Show node progress only when the underlying operation exposes trustworthy progress. Do not fabricate per-node percentages.
- Provide a compact workflow-level summary based on real node states.
- Show node-level error summaries with the node selected/focused.
- Keep full diagnostic details in backend logs.
- Preserve workflow_run_id, node_attempt_id, operation_id, job_id and asset_id in logs and tracing metadata without confusing their meaning.
- Use existing polling/SSE or other established status mechanisms; do not add a second high-frequency telemetry poller.
- Progress UI must handle stale responses, reconnect, refresh, cancellation races and page reload.
- A page reload must recover a saved graph and active run state from the backend, not rely only on stale React state.

---

## 12. Four-Phase Delivery Plan

Each phase is a separate implementation milestone. Keep phase boundaries clear; do not silently skip backend contracts or combine all four into one large implementation.

### Phase 1 — Node Graph Page Skeleton and Complete UI/UX Definition

**Goal:** Build the single graph page skeleton and finish the visual/interaction design. The graph should be explorable and usable as an editor shell, without pretending backend execution is connected.

Scope:
- Inspect current workspace route/shell, app routing, shared UI components, icon system, CSS tokens, and responsive conventions.
- Use the already installed \`@xyflow/react@12.12.0\`; do not modify \`package.json\` or \`bun.lock\`.
- Add one node graph page/route and integrate it using the existing workspace shell/navigation conventions.
- Build the top workflow toolbar, searchable left node palette, central graph canvas, right inspector and bottom execution/validation drawer.
- Build reusable visual node components and typed handles for the planned initial node families.
- Define node category names, labels, short descriptions, icons, socket labels and visual state styles.
- Define the UX for model selection and parameter inspection using existing manifest-driven UI patterns (reuse the existing ModelAdvancedParams capability where practical; do not fork a second hardcoded model-settings system).
- Define empty, incomplete, invalid, selected, dirty, saved, unavailable, loading, running, failed and cancelled visual states.
- Support local graph editing interactions: add, move, connect, disconnect, select, delete, duplicate, fit view, minimap, notes/comments if included.
- Make editor state serializable to the agreed client-side workflow shape as a UI contract, but do not claim it is persisted remotely until Phase 2/3.
- Use static/dev-only catalogue metadata in the page only as temporary UI fixtures; keep it clearly separated so Phase 3 can replace it with the backend catalogue.
- Keep run/save/load/import/export actions disabled or clearly marked as not yet connected; no fake API success, fake progress or simulated completed jobs.
- Define the node library and settings coverage across all agreed node families before treating the UI as complete.
- Verify keyboard accessibility, focus, touch interaction, small viewport behavior and reduced motion.

Out of scope:
- New backend workflow services or workflow endpoints.
- Workflow database migration.
- Real scheduler execution.
- New model adapters or changes to existing adapters/pipelines.
- React Flow upgrade or any dependency addition.

Phase 1 acceptance:
- The page opens from the correct workspace navigation location and uses existing shell/design primitives.
- Users can construct/edit a local graph, connect compatible visual ports, inspect node configuration UI, and understand validation feedback.
- The node palette and inspector have a clearly defined path to be driven by Phase 2's backend catalogue.
- No existing workspace state, Generate UI, model config, export UX or telemetry behavior is regressed.
- No misleading functional claims: server actions are not shown as completed before a backend exists.
- \`bun run tsc --noEmit\` and relevant \`bun test\`/frontend tests pass; follow the current mistake-log constraints on repeated dev/build runs.

### Phase 2 — Isolated Workflow Services, Data Contracts and Endpoints

**Goal:** Build a backend workflow subsystem that can be tested through API/service tests independently of the Phase 1 frontend. Do not wire the frontend to it yet.

Scope:
- Audit current routes, request Pydantic models, API dependencies, scheduler queue, operation creation, model registry and database persistence.
- Define the canonical workflow JSON/Pydantic schema and versioning/normalization rules.
- Define the backend node registry and typed input/output port contracts.
- Build server-side node catalogue discovery from actual model manifest, ModelFactory, tool capabilities and readiness.
- Implement workflow validation including unknown node, invalid model, incompatible ports, required inputs, invalid params, workspace asset checks, limits and cycle detection.
- Use built-in \`graphlib.TopologicalSorter\` for DAG ordering/cycle detection; do not add a DAG runtime dependency.
- Add SQLite persistence/repository and safe, reversible migrations for workflow definitions, immutable revisions, runs and node attempts as approved by schema audit.
- Implement save/list/get/update/delete, import/export normalization and optimistic revision checks.
- Implement workflow run creation, immutable snapshot, sequential node dispatch, node attempt records, output handoff, fail-fast, cancel and retry policy.
- Reuse existing application use cases and scheduler methods. If route handlers currently own orchestration logic, extract only the minimal reusable service boundary; retain the original public endpoint behavior.
- Keep the current scheduler as sole owner of GPU/VRAM/worker placement.
- Add isolated workflow API routes, authentication and backend-side validation.
- Expose real run/node state, logs and linked canonical IDs.
- Add contract, migration, schema validation and isolated service tests.
- Check single-worker and multi-worker deployment implications and run recovery.

Out of scope:
- Frontend-to-workflow API wiring.
- Changing existing tool endpoint contracts without a proven need and explicit compatibility plan.
- New GPU scheduler, worker pool, queue framework or arbitrary custom-node execution.
- Unverified parallel execution of GPU-heavy nodes.

Phase 2 acceptance:
- Workflow CRUD/import/export and validation work through API/service tests without the graph UI.
- Valid graphs are stored with correct revision/snapshot; malformed or unauthorized graphs are rejected.
- A simple supported workflow can execute sequentially via existing scheduler-backed services and persists each result to the existing workspace.
- Node attempts link to the correct operation/job/asset IDs.
- Cancellation, failure, retry, restart recovery and idempotency have explicit behavior and tests.
- Existing Generate/Texture/Retopology/UV/Segmentation/Rigging/Motion endpoints remain compatible.
- OpenAPI accurately describes the new routes.

### Phase 3 — Full Frontend/Backend Wiring and End-to-End Workflows

**Goal:** Connect the Phase 1 node editor to Phase 2 services and make real reusable node workflows work end to end.

Scope:
- Replace Phase 1 static node catalogue with the backend node catalogue.
- Load, save, Save As, list, rename, revision-check, import and export saved workflows.
- Convert React Flow graph state to/from canonical workflow JSON.
- Connect frontend validation to backend validation; map diagnostics to exact nodes/ports.
- Connect node inspector values to the model catalogue and parameter metadata.
- Add required input binding for workspace image/mesh assets.
- Wire Run, Cancel, Retry and run history/status.
- Connect live node status, logs and actual progress to node/edge/bottom-drawer states using existing supported status mechanisms.
- Ensure refreshing/reopening the page restores the saved graph and recovers active run status.
- Implement output/result references and allow downstream nodes to use validated persisted asset references.
- Add and test initial workflow templates only after each exact chain has been verified.
- Implement safe partial execution/reuse for nodes proven deterministic and cacheable.
- Add AI graph drafting as a controlled proposal feature only after the manual graph path is reliable; require validation and explicit user Run.
- Add end-to-end tests for supported workflows, save/reload/import/export and failure handling.

Suggested first end-to-end workflows:
1. Image Input → Image-to-3D.
2. Mesh Input → Retopology.
3. Mesh Input → UV Unwrap.
4. Mesh Input + supported reference input → Texture/PBR.
5. Image Input → Image-to-3D → one supported post-generation operation (only after its data contract is proven).

Phase 3 acceptance:
- The user creates a graph, saves it, reloads it, imports/exports JSON and runs it.
- Every displayed node uses the server registry and model settings.
- Backend validation blocks invalid graphs even if frontend validation is bypassed.
- Run status and outputs remain correct across page reload.
- Results are visible as existing workspace assets with correct source/operation lineage.
- Scheduler GPU/VRAM ownership and existing tool behavior remain intact.
- No new duplicate generation/tool UI or export/download path is introduced.

### Phase 4 — Extended Stabilization, Bug Fixes, Logic Fixes and Implication Audits

**Goal:** A long-running hardening phase, not a cosmetic finish. Find and fix real defects in graph logic, execution semantics, persistence, UI synchronization, scheduler behavior, compatibility and edge cases. Maintain a written impact/implication statement for every meaningful fix.

Scope:
- Fix bugs uncovered by actual workflow usage and tests.
- Audit graph validation vs backend execution for discrepancies.
- Audit node type/port compatibility and stale model parameter schemas.
- Fix workflow serialization, revision conflict, import/export and schema migration defects.
- Fix execution state machine gaps, orphaned node attempts, duplicate submissions, race conditions, stale status, lost cancellation and retry inconsistencies.
- Fix workspace/asset identity, wrong parent lineage, persistence errors and broken downstream handoff.
- Audit cache correctness, partial execution invalidation and stale artifact reuse.
- Audit scheduler job deduplication interactions with workflow_run_id/node_attempt_id; avoid cross-node/cross-run accidental job reuse.
- Audit multi-worker behavior, restart recovery, queue saturation and concurrent runs.
- Audit VRAM pressure, model unload/reload, resource scheduling and cancellation while a GPU node is active.
- Audit errors, timeout behavior, idempotency, request limits and API security.
- Fix graph UI performance issues, unnecessary React Flow re-renders, large graph responsiveness, memory/listener leaks and stale component state.
- Fix accessibility, keyboard focus, narrow viewport, reduced motion, unsaved changes and active-run navigation.
- Verify run histories and logs remain useful without adding another telemetry or event-stream subsystem.
- Add regression fixtures for bugs and all supported node contracts.
- Revisit AI drafts and template quality against real model readiness/capabilities.
- Update task documentation, owning architecture/API/design docs and changelog only when the implementation actually ships; keep docs aligned with verified behavior.

**Mandatory implication statement for each meaningful change:**
1. Problem/symptom and reproduction.
2. Root cause and evidence.
3. Exact component/layer affected.
4. Alternatives considered and why the selected fix is least risky.
5. Frontend impact.
6. API/service/scheduler/worker impact.
7. SQLite/schema/migration/persistence impact.
8. Workspace assets and operation lineage impact.
9. Model capability and GPU/VRAM/resource impact.
10. Security, concurrency and backward-compatibility impact.
11. Tests run and observed result.
12. Remaining risk or explicit reason no additional impact exists.

Phase 4 acceptance:
- All reproducible high/critical defects discovered in the supported workflow scope are fixed or explicitly tracked with a reason.
- Graph and run state machines have tested transitions for success/failure/cancel/retry/restart.
- Repeated clicks, duplicate requests, stale revisions and concurrent runs do not corrupt workflow or asset state.
- No invalid or unauthorized asset path can be executed through workflow JSON.
- Partial reuse never substitutes stale or missing outputs.
- GPU and worker resource decisions still belong to the current scheduler.
- Existing independent tool workflows remain regression-tested.
- Documentation and test claims match the actual deployed implementation.

---

## 13. Testing and Verification Matrix

| Area | Required cases |
|---|---|
| JSON schema | Valid v1 graph, missing fields, wrong types, oversized payload, unsupported future version, node migration. |
| Node registry | Known node, unknown node, disabled node, unavailable checkpoint, incompatible model capability, stale model parameter. |
| Ports and graph | Compatible connection, incompatible type, bad handle, missing input, duplicate connection, multi-input cardinality, self-edge, directed cycle, disconnected valid/invalid subgraph. |
| Execution order | Linear chain, two independent branches, join with all prerequisites, failed predecessor, blocked descendants. |
| Model parameters | Defaults, explicit override, invalid ranges, missing required value, model changed after graph save. |
| Scheduler | Existing scheduler queue path, model selection, worker failure, no suitable worker, resource denial, cancellation during active job, resource release. |
| Persistence | Save, revision conflict, reload, export/import, process restart, migration, deleted definition with retained assets. |
| Asset lineage | Input upload ID resolution, workspace asset ID, output asset ID, source asset, parent operation, missing file, wrong workspace, persistence failure. |
| Retry/cache | Retry after failure, retry after cancellation, downstream-only change, upstream change, model parameter change, stale/missing cached artifact. |
| Concurrency | Rapid double-run, duplicate idempotency key, two tabs editing, two runs on same workflow, two workflows competing for GPU. |
| UI | Add/connect/delete node, inspector state, invalid edge feedback, unsaved changes, refresh/reopen, keyboard, touch, reduced motion, large graph. |
| API/security | Auth, workspace access, path traversal, arbitrary URL/code, unknown executor, request size, graph limits, sanitized errors. |
| Regression | Existing Generate, Texture, Retopology, UV, Segmentation, Rigging, Motion, jobs, assets, export and workspace reopen. |
| Deployment | Single-worker and multi-worker topology, API restart, worker restart, SQLite migration/rollback. |

### Verification rules

- Follow \`AGENTS.md\`, \`CONTRIBUTING.md\`, the current \`Docs/MISTAKES.md\`, and the relevant CI workflow.
- Use the smallest focused tests first, then applicable project CI.
- Do not claim CPU tests prove GPU inference/model quality.
- Record actual device/VRAM, driver, CUDA, PyTorch, checkpoint/source revision and effective parameters for model validation.
- Use current TypeScript/test commands and existing CI. Respect the project ban against repeatedly running \`bun run dev\` or \`bun run build\` as routine checks.
- For API changes, inspect router registration and generated OpenAPI.
- For workspace changes, validate SQLite records, files, relative paths, asset lineage and reload behavior—not only the immediate HTTP response.
- Report exactly which checks ran; do not claim tests that were not executed.

---

## 14. Performance, Reliability and Security Requirements

### Performance
- Keep React Flow custom node components, callbacks and node-type definitions stable/memoized to avoid full-graph rerenders.
- Subscribe UI components to narrow state slices; do not put per-frame/per-drag state into broad workspace contexts.
- Bound graph size and request size.
- Avoid re-serializing large embedded assets on every canvas change.
- Pass durable asset references between backend nodes instead of copying large mesh/texture buffers between service layers.
- Start sequential for GPU-heavy work; add concurrency only when resource planning safely supports it.
- Use cache only when the output hash, node type/version, model identity/version, effective settings and input asset hashes match.

### Reliability
- Persist run/node attempt state so the UI can recover after refresh and the backend can recover after restart.
- Keep run submission idempotent.
- Use explicit timeout, cancellation and terminal states.
- Preserve completed node outputs when later nodes fail.
- Distinguish model inference success from output persistence success.
- Keep run snapshots immutable even when the workflow graph is edited later.

### Security
- Do not execute arbitrary custom code from JSON.
- Never trust the graph canvas as a validation/security boundary.
- Validate every workspace and asset reference on the backend.
- Block raw local paths, arbitrary URL fetch, path traversal, file injection and command execution.
- Enforce authentication and existing permission checks.
- Cap graph complexity, JSON size, parameter nesting and logs.
- Sanitize user-facing errors and protect credentials.
- Keep workflow imports data-only and validate them before persistence/execution.

---

## 15. Licensing and Dependency Decisions

### React Flow

- Reuse the repo's existing \`@xyflow/react@12.12.0\` dependency and lockfile pin.
- React Flow is MIT licensed and supplies the interactive graph primitives, custom node/edge support, handles, zoom/pan, controls, minimap and connection validation.
- Use APIs compatible with the installed version. Do not upgrade to a newer major version just because upstream has a newer release.
- No package manifest or lockfile modification is included in this task.

### ComfyUI

- Use ComfyUI as a product/UX and behavior reference: graph-based AI workflow editing, custom node patterns, JSON workflow save/load and partial re-execution concepts.
- Do not copy or embed ComfyUI source code, port its GPL-3.0 implementation into ForMesh3D, or make ForMesh3D a ComfyUI fork. Implement the ForMesh3D-specific engine independently using its own existing services and scheduler.
- If future work proposes code reuse or direct integration, perform a separate licence and architecture review first.

### Python graph execution

- Use Python standard-library \`graphlib.TopologicalSorter\` for V1 DAG order and cycle detection; it has no external runtime dependency.
- Do not add Prefect, Dagster, Celery, NetworkX, or another orchestration framework for this initial use case. Reassess only if measured requirements exceed the standard-library + existing scheduler design.

---

## 16. Explicit Non-Goals and Guardrails

- Do not replace or rewrite the existing ForMesh3D generation pipeline.
- Do not bypass ModelFactory, adapters, existing request validation, scheduler/worker dispatch, or workspace persistence.
- Do not add a second queue, GPU resource planner, model worker pool or scheduler.
- Do not create Simple Mode and Advanced Mode; there is only one node graph.
- Do not create a duplicate Generate/Texture/Retopology/UV/Segmentation/Rigging experience outside the node graph as part of this task.
- Do not add a second export/download entry. The established Mesh Viewer bottom-dock Export UX remains authoritative.
- Do not allow arbitrary Python, shell, URL, local path or dynamic executor nodes.
- Do not support executable graph cycles/loops/conditionals in V1.
- Do not show disabled/unstable/not-ready models as runnable.
- Do not store model binaries, raw uploaded assets or secrets inside JSON workflows.
- Do not make browser local state or filesystem metadata the authority for workflow/run/asset state.
- Do not add a new graph/DAG/dependency package while the existing dependency and Python stdlib solve the requirement.
- Do not silently change existing public endpoint contracts.
- Do not assume every tool output is a mesh or that every processing order is valid.
- Do not claim AI-generated graph drafts are correct until the backend has validated them.
- Do not start Unity/Blender DCC Bridge implementation in this task; preserve it as a later integration opportunity.

---

## 17. Open Design Decisions to Resolve During the Relevant Phase

These are implementation decisions, not blockers to the overall plan. Resolve them with code evidence and document the chosen result.

1. Workflow definitions are local/self-hosted and workspace-scoped, globally scoped, or both? Prefer the smallest access model consistent with the current single-owner product.
2. Whether revisions need a separate table or can be stored as immutable JSON snapshots on the definition/run records.
3. Whether an input node binds only at run time or can optionally store a workspace asset binding.
4. Exact output type for texture maps, UV data, segmented parts and rigged assets based on actual persisted API outputs.
5. Which existing operations can be safely idempotent/cacheable and what input hash is authoritative.
6. Which status delivery mechanism fits current API patterns without adding server WebSocket mesh streaming or another telemetry poller.
7. Whether the first template set should be limited to 2–3 proven linear workflows to avoid promising unsupported combinations.
8. Whether AI graph drafting is included in the first wired release or held until after manual workflow execution is stable.

Record binding architectural choices in the appropriate ADR/decision document during implementation, not by expanding this task file into historical project memory.

---

## 18. Definition of Done for the Full Feature

The feature is complete only when all four phases have been implemented and verified, not merely when the canvas renders.

- [ ] One integrated ComfyUI-style node graph page exists in ForMesh3D.
- [ ] User can add and connect registered nodes with typed handles.
- [ ] User can configure model IDs and supported model-specific settings in each model node.
- [ ] Model availability and parameter values are sourced from backend registry/manifest, not hardcoded lists.
- [ ] Graph validation catches invalid nodes, ports, inputs, models, settings, assets and cycles on the backend.
- [ ] Workflow definitions can be saved, listed, loaded, revised, imported and exported as versioned JSON.
- [ ] Workflow JSON contains node topology, node versions, model IDs, user parameters and canvas layout without embedding private/local runtime data.
- [ ] A user can bind a fresh image or mesh to a saved reusable workflow.
- [ ] Workflow execution runs through existing scheduler, adapters, jobs, operations and workspace persistence.
- [ ] Each node's output becomes a validated downstream input via stable asset/file references.
- [ ] Job IDs, operation IDs, asset IDs, workflow IDs and node-run IDs remain distinct.
- [ ] Run/node state, real progress, logs, retry and cancel behavior are reliable across refresh/restart.
- [ ] Partial re-execution reuses only verified, matching persisted outputs.
- [ ] AI can optionally propose a graph using allowlisted node types; no unvalidated graph is auto-executed.
- [ ] Existing individual tools and workspace operations continue working independently.
- [ ] No unapproved dependency additions/upgrades, duplicate export UX, arbitrary-code execution or parallel GPU scheduler exists.
- [ ] Security, performance, concurrency, accessibility, regression and multi-worker tests pass.
- [ ] Project docs are updated to describe actual shipped behavior and all remaining limitations are explicit.

**Final product principle:** The user designs the graph; ForMesh3D validates the graph; the workflow engine orders the work; the existing scheduler owns resources and execution; existing adapters perform the model operations; SQLite and workspace storage own durable records and outputs.
# Active Architecture Decisions

> **Purpose:** Records active Architectural Decision Records (ADRs) and binding system contracts.  
> **Contents:** Active ADRs (`ADR-xxx`), rationale, boundaries, and decision rules; temporary tasks belong in `Docs/TASKS.md` and shipped logs in `Docs/CHANGELOG.md`.

## ADR-RIG-001 — Browser-only Rig Mode with CPU basic weights (active)
Frontend-only bone editor in `stores/useRigStore.ts` + `features/workspace/Viewport/RigPanel.tsx`; skin binding runs in `features/workspace/rig/skinWeights.ts` (main thread under 15k vertices, Web Worker above) with at most four normalized influences. No backend endpoint, persisted mesh mutation, GPU model, or new runtime dependency. GLB export stays in the Mesh Viewer Export modal; animated GLB export stays in the Animation workflow.

## ADR-RIG-002 — CC0 Quaternius UAL bundled retarget (active)
`public/animations/UAL1_Standard.glb` (43 clips, 65 joints, CC0) is a static asset loaded once by `features/workspace/rig/bundledLibrary.ts`. `features/workspace/rig/retarget.ts` maps Godot humanoid roles to UAL joint names and uses three.js `SkeletonUtils.retargetClip` to copy world orientation onto world-aligned user bones; v1 emits no hip translation track (fully in place). The EARLY GATE passed (`Docs/TASKS.md` §9.5), so Guardrail 12 was not applied. Live move/rename mirroring and hip-height root motion remain backlog.

## ADR-CFG-001 — Unified per-model YAML parameter schema (active)
Each model in `backend/config/models.yaml` references one isolated `backend/config/models/<model_id>.yaml` file containing a single `parameters` section (with runtime contract and UI widget/visibility metadata co-located). `default_parameters` and `capabilities.parameter_ui` are generated strictly at runtime from that YAML, never maintained separately in `models.yaml`, Python, or TypeScript (`workflowCore.ts` static fallback holds zero parameter defaults). Backend routers, workflow validation, and scheduler workers validate inputs against the same YAML schema, while `backend/adapters/<model>/` conditionally forwards only schema-validated optional upstream keys (preserving upstream defaults when omitted).


## ADR-MCP-001 — Optional Python FastMCP integration (active)

The MCP service runs in the existing Python 3.10 environment and Docker container as a separately supervised process launched by `scripts/start.sh`; FastAPI workers do not mount it. FastMCP 3.4.13 provides Streamable HTTP on the separate listener (default port 8765). `FORMESH_MCP_ENABLED=false` is an access lock: the process may remain supervised while `/mcp` returns 404. The header MCP card generates or rotates one personal Bearer token in the root `.env`; the verifier re-reads the atomically replaced file on each authentication attempt, so rotation takes effect without restart. Status APIs never return the secret. No OAuth, user system, scopes, RBAC, or token database is introduced by design. The MCP server calls only reviewed FastAPI routes and does not own inference, GPU scheduling, SQLite, or workspace storage. The current allowlist has 30 tools (29 canonical tools plus the deprecated upload alias), including remote scheduler resource discovery, seven asynchronous workflow composite tools, and direct motion submission. Asset downloads return the existing backend route for every file size; the local bridge streams to disk over same-origin HTTPS in 8 MiB chunks, while small thumbnails remain Base64. The existing download route has no per-download ticket or MCP bearer check and must stay behind a trusted HTTPS reverse proxy. Uploads continue to use the one-time HTTPS ticket and stream in 8 MiB chunks. Independent read-only calls may run in parallel; dependent mutations remain sequential. The scheduler remains authoritative for VRAM admission, multi-GPU placement, and offload.

## ADR-WFE-001 — Workflow Editor Adaptive Polling & Progress Visualization (active)

The Node Workflow Editor polls `/api/v1/workflows/runs/{run_id}` with adaptive cadence: 1.5s initial interval, backoff to 5s after 120s of active polling; pauses when tab hidden (`document.hidden`), resumes immediately on visibility restore. Progress bar renders at bottom of workflow panel: gold for running/completed, red for failed, gray for cancelled; fills based on completed/total node attempts; shows current executing node label; fades to idle after 2s on terminal state. Terminal states (completed/failed/cancelled) stop polling entirely. This replaces the previous fixed 1000ms interval.

## ADR-WFE-002 — Connection Validation Caching with Visual Feedback (active)

During connection drag, `isValidConnection` is called per-frame by React Flow. To avoid O(N×M) re-validation per frame, valid/invalid targets are cached per `sourceNodeId:sourceHandle` using `Map` with LRU eviction (max 100 entries). Cache populated on `onConnectStart` (drag start), cleared on `onConnectEnd`, node/edge changes. `WorkflowNodeCard` reads validation state via context: valid targets glow green (`hsl(var(--primary))`), invalid glow red (`hsl(var(--destructive))`), active source port glows yellow; all colors use design tokens.

## ADR-WFE-003 — Auto-Layout with Unpositioned-Node Preservation (active)

Auto-layout button runs Sugiyama-style layered layout: Kahn's topological sort → longest-path layering → centered vertical packing per layer. "Only unpositioned" mode (checkbox in toolbar) repositions only nodes at origin (0,0) or overlapping within 300×150px; manually placed nodes preserved. Layout constants: 340px layer spacing, 180px node spacing, start at (80,120). Fit-view animation (400ms) after layout.

## ADR-WFE-004 — Edge Keyboard Deletion & Selection (active)

Edges selectable via click (`onEdgeClick`); Delete/Backspace removes selected edge; Escape clears edge and node selection; click pane background clears all. No custom edge component needed — uses React Flow default edges with `onEdgeClick`/`onPaneClick` handlers and `connectionLineStyle`.

## ADR-URL-002 — URL Rewrite Guard by Main Nav Context (active)

URL rewrites (tool route + workspace ID) only occur when `mainNav === 'workspace'`. When user runs workflow from workflows/assets/logs panels, URL stays on current route. Implemented in `startTask` and `selectJobToView` via `mainNavRef.current === 'workspace'` guard. Prevents unwanted navigation during cross-panel operations.

## ADR-DEL-001 — Permanent-only deletion, no trash bin (active)

Workspace and derived-asset deletes are permanent: `DELETE /api/v1/system/workspace/{workspace_id}` and `DELETE /api/v1/system/workspace/{workspace_id}/assets/{asset_id}` remove files and SQLite rows in one `ProcessFileLock` transaction, staged under a temp directory that is restored if the DB commit fails. Active jobs, operations, persistence saves, and workflow runs still block the delete (`_assert_workspace_idle`). The trash/restore/purge/empty subsystem is removed; the frontend assets panel drops the deleted asset immediately and the delete dialog has no recovery option. Deleting a workspace supersedes its derived assets; derived-asset deletion keeps shared operation lineage intact.

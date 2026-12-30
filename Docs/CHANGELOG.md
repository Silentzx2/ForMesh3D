# Changelog

## Multi-agent live execution visibility - 2026-12-30

- Added normalized `agent_activity` SSE events from Agno coordinator/member lifecycle and member-tool events without exposing member reasoning.
- Added a workspace activity overlay showing observed agents, live status, task summaries, and active tools alongside workflow-node execution visuals.
- Scoped activity to the active turn and reset it when switching conversations.

## 2026-12-29 — Workflow execution visualization
- Animated the incoming workflow edge for each backend-reported running node and highlighted the active node card.
- Added completed/failed edge and node states, current-node labeling, and latest-attempt status normalization.
- Honored reduced-motion preferences; visual transitions remain driven by real workflow-run polling.

## 2026-12-29 — Agent UX
- Added a status-driven execution timeline for reasoning presence, plan steps, tool calls, background operation/job references, and assistant response state.
- Added a live workflow execution summary to the Agent canvas using persisted node attempt states.
- Improved operation/job artifact and warning presentation plus narrow-width tool disclosure headers.
- Removed the Workspace Assets drawer from Agent chat; the Agent Workspace remains a workflow canvas, not a resource manager.
- Memory UI and memory-management features are explicitly out of scope.

## Agno multi-agent orchestration rebuild - 2026-12-29

- Replaced manual XML/HTTP orchestration (`orchestrator.py`, `inference_client.py`, `prompt_manager.py`) with `agno==3.3.6` (`AgnoAgentRuntime`, `team_factory.py`, `agno_tools.py`, `model_metadata.py`) using `Team(mode=TeamMode.coordinate)` and 4 scoped specialists (`workflow_generation`, `mesh_optimization`, `animation_specialist`, `qa_inspector`), preserving all `/api/v1/agent/*` routes, SQLite tables, and frontend SSE event contracts.
- Expanded `ToolRegistry` & `ToolExecutor` from 10 to 25 server-authorized tools (covering Workflows, LOD, Collision, Bake, Engine Export Inventory/Profiles, Motion, Job/Operation/Workspace inspection, and `?mode=ro` FTS5 `search_knowledge_docs`), enforced `RunPausedEvent` single-use approvals for `cancel_workflow_run`, added per-chunk `max_wall_clock_seconds` / `aclose()` lifecycle cleanup, aligned real-router `list_uploads`/`get_workflow_run` contracts and catalog compaction, documented end-to-end Mermaid flowcharts in `Docs/ARCHITECTURE.md`, and verified offline via `backend/tests/test_agno_*.py`.

## Persistent workspace routing & instant panel switching - 2026-12-29

- Added `app/workspace/layout.tsx` to keep `WorkspaceShell` and the 3D WebGL `<Canvas>` mounted across `/workspace/*` route transitions, and converted `app/workspace/page.tsx` to a server-side `redirect('/workspace/generate')`.
- Updated `navigateToTool`, `navigateToMain`, `setCurrentAsset`, and `OutputsPage` to use `router.push` (with path deduplication) instead of `window.history.replaceState`, enabling browser Back/Forward history across workspace tools and views without remounting `WorkspaceShell` or `MeshViewer`.
- Preserved `workspace_id`, `currentAsset`, `selectedAssetId`, `activeMeshAssetId`, and loaded 3D viewer state when navigating to/from main views (`assets`, `jobs`, `logs`, `workflows`, `agent`) and fixed `isSameTool` so returning from a main view to the prior tool no longer clears workspace context.
- Replaced `dynamic(..., { ssr: false })` imports for the 10 workspace tool panels, `ViewportToolOverlay`, and the 4 `RightPropertyPanel` inspectors with static imports to eliminate lazy-loading flashes on tool/tab switches.
- Added `experimental.optimizePackageImports` in `next.config.ts` for icon, chart, and flow packages (`lucide-react`, `@phosphor-icons/react`, `@hugeicons/react`, `@hugeicons/core-free-icons`, `recharts`, `@xyflow/react`).

## Mobile responsive workspace & Agent UI - 2026-12-28

- Added responsive mobile layout (`320px+`) across `WorkspaceShell`, `TopHeader`, `LeftNavigation`, `RightAssetsPanel`, `ViewportToolOverlay`, and `AgentPanel` while keeping the `md+` / `lg+` desktop workspace layout untouched.
- Added `< 1024px` panel mutual-exclusion, `h-dvh` + `viewportFit: 'cover'` safe-area support, a `3D View` / `Tool` / `Assets` mobile switcher bar, 2-column mobile navigation drawer, 3-column mobile asset grid, portaled `Drawer` above the top header, mobile `AgentWorkspace` toggle, `MCP` header button, and unified `StudioAgent` header icon.
- Tuned mobile `OrbitControls` touch responsiveness (`MeshViewer.tsx`), enlarged and spaced dock shading swatches (`ViewportToolOverlay.tsx`), disabled mobile dock auto-expand, separated `Explode` (`LayersIcon`) and `Tool Results` (`FolderOpenIcon`) icons, fixed `GeneratePanel` / `AdvancedSettingsFlyout` / `ModelAdvancedParams` spacing and `Escape` scoping, and added close/wrap fixes in `AgentPanel` / `AgentSettingsModal`.
- Disabled heavy blur filters, CTA sheen, progress shimmer, and heavy shadow glows on `< 768px` mobile viewports.
- Applied ForMesh3D Liquid Glass styling (`.liquid-glass`, `.liquid-glass-pill`, `.liquid-glass-card`, `.liquid-glass-chip`, and rounded pill/card shaping) across desktop and mobile workspace headers, docks, panels, modals/drawers, outputs, job details, Agent UI (`AgentPanel`, `AgentWorkspace`, `prompt-input`), and `WorkflowNodeCard` nodes, plus specular hover sweeps, sliding mobile switcher, popover entrance animations, shimmer skeletons, and `PrecisionRingLoader`/`LiquidThinkingDots`.

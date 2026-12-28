# Changelog

## Mobile responsive workspace & Agent UI - 2026-12-28

- Added responsive mobile layout (`320px+`) across `WorkspaceShell`, `TopHeader`, `LeftNavigation`, `RightAssetsPanel`, `ViewportToolOverlay`, and `AgentPanel` while keeping the `md+` / `lg+` desktop workspace layout untouched.
- Added `< 1024px` panel mutual-exclusion, `h-dvh` + `viewportFit: 'cover'` safe-area support, a `3D View` / `Tool` / `Assets` mobile switcher bar, 2-column mobile navigation drawer, 3-column mobile asset grid, portaled `Drawer` above the top header, mobile `AgentWorkspace` toggle, `MCP` header button, and unified `StudioAgent` header icon.
- Tuned mobile `OrbitControls` touch responsiveness (`MeshViewer.tsx`), enlarged and spaced dock shading swatches (`ViewportToolOverlay.tsx`), disabled mobile dock auto-expand, separated `Explode` (`LayersIcon`) and `Tool Results` (`FolderOpenIcon`) icons, fixed `GeneratePanel` / `AdvancedSettingsFlyout` / `ModelAdvancedParams` spacing and `Escape` scoping, and added close/wrap fixes in `AgentPanel` / `AgentSettingsModal`.
- Disabled heavy blur filters, CTA sheen, progress shimmer, and heavy shadow glows on `< 768px` mobile viewports.
- Applied ForMesh3D Liquid Glass styling (`.liquid-glass`, `.liquid-glass-pill`, `.liquid-glass-card`, `.liquid-glass-chip`, and rounded pill/card shaping) across desktop and mobile workspace headers, docks, panels, modals/drawers, outputs, job details, Agent UI (`AgentPanel`, `AgentWorkspace`, `prompt-input`), and `WorkflowNodeCard` nodes, plus specular hover sweeps, sliding mobile switcher, popover entrance animations, shimmer skeletons, and `PrecisionRingLoader`/`LiquidThinkingDots`.

## Agent workflow definition compatibility - 2026-12-23

- Normalized Agent-generated workflow definitions to the canonical `WorkflowDefinitionV1` contract before save, validation, or run. The normalizer accepts fenced/double-encoded JSON and legacy node/edge aliases, maps model parameters and input bindings, and retains workspace image context for unbound image-input nodes.
- Updated the Agent Workflow canvas to read canonical `type`, `parameters.model_id`, and nested `source`/`target` edge endpoints. Backend workflow validation remains the final authority; this is a payload compatibility layer, not a second workflow schema.

## Agent mode beta & Docker knowledge-index build fix - 2026-12-22

- Marked the hosted Agent experience as **Beta** in product-facing documentation. The Agent currently uses a hosted OpenAI-compatible HTTPS provider; its API key remains server-side, while chat history and settings are persisted in SQLite.
- Documented the current Agent capabilities: streamed chat, bounded tool execution, attachment context, conversation history, provider-derived model metadata, and project-document retrieval. Beta status does not imply production-grade guarantees.
- Fixed the Docker build-context ordering for setup-time knowledge indexing. The Docker context now explicitly retains README/Docs and only the knowledge-builder source from `backend/data`, and the Dockerfile copies those inputs before `scripts/setup.sh` runs.

# Active Tasks & Backlog

## Completed Performance Audit
- **PERF-REGRESSION: Workspace + Viewport Smoothness** (Groups A–D completed on `dev`, 2026-12-03):
  - Group A (`perf(viewport): stop main-thread Draco encode, vendor decoder`)
  - Group B (`perf(viewport): fix idle-gap pixel-ratio adaptation, coalesce resize`)
  - Group C (`perf(workspace): split WorkspaceContext, skip no-op writes, narrow store subscriptions`)
  - Group D (`perf(ui): narrow transitions, strip prod console, guard non-telemetry pollers`)

## Protected Invariants (Permanent)
- Keep both 5-second `/api/v1/system/stats` telemetry pollers (`WorkspaceContext.tsx` `useQuery(['system-stats'])` + offline toast and `ResourceMonitor.tsx` `fetchStats`) unchanged in cadence, query key, and behavior.
- Interactive viewport components (`MeshViewer`, `ViewportToolOverlay`) must not subscribe to `useWorkspaceSystem()`.

## Active Backlog (Deferred / Owner Approval Required)
- **D6 (`next.config.ts` L7):** `productionBrowserSourceMaps: true` remains enabled by default; disable only with explicit owner approval if smaller prod asset bundles are needed.
- **Backend preview GLB optimization (future):** Optionally generate compressed Draco/Meshopt preview GLBs server-side at job completion (replacing disabled browser encode).
- **`MeshViewer.tsx` modularization (future):** Split `features/workspace/Viewport/MeshViewer.tsx` (~2260 lines) into focused loader / lighting / shading modules.
- **Dense wireframe safety threshold (future):** Auto-disable full-triangle wireframe overlay above a configurable triangle count threshold.

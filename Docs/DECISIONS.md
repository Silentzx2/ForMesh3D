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

The MCP service runs in the existing Python 3.10 environment and Docker container as a separately supervised process. FastMCP 3.4.13 provides Streamable HTTP. The listener remains available on the private bind address, but `/mcp` returns 404 until `FORMESH_MCP_ENABLED=true` and one Bearer token of at least 32 characters is configured. The existing header MCP card generates or rotates that single token in the root `.env`; the MCP verifier reads the atomically replaced file on every request, so rotation invalidates the previous token without a process restart. The status API never returns the secret and the UI clears the displayed token when closed. No OAuth, user system, scopes, RBAC, or token database is introduced. The MCP server calls only reviewed FastAPI routes; it does not own inference, GPU scheduling, SQLite, or workspace storage. Direct generation and mutation tools remain deferred until backend idempotency is demonstrated.

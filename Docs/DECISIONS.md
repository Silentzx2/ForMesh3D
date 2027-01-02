# Active Architecture Decisions

This file records current binding decisions. Detailed shipped history belongs in Git and `Docs/CHANGELOG.md`. Owner-approved feature implementation plans and phase gates belong in `PLANS/README.md` and its linked files.

## ADR-CFG-001: One model manifest and one parameter schema per model

`backend/config/models.yaml` is the only model registry. Each model references one isolated parameter file under `backend/config/models/`. The per-model YAML owns validation types, defaults, limits, options, adapter paths, and UI metadata. Runtime model APIs and workflow catalogs project this metadata to clients. Do not add parallel Python or TypeScript registries.

## ADR-MCP-001: One Studio endpoint and one personal MCP token

MCP uses FastMCP Streamable HTTP and one personal Bearer token. Token generation and rotation are handled by the Studio header Connect control, and the verifier reloads the managed environment file on each request. The MCP token is distinct from the optional backend `P3D_API_KEY`.

The only public client endpoint is the Studio `/mcp` route. Next.js proxies protocol requests and authenticated transfer routes to the separately supervised MCP service, which binds to `127.0.0.1:FORMESH_MCP_PORT` (default 8765). That port is internal only and is not published by Docker Compose. Cloudflare Tunnel or another reverse proxy targets the Studio on port 3000 only. The copied `mcp.json` configuration contains the Studio URL and Bearer token; clients restart/reload after configuration changes or token rotation.

Both FastAPI entrypoints may still mount the MCP app on the private backend listener. MCP tools call reviewed FastAPI routes and do not own inference, GPU placement, SQLite, or workspace storage. The scheduler remains authoritative for VRAM admission, offload, and multi-GPU placement.

## ADR-WS-001: SQLite identity, browser-owned rig state, and permanent deletion

SQLite owns workspace, asset, job, operation, and workflow identity. Files are resolved by backend-owned workspace path helpers. Successful outputs are retained under their workspace and linked through source and operation lineage. Execution success and persistence success are separate states.

Rig Mode owns its bone hierarchy, humanoid roles, binding state, and skin-weight generation in browser state. The Three.js viewer derives the displayed skeleton from that state. Rig editing alone does not mutate canonical workspace files; export is explicit.

Workspace and derived-asset deletion is permanent. Delete operations serialize with workspace writes and reject active jobs, operations, persistence saves, and workflow runs. There is no trash, restore, or purge system.

## ADR-GAME-001: Non-destructive baking and engine packaging

Texture baking is a scheduler-backed workspace operation. It reads persisted high-poly and UV-mapped low-poly assets from the same workspace, validates their ownership and geometry, and publishes versioned bake artifacts without mutating either source asset. Blender Cycles performs the bake; the service binds the generated maps to a GLB and validates the result before publication.

Game Engine Pack is owned by the Mesh Viewer Export modal. The packager works on temporary copies and applies the same pivot and scale transform to the visual mesh, retained LODs, and collision geometry. Canonical workspace assets remain unchanged. Supported profiles are Unreal Engine 5, Unity, Godot 4, and Generic glTF.

## ADR-AGENT-001: Agent uses a hosted OpenAI-compatible API; shell keeps views mounted

`/workspace/agent` and `/c/<conversation_id>` are first-class workspace views (first rail item plus header shortcut) rendered by `features/workspace/Agent/AgentPanel.tsx` from shared `components/agents/` primitives. The Agent is backed by `/api/v1/agent` (`backend/api/routers/agent.py`) and a hosted OpenAI-compatible HTTPS API (`backend/services/agent/`), with write-only masked `AGENT_API_KEY` synced to `0o600` server `.env` (cleared on endpoint change without a new key and read authoritatively across workers), SSE streaming chat, and dynamic model lists, capabilities, and reasoning effort levels resolved from provider `/models` metadata and cached. Endpoint URL, model ID, persona, and effort persist in SQLite `agent_settings` via explicit Save. Chat threads and UI messages persist in SQLite `agent_conversations` via `/conversations` CRUD; the URL hash is the canonical conversation ID, deletion removes the DB row, and tool execution goes through backend workspace/file/job APIs. No local inference runtime or installer exists.

To keep view switching smooth, `WorkspaceShell.tsx` keeps one `MeshViewer` mounted and pauses it while a full-page view covers the stage; the active tool panel, right inspector, and Agent view remain mounted and hidden rather than unmounting. Agent chat state is preserved across view switches by the keep-alive view and reloads from SQLite on direct `/c/<conversation_id>` navigation or process restart; worker-local model history is rehydrated from persisted messages.

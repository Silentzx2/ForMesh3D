# Active Architecture Decisions

This file records current binding decisions. Detailed shipped history belongs in Git and `Docs/CHANGELOG.md`. Owner-approved feature implementation plans and phase gates belong in `PLANS/README.md` and its linked files.

## ADR-CFG-001: One model manifest and one parameter schema per model

`backend/config/models.yaml` is the only model registry. Each model references one isolated parameter file under `backend/config/models/`. The per-model YAML owns validation types, defaults, limits, options, adapter paths, and UI metadata. Runtime model APIs and workflow catalogs project this metadata to clients. Do not add parallel Python or TypeScript registries.

## ADR-MCP-001: One personal MCP token and a typed backend boundary

MCP uses FastMCP Streamable HTTP and one personal Bearer token. Token generation and rotation are handled by the Studio header card, and the verifier reloads the managed environment file on each request. The MCP token is distinct from the optional backend `P3D_API_KEY`.

The normal startup script launches the separately supervised proxy on port 8765. Both FastAPI entrypoints also mount the MCP app at `/mcp` when enabled. The external upload and download routes require the personal MCP Bearer token. MCP tools call reviewed FastAPI routes and do not own inference, GPU placement, SQLite, or workspace storage. The scheduler remains authoritative for VRAM admission, offload, and multi-GPU placement.

## ADR-WS-001: SQLite identity, browser-owned rig state, and permanent deletion

SQLite owns workspace, asset, job, operation, and workflow identity. Files are resolved by backend-owned workspace path helpers. Successful outputs are retained under their workspace and linked through source and operation lineage. Execution success and persistence success are separate states.

Rig Mode owns its bone hierarchy, humanoid roles, binding state, and skin-weight generation in browser state. The Three.js viewer derives the displayed skeleton from that state. Rig editing alone does not mutate canonical workspace files; export is explicit.

Workspace and derived-asset deletion is permanent. Delete operations serialize with workspace writes and reject active jobs, operations, persistence saves, and workflow runs. There is no trash, restore, or purge system.

## ADR-GAME-001: Non-destructive baking and engine packaging

Texture baking is a scheduler-backed workspace operation. It reads persisted high-poly and UV-mapped low-poly assets from the same workspace, validates their ownership and geometry, and publishes versioned bake artifacts without mutating either source asset. Blender Cycles performs the bake; the service binds the generated maps to a GLB and validates the result before publication.

Game Engine Pack is owned by the Mesh Viewer Export modal. The packager works on temporary copies and applies the same pivot and scale transform to the visual mesh, retained LODs, and collision geometry. Canonical workspace assets remain unchanged. Supported profiles are Unreal Engine 5, Unity, Godot 4, and Generic glTF.

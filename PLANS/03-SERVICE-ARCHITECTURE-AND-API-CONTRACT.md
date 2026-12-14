# Service architecture and API contract

## Target flow

Workspace panel → existing typed API client/same-origin proxy → FastAPI route → authenticated workspace/source validation → existing SQLite operation/job → existing scheduler/resource planner → collision adapter/service → QA → workspace persistence → SQLite asset reference → Workspace polling/reload → viewer/export.

No new queue, scheduler, worker daemon, database, storage manager or export pipeline.

## Proposed ownership

Candidate paths (verify before creating; do not duplicate):
- route: `backend/api/routers/mesh_collision.py`;
- service: `backend/services/collision_service.py`;
- adapter: `backend/adapters/collision/coacd_adapter.py` or existing equivalent;
- registry/schema in `backend/config/models.yaml` and one parameter YAML if required by the current registry;
- panel: `features/workspace/Panels/CollisionPanel.tsx`;
- Advanced flyout: `features/workspace/Panels/CollisionAdvancedFlyout.tsx`;
- typed methods/types in current `services/apiClient.ts` and Workspace wrapper.

These are proposals only. Search all current files/callers first.

## Feature/resource identity

Use a distinct feature such as `mesh_collision`, consistently across API, model/adapter registry, JobRequest and operation metadata. Reuse the LOD scheduler pattern only if it genuinely fits.

CoACD is CPU work: declare actual CPU/memory resource needs and do not invent GPU VRAM. Do not give it a fake checkpoint. If CuACD is ever promoted, scheduler admission must reflect actual selected GPU and memory. The scheduler owns placement.

## Small API surface proposal

First check for an existing generic contract. If separate routes are required, mirror the current LOD contract:

| Purpose | Candidate endpoint |
|---|---|
| Source capability | `GET /api/v1/collision/capability` |
| Method schemas/profiles | `GET /api/v1/collision/profiles` |
| Generate | `POST /api/v1/collision` |
| Discover source results | `GET /api/v1/collision/workspace/{workspace_id}/assets/{source_asset_id}` |

Avoid an endpoint that duplicates an existing API.

Conceptual request:
- validated `workspace_id`;
- required canonical `source_asset_id`;
- `method`: `convex_decomposition`, `convex_hull`, `primitive_proxy`;
- method-specific `quality` and typed `parameters`;
- optional parent operation reference only if existing retry/lineage requires it.

Never accept browser Blob URLs or client filesystem paths. Derive source digest server-side.

Response must distinguish scheduler `job_id` from internal `operation_id`, include source/workspace identity and accepted status. Do not return artifact URLs before they exist and are registered.

## Validation and authorization

- Reuse existing auth/API-key and Workspace authorization.
- Resolve source asset from SQLite and require same workspace.
- Resolve the relative path through the canonical workspace path helper.
- Reject missing/stale/deleted asset, unsupported format, path traversal, symlink escape and cross-workspace asset IDs.
- Freeze source ID, digest, method and effective config on operation creation.
- Validate every method parameter server-side using the backend-owned schema.
- Use existing error envelope/status codes; expose safe reason, not traceback or private path.

## Scheduler/DB contract

- Reuse JobRequest, job queue, worker lifecycle, operation state and SQLite tables.
- Reuse active-operation dedupe if it can distinguish source + method + normalized settings.
- Store source asset and operation lineage in existing columns/metadata where possible.
- Add a migration/table only if M0 proves the existing schema cannot represent required data.
- Register route in both single-worker and multi-worker app entrypoints.
- Do not show Operation ID as Job ID in UI.

## M2 exit

Live OpenAPI and TypeScript contracts agree. The route/adapter is connected to the existing scheduler and DB lifecycle. No duplicate async or persistence architecture exists.

# Product Requirements

> **Last reviewed:** 2026-12-04  
> **Runtime authority:** current codebase and `backend/config/models.yaml`.

## 1. Product

ForMesh3D is a personal, self-hosted 3D asset workspace. It combines AI generation, mesh inspection, and specialist character/mesh tools in one browser-based studio backed by a local FastAPI service.

The product prioritizes a clean visual workflow, persistent workspace assets, and a small reliable deployment footprint. It is not an enterprise multi-tenant platform.

## 2. Core user journey

1. Open the Generate workspace.
2. Upload a reference image or a supported 3D mesh.
3. Choose an enabled model and configure its supported parameters.
4. Submit generation or a specialist operation.
5. Track job/operation state and progress.
6. Inspect the result in the Three.js viewport.
7. Inspect source-scoped operation outputs, explicitly load a retained derived mesh into the viewport, or use it as input for another tool.
8. Reopen the workspace route and recover its persisted state.

## 3. Current product surfaces

| Surface | Current capability |
|---|---|
| Generate | Image-to-3D using one enabled model adapter, with raw or textured output selected by the texture option. |
| Texture | Image-guided/text-guided texture workflows for supported adapters. |
| Retopology | TriFlow AI retopology. |
| UV | PartUV UV unwrapping. |
| Segmentation | PartField semantic mesh segmentation, including optional individual part persistence. |
| Rigging | SkinTokens and UniRig auto-rigging. |
| Animation | ARDY prompt-to-motion, premade/user motion clips, viewport playback, animated GLB export. |
| Assets | Workspace/global primary/source mesh discovery, selection, upload, permanent deletion, and retained asset handling. |
| Outputs | Source-scoped Retopology, Rigging, Segment, and Texture results; categories load on demand and derived meshes are explicitly loaded in the viewport. |
| Export | One Mesh Viewer Export entry with separate Individual Mesh (`GLB`/`OBJ`/`STL`/`PLY`/`FBX`) and selected-category Workspace Archive (`.tar.gz`) actions; animation clips retain their dedicated export workflow. |
| Jobs and logs | Recent jobs, operation status, progress, and backend log inspection. |
| Viewport | Local mesh rendering, inspection, orientation, material controls, and supported comparison behavior. |

## 4. Model availability

`backend/config/models.yaml` controls model enablement, display metadata, VRAM requirements, capabilities, and defaults.

- Enabled models are eligible for normal UI selection.
- Disabled entries may remain registered and retained for future work.
- Checkpoint presence and GPU compatibility are separate readiness conditions.
- Direct3D-S2 is retained but marked unstable and disabled from normal selection until its full generation path is reliable.
- Pixal3D, TRELLIS.2, TaoFlowForge, TRELLIS.2 Paint, and TRELLIS Text Paint remain disabled.

## 5. Persistence and identity

SQLite is authoritative for workspaces, assets, jobs, and operations. Asset files live under backend-managed storage. Stable workspace, asset, job, and operation identities are used for routes, API references, and lineage. A file on disk without a valid database record is not automatically a user-visible asset.

Execution status and persistence status are distinct. Successful mesh outputs are saved automatically under the workspace; a persistence failure is reported separately from inference completion. There is no Keep/Discard preview gate.

## 6. Non-goals

Unless explicitly planned and implemented, do not assume:

- Enterprise tenancy, organization roles, or user-management features.
- Server-side WebSocket/WebRTC mesh streaming.
- Script-based fallback engines for AI tools.
- Automatic model checkpoint download on first use.
- Guaranteed inference quality based solely on model registration.
- Automatic CPU fallback when a GPU resource plan cannot be satisfied.

## 7. Acceptance principles

- A visible control must be connected to a real backend or local operation.
- Model and capability claims must match the manifest and adapter behavior.
- Persistent assets must have verified file paths and database records.
- Existing generation, scheduling, upload, and workspace operations must not be removed as a side effect of documentation or UI cleanup.
- Tests and documentation should describe the current implementation, not a historical plan.

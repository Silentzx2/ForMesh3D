# Product Requirements

> Last reviewed: 2026-12-23
> Runtime authority: current code, `backend/config/models.yaml`, and the live API schema.

## 1. Product

ForMesh3D is a personal, self-hosted 3D asset workspace. It combines AI generation, mesh inspection, mesh-processing tools, character rigging, and motion workflows in a browser-based studio backed by FastAPI and a scheduler.

The product prioritizes persistent workspace assets, explicit operation state, and a deployment that can run on a local Linux machine or a GPU server. It is not an enterprise multi-tenant platform.

## 2. Core user journey

1. Open the Generate workspace.
2. Upload a reference image or a supported 3D mesh.
3. Choose a model that is enabled and ready on the current host.
4. Configure parameters supported by that model's YAML schema.
5. Submit generation or a specialist operation.
6. Track job, operation, or workflow state.
7. Inspect the retained result in the Three.js viewport.
8. Reopen the workspace route and recover its persisted assets and state.

## 3. Current product surfaces

| Surface | Current capability |
|---|---|
| Generate | Image-to-3D using the enabled and runtime-ready model adapters in the model catalog. |
| Agent (Beta) | Dedicated `/workspace/agent` page and `/c/<hash>` chat routes backed by `/api/v1/agent` and a hosted OpenAI-compatible API. Streams chat responses, executes bounded tool calls, accepts image/mesh attachments, persists chat threads and settings in SQLite, and includes plan, workflow approval gate, project-document retrieval, and a provider-metadata-driven context meter. Agent workflow tools normalize model output to the backend's canonical `WorkflowDefinitionV1` format before save, validation, and execution. Agent mode is in active beta; provider/tool behavior and UX may change. |
| MCP connection | Studio header **Connect** control generates/rotates one personal Bearer token and copies the `mcp.json` configuration for the public Studio `/mcp` endpoint. The client must restart/reload after configuration changes. |
| Texture | Image-guided AI texture generation and painting. PBR map generation from a high-poly mesh lives in Bake. |
| Retopology | TriFlow AI retopology. |
| UV | PartUV UV unwrapping using adapter-supported settings. |
| LOD | CPU static-mesh `LOD1`–`LOD3` generation (`meshoptimizer_lod`) with immutable `LOD0` source preservation. |
| Collision | CPU static-mesh collision generation (`coacd_collision`: `coacd==1.0.14` convex decomposition, single hull, enclosing primitive proxies) with non-destructive viewport overlay and structural/approximation QA. |
| Bake | CPU high-to-low Cycles texture baking (`blender_bake`: Normal, AO, Curvature, optional Base Color, and `ORM` packing) onto UV0 low-poly meshes with non-destructive viewport preview. |
| Segmentation | PartField mesh segmentation and retained outputs. |
| Rigging | SkinTokens and UniRig auto-rigging where weights and runtime are ready. |
| Animation | ARDY prompt-to-motion, bundled/user clips, viewport playback, and animated GLB export. |
| Assets | Workspace mesh and derived asset discovery, selection, upload, and permanent deletion. |
| Outputs | Source-scoped Retopology, Refinement, Rigging, Segmentation, Texture, LOD, Collision, and Bake outputs. |
| Export | Single-mesh export, Game Engine Pack bundles (Unreal Engine 5, Unity, Godot 4, Generic glTF), and selected-category workspace archives inside `ExportModal`. Animation exports remain in the Animation workflow. |
| Workflows | Saved `formesh3d.workflow` v1 graphs, sequential runs, validation, cancellation, retry, and output handoff. |
| Jobs and logs | Job history, operation status, progress, and backend log inspection. |
| Viewport | Browser-side mesh rendering, inspection, orientation, material controls, and shading modes. |

## 4. Model availability

`backend/config/models.yaml` is the canonical registry. It includes multiple image-to-3D and image-guided painting adapters, plus the PartField, TriFlow, PartUV, SkinTokens, UniRig, ARDY, and Hi3D feature adapters.

- `enabled` controls registry eligibility. It does not guarantee that local weights are installed or that the model is runtime-ready.
- The runtime model API reports weight and readiness information. Use it instead of inferring readiness from the registry alone.
- Direct3D-S2 and Hi3D v1.0 carry unstable status metadata. Treat them as unstable even when present in the registry.
- TaoFlowForge is registered and enabled as a geometry-only adapter. Host-specific availability is reported by the live model readiness API.
- The TRELLIS text-painting entry is marked unsupported. Do not present it as a working workflow.

## 5. Persistence and identity

SQLite is authoritative for workspaces, assets, jobs, operations, and workflow runs. Asset files live beneath backend-managed storage roots. Workspace, asset, file, job, operation, and workflow-run IDs are distinct identities.

Execution status and persistence status are separate. A completed inference may still have a persistence failure. Successful outputs are retained under the workspace with source and operation lineage. There is no Keep/Discard preview gate.

Workspace and derived-asset deletion is permanent. There is no trash, restore, or purge system.

## 6. Non-goals

Unless explicitly implemented and documented, do not assume:

- Enterprise tenancy, organization roles, or user-management features.
- Server-side WebSocket or WebRTC mesh streaming.
- Script-engine fallback for AI tools.
- Automatic checkpoint download on first use.
- Guaranteed inference quality from registry enablement alone.
- Automatic CPU fallback when the scheduler cannot satisfy a GPU resource plan.
- Production-ready guarantees for Agent mode. Agent is currently Beta; hosted-provider behavior, tool-calling quality, and supported workflows remain subject to validation.

## 7. Acceptance principles

- Every visible control must be connected to a real local or backend operation.
- Model and capability claims must match the manifest and adapter behavior.
- Persistent assets must have verified file paths and authoritative database records.
- Documentation must distinguish registry enablement, installed weights, runtime readiness, and actual inference validation.
- Documentation or UI cleanup must not remove working generation, scheduling, upload, or workspace behavior.

# Game-Ready Texture Baking and Engine Export - Implementation Record

**Status:** Implemented and integrated on `dev`.
**Release:** `v2.0.1`
**Implementation baseline:** `0a0ddf924c6a6d371cb2c98c2097be92dfec8da3`
**Last reviewed:** 2026-12-16

This directory preserves the design contracts and implementation decisions for the game-ready asset pipeline. It is an implementation reference, not a list of pending work. Current source code, model schemas, route registration, and the live OpenAPI document are authoritative if a detail differs.

## Delivered capabilities

1. **Texture baking:** Blender Cycles high-to-low baking for Normal, AO, Curvature, optional Base Color, and ORM maps. Results are validated and published as retained workspace artifacts without mutating source meshes.
2. **Game Engine Pack:** Export profiles for Unreal Engine 5, Unity, Godot 4, and Generic glTF. Visual meshes, LODs, collision geometry, and baked maps are packaged using temporary export copies and shared pivot/scale transforms.
3. **Workspace integration:** Dedicated Bake, LOD, and Collision panels, advanced flyouts, source-scoped Tool Results, progress and cancellation, non-destructive previews, and a single Mesh Viewer Export entry point.
4. **Lifecycle safety:** Workspace ownership checks, canonical path resolution, staging and atomic publication, source immutability, cancellation isolation, and package validation.

## Implementation map

| Area | Current source of truth |
|---|---|
| Bake engine and persistence | `backend/services/bake_service.py`, `backend/services/blender_scripts/bake_cycles.py`, `backend/adapters/bake/` |
| Bake API and model schema | `backend/api/routers/mesh_bake.py`, `backend/config/models/blender_bake.yaml`, `backend/config/models.yaml` |
| Engine packaging | `backend/services/engine_export_service.py`, `backend/services/engine_gltf_package.mjs`, `backend/services/blender_scripts/export_engine_fbx.py` |
| LOD | `backend/services/lod_service.py`, `backend/services/lod_engine.mjs`, `backend/api/routers/mesh_lod.py` |
| Collision | `backend/services/collision_service.py`, `backend/adapters/collision/`, `backend/api/routers/mesh_collision.py` |
| Workspace UI | `features/workspace/Panels/BakePanel.tsx`, `LODPanel.tsx`, `CollisionPanel.tsx`, `features/workspace/Modals/ExportModal.tsx` |
| Route reference | `Docs/api-documentation.md` |
| Architecture and UX | `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, `Docs/PRD.md` |

## Design records

1. [Scope and locked decisions](./00-SCOPE-AND-DECISIONS.md)
2. [Codebase audit and stack map](./01-M0-AUDIT-AND-CODEBASE-MAP.md)
3. [Web research and stack verification](./02-WEB-RESEARCH-AND-STACK-VERIFICATION.md)
4. [Bake service and API contract](./03-BAKE-SERVICE-AND-API-CONTRACT.md)
5. [Engine export contract](./04-ENGINE-EXPORT-CONTRACT.md)
6. [UI/UX design specification](./05-UI-UX-DESIGN-SPEC.md)
7. [Lifecycle safety and edge cases](./06-LIFECYCLE-SAFETY-AND-EDGE-CASES.md)
8. [Milestones and verification runbook](./07-PHASES-VERIFICATION-AND-RUNBOOK.md)

For current behavior, use the source paths above and the latest entries in [Docs/CHANGELOG.md](../Docs/CHANGELOG.md). Re-read root `AGENTS.md` and `Docs/MISTAKES.md` before future implementation work.

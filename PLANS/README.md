# Game-Ready Texture Baking & Engine Export Profiles — Implementation Plan

**Status:** Plan only. No implementation code, dependency manifests, or runtime configs are modified by this documentation task.  
**Target Branch:** `dev`  
**Baseline Commit Reviewed:** `6d0f8fd41023373c960f2ecc5aec1087533156fa`  
**Research & Plan Date:** 2026-12-15

---

## Goal

Complete the final two pillars needed to turn ForMesh3D outputs into production game-engine assets without changing canonical source meshes:

1. **High-to-Low Texture Baking & ORM Channel Packing (`bake`):** Bake tangent-space Normal (`+Y` OpenGL or `-Y` DirectX), Ambient Occlusion (AO), Curvature, and optional Base/Material transfer from a high-poly mesh onto any UV-mapped low-poly mesh (LOD1–LOD3, Retopo, or custom asset), compute/verify MikkTSpace tangents, pack `ORM` (`R=AO, G=Roughness, B=Metallic`), and persist atomic `bake/vNNN/` artifacts.
2. **Game Engine Export Profiles (`engine-export`):** Package visual meshes + LODs + Collision hulls + PBR/ORM textures into ready-to-import bundles for **Unreal Engine 5**, **Unity**, **Godot 4**, and **Generic glTF**, directly inside the existing Mesh Viewer bottom-dock Export modal (`ExportModal.tsx`), with strict axis/unit, collider prefix/suffix, LOD hierarchy, texture cap, and pivot/scale preflight transforms applied only to ephemeral export copies.

---

## Capability Map

| Module ID | Responsibility | Depends On |
|---|---|---|
| `bake` | High→Low Cycles map baking, MikkTSpace tangent validation, ORM texture packing, `/workspace/bake` UI, non-destructive baked material preview | Existing `Blender 4.0.2` (`find_blender_binary`), `@gltf-transform/* 4.5.1`, `PIL 12.3.0`, SQLite ops/assets |
| `engine-export` | Engine-specific packaging (`unreal_5`, `unity`, `godot_4`, `generic_gltf`), FBX/GLB transform + hierarchy builders, ORM/MaskMap remap, bottom-dock `ExportModal` mode | Existing `ExportModal.tsx`, `mesh` + `lod` + `collision` + optional `bake` artifacts |

Build order: **M0 Audit & Fixtures → M1 Bake Engine → M2 Bake API/Persistence → M3 Bake UI & Preview → M4 Engine Packager Backend → M5 ExportModal Engine UI → M6 Cross-Module Integration & QA → M7 End-to-End Verification & Docs Sync**

---

## Read in Order

1. [`00-SCOPE-AND-DECISIONS.md`](./00-SCOPE-AND-DECISIONS.md) — Locked decisions, non-goals, and architectural boundaries
2. [`01-M0-AUDIT-AND-CODEBASE-MAP.md`](./01-M0-AUDIT-AND-CODEBASE-MAP.md) — Live repo file map, reusable helpers, and dependencies already installed
3. [`02-WEB-RESEARCH-AND-STACK-VERIFICATION.md`](./02-WEB-RESEARCH-AND-STACK-VERIFICATION.md) — Official Blender 4.0, glTF 2.0, UE5, Godot 4, and Unity specifications
4. [`03-BAKE-SERVICE-AND-API-CONTRACT.md`](./03-BAKE-SERVICE-AND-API-CONTRACT.md) — Blender Cycles bake pipeline, YAML schema, API routes, QA, and `bake/vNNN/` storage
5. [`04-ENGINE-EXPORT-CONTRACT.md`](./04-ENGINE-EXPORT-CONTRACT.md) — Engine Export Profiles, transform math, node naming, packaging formats, and ZIP/FBX/GLB validation
6. [`05-UI-UX-DESIGN-SPEC.md`](./05-UI-UX-DESIGN-SPEC.md) — Minimalist studio UI/UX (`BakePanel`, `BakeAdvancedFlyout`, `ExportModal` Game Engine Pack) with accessibility & tokens
7. [`06-LIFECYCLE-SAFETY-AND-EDGE-CASES.md`](./06-LIFECYCLE-SAFETY-AND-EDGE-CASES.md) — State machines, subprocess cancel/timeout, path safety, UV/ray-miss guards, and dense-mesh scaling
8. [`07-PHASES-VERIFICATION-AND-RUNBOOK.md`](./07-PHASES-VERIFICATION-AND-RUNBOOK.md) — Ordered M0–M7 milestones, E2E browser + Blender/engine verification matrix, CI, and ready-to-use checklist

Before implementation, always re-read root `AGENTS.md` and `Docs/MISTAKES.md`.

---

## Fixed Owner & Policy Decisions

- **Zero new dependencies:** Reuse already-installed `Blender 4.0.2` (`/usr/bin/blender`), `@gltf-transform/* 4.5.1`, `PIL 12.3.0`, `trimesh 4.12.0`, `pymeshlab`, `scipy 1.15.3`, and `xatlas 0.0.11`. Do not add `pygltf` encoders or external `toktx` binaries unless explicitly approved later.
- **Single Export Entry Point (`AGENTS.md` Export UX Ownership):** Keep the Mesh Viewer bottom-dock **Export** button (`ExportModal.tsx`) as the sole mesh/package export entrypoint. Do not add duplicate export/download buttons inside `BakePanel.tsx`, `LODPanel.tsx`, `CollisionPanel.tsx`, or `RightPropertyPanel.tsx`.
- **Source & Derived Immutability:** High-poly source, low-poly input, `LOD`, and `collision` artifacts remain bit-for-bit immutable. Baking publishes into `bake/vNNN/`; engine packaging writes strictly to ephemeral export temp buffers/archives.
- **CPU-First Reliability:** Cycles baking runs CPU-only by default (`vram_requirement: 0`, `cpu_only: true`, `weights_required: false`) using existing `find_blender_binary()` so CPU machines work out of the box alongside GPU servers without disturbing GPU inference workers.
- **SQLite Authoritative:** `AssetModel` + `OperationModel` own all `bake` assets/status; manifests (`bake.json`, `qa.json`) are projections only.
- **No Test Files Rule (`Docs/MISTAKES.md` #73):** Never add repository test/spec files or test directories; verify via static CI checks, temporary uncommitted scripts, headless Blender/Node inspections, and live `agent-browser` E2E.

---

## Milestone Tracker

| Milestone | Scope | Exit Gate |
|---|---|---|
| M0 | Live code audit + Cycles/FBX headless fixture check | Zero unverified paths or script assumptions |
| M1 | `bake_service.py` + Blender Cycles script + ORM packer + QA | Normal, AO, Curvature, ORM valid on real fixture pair |
| M2 | `blender_bake.yaml`, `StaticMeshBakeAdapter`, `/api/v1/bake*`, `bake/vNNN/` publish & delete | Queued async job completes, persists, survives reload |
| M3 | `BakePanel.tsx`, `BakeAdvancedFlyout.tsx`, `/workspace/bake`, Tool Results, non-destructive preview | Accessible UI + live preview toggle without source overwrite |
| M4 | `engine_export_service.py` + `POST /api/v1/system/workspaces/{ws_id}/export-package` | Valid Unreal 5, Unity, Godot 4, Generic glTF bundles |
| M5 | `ExportModal.tsx` `Game Engine Pack` tab integration | Export modal builds & downloads verified `.zip` / `.glb` / `.fbx` |
| M6 | Full E2E (`188k` high → `LOD1`/Retopo bake → UE5/Godot/Unity export) | Real browser + round-trip binary QA pass |
| M7 | Docs sync (`Docs/*`, `README.md`) + `AGENTS.md` Section I audit | Score >= 85, zero gaps, clean git push |

# Viewer, export and Workspace asset integration

## Viewer goal

Inspect collision separately from the visual mesh. The selected source URL and canonical source identity must remain unchanged.

## Audit/reuse

Trace:
- `features/workspace/Viewport/MeshViewer.tsx`;
- `features/workspace/types.ts` artifact normalization;
- asset panel, viewer store and GLB cache;
- API result discovery and asset refresh;
- existing export modal/archive categories.

A collision URL type alone is not proof that a working viewer overlay exists.

## Preview interaction

Provide a Show/Hide Collision affordance. Render collision hulls using a distinct viewport-only material/style. Keep visual source visible for comparison. Per-hull selection/isolation is optional only if compound GLB node names and existing viewer support it without a parallel renderer.

The collision preview must not mutate source URL, active mesh identity or source selection. Color/material is viewer-only metadata, not part of physical geometry.

## Artifact identity

- Result is linked to exact source asset and operation.
- Source switch never displays another asset's result.
- Previous valid result remains visible during regeneration.
- After reload, use newest DB-authoritative result.
- No local Blob URLs or fabricated paths.

## Export ownership

Preserve the current Mesh Viewer bottom-dock Export with only:
1. Active viewport Single Mesh GLB.
2. Selected-category Workspace Archive (.tar.gz).

No Collision panel download button or second export modal. Add collision to existing archive categories only if the current archive contract supports it unambiguously.

Single Mesh export must not silently substitute collision geometry for the visual mesh. Collision is included only by an intentional active artifact or explicit existing archive category.

## glTF integrity

Preserve source/world transforms. Use stable sanitized hull node names. Check coordinate convention, units and transform matrices. Re-open serialized GLB and compare node/mesh counts with QA. Validate every referenced buffer/accessor/index.

## M7 exit

Collision preview survives source switch/regenerate/reload. Existing visual mesh and export actions still work. Collision export uses existing controls only.

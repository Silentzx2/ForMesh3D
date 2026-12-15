# UI Design System

## 1. Product direction

ForMesh3D uses a focused 3D workspace: a central viewport, a tool rail, contextual panels, source-scoped outputs, and a properties/assets inspector. Reuse the shipped components and tokens. Do not introduce a second workspace shell or a parallel design system.

## 2. Visual foundation

The design uses the dark surfaces and shared CSS variables defined in `app/globals.css`. Use the existing `--surface-*`, `--foreground`, `--background`, `--primary`, and destructive tokens. The visual palette reference is `assets/colors.jpeg`.

Use the existing icon packages and shared Radix-based primitives (`StudioSelect` via `@radix-ui/react-select` — never raw HTML `<select>` in panels/flyouts/modals). Do not add decorative full-screen layers, root-wide blur effects, or blanket `transition-all` rules.

## 3. Workspace hierarchy

| Surface | Owner |
|---|---|
| Application shell and routing | `app/` and `features/workspace/WorkspaceShell.tsx` |
| Header and navigation | `components/` and `features/workspace/` |
| Generate, texture, remesh, UV, LOD, segmentation, rigging, animation | `features/workspace/Panels/` |
| Specialist tools | `features/workspace/Panels/` (`LODPanel.tsx`, `CollisionPanel.tsx`, `BakePanel.tsx`, etc.) | Contextual right/left-dock tool controls, advanced flyouts, and source-scoped QA summaries. |
| Node Workflow Editor | `features/workspace/Workflows/` |
| Three.js viewer and overlays | `features/workspace/Viewport/` |
| Assets and properties | `features/workspace/RightPanel/` |
| Shared workspace state | `features/workspace/store/` |

Keep the desktop workspace layout intact. Small-screen behavior reuses the same panels and controls in responsive overlays, not a separate mobile application.

The left tool rail keeps one flat list; a parent tool reveals its child tools inline directly below it whenever the parent or a child is active (Model → Refine, Texture → PBR Bake, Rig → Animate), and clicking that active parent again toggles the children closed. Children use the same rail item styling, never a side flyout or a separate tree glyph, and every tool must also stay reachable from the command palette so nothing depends on hover.

## 4. Model and parameter controls

The model list comes from the backend catalog. The selected model's capabilities, defaults, and parameter schema drive advanced controls. Do not hardcode model-specific parameter ranges or show settings that the selected adapter does not implement.

PartUV exposes the implemented controls only: distortion threshold, export format, and YAML-backed parameters. Atlas resolution, island margin, unwrap strategy, symmetry stacking, and a separate-parts toggle are not active PartUV controls.

The shared `ModelAdvancedParams` component renders schema-owned controls. Do not build a parallel model-parameter UI.

## 5. Viewport behavior

The viewport uses browser-side Three.js and local decoders. It supports the shipped mesh formats and the current shading modes, camera controls, orientation tools, mesh inspection, and export modal.

The dynamic Rigging and UV inspectors mirror the viewport: bone pose edits and pose presets update both the main model and the in-panel preview, and UV seam highlighting is derived from actual UV discontinuities (not sharp geometry edges).

Keep canonical asset URLs separate from viewer-only state. Derived previews must not replace workspace asset identity or operation inputs. Heavy geometry work must not run synchronously on the UI thread when a worker implementation already exists.

## 6. Tool Results and export

Tool Results are scoped to the selected source mesh and load output categories on demand. The supported categories are Retopology, Refinement, Rigging, Segmentation, Texture, LOD, Collision, and Bake. Selecting a derived mesh loads its retained asset into the viewer; selecting a Collision output toggles its non-destructive Three.js viewport overlay (`collisionGroupRef`), and selecting a Bake output toggles non-destructive baked material preview (`bakedPreviewUrl`), without altering source meshes or `activeMeshAssetId`. For LOD generation (`LODPanel.tsx` + `LODAdvancedFlyout.tsx`), `LOD0` remains immutable, `LOD1`–`LOD3` inspect without overwriting the active base asset, and mesh/engine package export stays solely in the Mesh Viewer bottom-dock Export modal (`Individual`, `Game Engine`, and `Archive` tabs).

The Mesh Viewer bottom dock is the mesh export entrypoint. Its modal separates single-mesh export from selected-category workspace archive export. Animation clip and animated-GLB exports remain in the Animation workflow. Do not add duplicate download buttons to specialist panels.

## 7. Rig Mode and animation

Rig Mode edits bones and roles in browser state. It creates mirrored left/right bone counterparts when supported by the rig editor, binds CPU-generated skin weights, and uses the bundled CC0 animation library for in-place retargeting.

The viewer renders the active rig. Export is explicit and remains separate from the retained source mesh until the user exports the rigged or animated result.

## 8. Node Workflow Editor

The Workflow Editor is a React Flow DAG editor for `formesh3d.workflow` v1 definitions. Node types, model IDs, ports, and parameters come from the backend workflow catalog. It supports validation, saved revisions, sequential runs, cancellation, retries, progress, and terminal output handoff to the viewer.

Keep queue and run state backend-owned. The UI may retain draft state for recovery, but a local draft is not a saved workflow or a completed run.

## 9. Routes and navigation

Main tool routes:

- `/workspace/generate`
- `/workspace/texture`, `/workspace/texture-edit`, `/workspace/texture-pbr` (legacy alias → bake)
- `/workspace/retopology`, `/workspace/smart-uv`, `/workspace/lod`, `/workspace/collision`, `/workspace/bake`, `/workspace/segmentation`
- `/workspace/rigging`, `/workspace/animate`
- `/workspace/workflows`
- `/workspace/assets`, `/workspace/jobs`, `/workspace/logs`

Workspace deep links carry workspace identity. The bare `/workspace` entry redirects to Generate.

## 10. Responsive, accessibility, and performance rules

- Preserve visible keyboard focus, accessible names, and explicit loading, disabled, success, and error states.
- Use content-shaped skeletons for genuine initial data or lazy-module waits only; keep cached content visible during background refreshes and retain purpose-built upload and operation progress.
- Do not rely on hover-only actions.
- Bound flyouts and dialogs to the viewport and provide a visible close action for full-screen overlays.
- Keep the bottom dock and active tool controls reachable on small screens.
- Keep the WebGL canvas and full-screen overlays free from blur filters.
- Animate only the properties that change. Avoid full-tree filters and transforms.
- Keep telemetry and high-frequency viewer updates isolated from unrelated workspace consumers.
- Respect reduced-motion preferences and maintain adequate contrast across the existing theme tokens.

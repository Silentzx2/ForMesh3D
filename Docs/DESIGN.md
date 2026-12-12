# UI Design System

> **Reviewed:** 2026-12-06  
> **Authority:** app/globals.css and current components under features/workspace/.

## 1. Product direction

ForMesh3D is a focused 3D studio. Its visual direction takes cues from modern browser-based 3D creation tools, including Tripo AI: a clear navigation rail, contextual tool controls, a large central viewport, and compact asset/property surfaces. This is design inspiration only; it does not imply affiliation.

## 2. Visual foundation

The current interface uses a dark studio surface with a gold primary accent. Use existing CSS variables and Tailwind token classes; do not add isolated color literals or a second theme system.

### Color palette reference

![ForMesh3D color palette reference](../assets/colors.jpeg)

The image above is the project's supplied visual color reference. The exact runtime values are defined by `app/globals.css`; use those CSS tokens when implementing UI so the code remains the source of truth.

| Token | Value | Purpose |
|---|---|---|
| `--background` | `hsl(0 0% 0%)` | Application canvas |
| `--foreground` | `hsl(0 0% 96%)` | Primary text |
| `--surface-0` | `hsl(0 0% 5%)` | Recessed tracks and segmented wells |
| `--card` / `--surface-1` | `hsl(0 0% 9%)` | Rail and right inspector surface |
| `--popover` / `--surface-2` | `hsl(0 0% 13.5%)` | Left tool panels and floating popovers |
| `--surface-3` / `--surface-4` | `hsl(0 0% 18% / 22%)` | Solid interactive pills and hover surfaces |
| `--border` | `hsl(0 0% 19%)` | Borders and separators |
| `--primary` / `--ring` | `hsl(50 100% 49%)` | Primary yellow CTAs (`#f9cf00`) and focus |
| `--accent` | `hsl(248 75% 56%)` | Violet-indigo accent (`#503be3`) |
| `--muted-foreground` | `hsl(0 0% 62%)` | Secondary text |
| `--destructive` | `hsl(0 72% 56%)` | Destructive actions and errors |

The values in `app/globals.css` are authoritative if a written example or palette artwork drifts.

Inside `#forge3d-app-root`, the workspace uses a pure neutral black/gray/white surface scale (`0 0% ...`), a `10%` white top atmospheric veil (`.studio-top-white-veil`), and gold `--primary` (`#f9cf00`) for primary CTAs (`.studio-cta-primary`) and active rail icons (`Studio*` Hugeicons). On desktop, the `36px` (`md:h-9`) floating header sits at the top as a translucent rounded pill with a crisp `border-white/[0.14]` border and solid `--surface-2` controls. The left rail (`54px`) and active tool panel (`248px`) fuse inside `#left-fused-studio-dock` (`rounded-[20px]`, `top-5 bottom-4`), matched by the `248px` right dock (`Assets` / `Property` inset pill tabs) with `#0d0d0f` panel-matched backing behind both docks.

## 3. Workspace hierarchy

~~~mermaid
flowchart LR
    NAV["Left navigation<br/>tool selection"] --> TOOL["Contextual tool panel"]
    TOOL --> VIEW["Central 3D viewport"]
    VIEW --> OVERLAY["Viewport controls<br/>camera / material / comparison"]
    VIEW --> RIGHT["Right workspace panel<br/>assets / properties"]
    HEADER["Top header<br/>workspace / jobs / resources"] --> VIEW
~~~

| Surface | Owner |
|---|---|
| App shell and providers | app/layout.tsx, components/Providers.tsx |
| Workspace composition | features/workspace/WorkspaceShell.tsx |
| Header and navigation | Header/TopHeader.tsx, Navigation/LeftNavigation.tsx |
| Generate / Texture / Remesh / UV / Segmentation / Rigging / Animation | features/workspace/Panels/ |
| Node Workflow Editor | features/workspace/Workflows/ |
| Viewport | features/workspace/Viewport/MeshViewer.tsx |
| Viewport overlays | ViewportToolOverlay.tsx and workspace components |
| Assets and properties | features/workspace/RightPanel/ |
| Shared workspace state | features/workspace/store/WorkspaceContext.tsx and Zustand stores |
| Shared primitives | components/ui/ and components/premium/ |

The PartUV panel exposes only implemented controls: distortion threshold, export format, and YAML-backed PartUV parameters. Atlas resolution, island margin, unwrap strategy, symmetry stacking, and the separate-parts toggle are omitted until the adapter supports them.

Do not create a parallel workspace shell or duplicate a tool panel that already exists.

## 4. Generate experience

The Generate panel supports image input and mesh input, upload progress, model selection from the API's enabled model list, and model-aware advanced parameters. Model controls are driven by manifest metadata and rendered through ModelAdvancedParams.tsx in the existing advanced flyout.

- Keep model IDs and parameter ranges out of hardcoded UI conditionals.
- Use the selected model's capabilities and default_parameters.
- Preserve explicit upload, loading, unavailable, and error states.
- Do not advertise disabled or unstable models as normal selectable options.

## 5. Viewport behavior

- The viewport uses Three.js and local browser-side mesh loading; GLB/GLTF use GLTFLoader.
- Live viewport shadow maps and ground shadow catchers are disabled; three-point lighting and the grid remain for mesh form/readability.
- The desktop viewer background defaults to the neutral gray-to-black radial gradient (`#5c5c5c` center fading through `#424242`/`#2b2b2b`/`#181818`/`#0b0b0b` to `#000000`); user-selected environment backgrounds remain authoritative.
- Floating viewport tool docks use `--surface-2/95` with `border-white/[0.18]`, offering 7 shading modes (`PBR Textured`, `Clay Matte`, `Surface Normals`, `Wireframe`, `Gold MatCap`, `UV Checker`, `Hologram`), `Explode`, `Rig` (toggling the docked `RigPanel` bone editor for browser-side joint placement, role assignment, and `TransformControls` gizmo editing; placing a left/right bone creates one mirrored counterpart, while deleting either side leaves the other untouched), Perspective/Orthographic camera toggle (`O`), and hotkeys (`R`/`G`/`W`/`E`/`O`); `CameraTriad` (`72×72`, `#ff3653`/`#8adb00`/`#2c8fff`) syncs live with `MeshViewer`'s `camera.quaternion` with depth-aware opacity/scale, drag-to-orbit, and click-to-orient.
- `MeshViewer` supports damped exponential scroll zoom, `Shift + Left Drag` pan, double-click camera focus/reset, and `visibilitychange` background pause. During active RAF frames it adapts renderer pixel ratio to sustained frame pacing within the detected quality-tier cap; this changes render resolution only, not mesh geometry.
- The viewport has no mesh-version selector or version-history picker; the currently selected/active workspace mesh is displayed, and completed operations activate their persisted output.
- The Mesh Viewer bottom dock includes a compact **Tool Results** flyout beside Export. It is disabled until at least one retained Retopology, Rigging, Segment, or Texture output exists for the selected source mesh (across both base and derived selections via `sourceAssetId`), and offers independent category accordions with skeleton, empty, error, and retry states. Thumbnails use lazy browser loading, expose a hover/focus-visible download button and delete action, and load retained outputs through the existing viewer loader. The flyout reuses project Hugeicons and the shared dismissal helper, and closes on outside click, Escape, and workspace/source changes.
- Viewport Settings includes the `Surrounding` preset dropdown, environment strength and rotation sliders, Perspective/Ortho projection toggle, and an `Auto Rotate` toggle synced with `isTurntable`.
- PBR viewport rendering uses `THREE.NeutralToneMapping` on every quality tier, defaults environment strength to `0.8` (still user-adjustable), and applies device-supported texture anisotropy capped at `8x` in the shared model-attachment path. The pixel-ratio caps and adaptive frame-pacing behavior remain unchanged.
- Lighting preset defaults (key / fill / rim / ambient / exposure) are: Studio `1.2 / 0.48 / 1.6 / 0.06 / 1.0`; Sunset `1.3 / 0.5 / 1.7 / 0.06 / 1.0`; Arctic `1.25 / 0.5 / 1.6 / 0.06 / 1.0`; Noir `1.3 / 0.25 / 1.8 / 0.04 / 0.95`; Cyberpunk `1.1 / 0.5 / 1.5 / 0.05 / 1.0`; Overcast `1.0 / 0.6 / 0.9 / 0.1 / 1.0`. Existing light colors and positions are preserved. When Hologram shading is active, the same popover exposes scan speed, glow strength, opacity, and color controls wired to the live shader.
- During active jobs (`queued`/`running`), `MeshViewer` displays a centered 3D orbital synthesis stage when no mesh is loaded and a compact opaque HUD pill when a mesh is visible; `viewportStatus === 'loading'` renders an opaque orbital cube loader.
- The header's Recent Jobs dropdown shows canonical scheduler Job IDs only (never workspace Operation IDs) and closes on outside pointer interaction or Escape.
- Do not reintroduce server-side WebSocket/WebRTC mesh streaming.
- Keep comparison tied to verified source/output asset lineage; an operation ID is not a mesh asset ID.

## 6. Advanced controls and interaction

- Use the existing .workspace-advanced-flyout and ModelAdvancedParams.tsx; do not add model-specific inline controls to GeneratePanel.
- Controls are derived from the model's canonical YAML `parameters` schema (with `capabilities.parameter_ui` / `default_parameters` runtime fallback for compatibility) and share the same generic renderer, nested-path helpers (`setPathValue`/`getPathValue`), and safe `mergeSchemaDefaults` backfill across normal panels and the Workflow Editor.
- Reuse existing CSS tokens for surfaces, borders, focus, and action states.
- Keep flyouts height-bounded and internally scrollable.
- Use semantic labels and controls. Icon-only actions need accessible names.
- Preserve keyboard focus, Escape behavior, disabled/loading states, and touch usability.
- Respect reduced-motion preferences and existing motion primitives.
- Parameter changes in `ModelAdvancedParams.tsx` are debounced (150ms) so slider drags, toggle clicks, and text input do not trigger a full page re-render on every keystroke or pixel movement — this prevents main-thread blocking and UI freeze when configuring node parameters in the Workflow Editor inspector.
- Workflow Inspector model and parameter dropdowns use portal-based Radix Select controls, not browser-native select popups. Workspace Mesh uses the existing searchable Command + Popover primitives and renders at most 50 matching assets at a time to keep large workspaces responsive.
- Node input uploads are latest-request-wins per node. Replacing/clearing an input, deleting its node, or loading/importing another workflow aborts the stale request and prevents its response from overwriting the current binding.

## 7. Routes and navigation

Current workspace route ownership is implemented in WorkspaceShell.tsx and the App Router. Main tool routes include:

- /workspace/generate
- /workspace/texture, /workspace/texture-edit, /workspace/texture-pbr
- /workspace/retopology, /workspace/smart-uv, /workspace/segmentation
- /workspace/rigging, /workspace/animate
- /workspace/assets, /workspace/jobs, /workspace/logs
- /workspace/workflows (Node Workflow Editor via `WorkflowEditorPage.tsx` and `WorkflowNodeCard.tsx`, using `@xyflow/react` and project surface/gold tokens, wired to `/api/v1/workflows`, including `Output` preview sink nodes with `Open in 3D` viewport handoff, full `models.yaml`-derived parameters, and portal-based Radix model/parameter pickers plus a searchable Workspace Mesh picker (maximum 50 rendered matches). Workflow Inspector dropdowns do not use browser-native select popups. If no workspace is selected, the first Run automatically creates one and binds it to the editor route/context; Mesh Input upload provisions the same workspace before uploading.)

Workspace deep links carry workspace identity in the route. The bare /workspace entry redirects to Generate. Consult route implementation before adding aliases.

## 8. Quality and accessibility checklist

- [ ] Use existing design tokens; no one-off global colors.
- [ ] Keep navigation, tool panel, viewport, and inspector hierarchy consistent.
- [ ] Provide visible keyboard focus and accessible names.
- [ ] Preserve empty, loading, disabled, success, and error states.
- [ ] Avoid hover-only actions.
- [ ] Verify narrow and short viewports.
- [ ] Keep heavy panels dynamically loaded where the current shell already does so.
- [ ] Keep visual claims aligned with shipped functionality.

## 9. Viewport export

- The Export button in the Mesh Viewer bottom dock is the single entry point for mesh export.
- The modal exposes two independent sections via a 2-tab switcher: **Individual Mesh** and **Workspace Archive (.tar.gz)**. Each section owns its own action; there is no shared export footer button.
- The Animation panel's **Bundled** tab lists the CC0 Quaternius clip library and retargets a clip onto the bound rig through humanoid roles; unmapped bones stay at rest, motion is in place, and the existing player bar + animated GLB export operate on the retargeted clip. The Rig panel's humanoid-role picker is one shared command dialog, mounted only while open.
- Individual Mesh export downloads the canonical backend asset (`?artifact_format=glb|obj|stl|ply|fbx` when conversion is needed), or exports the browser-bound rigged `SkinnedMesh` + `Skeleton` GLB (with `Custom (as typed)` or `Mixamo (mixamorig*)` bone naming) when Rig Mode has an active bound skin on the current mesh; the action is blocked until `needsBind` is cleared by re-binding. It includes a thumbnail preview, filename renamer, format selector, and a radio selector when the active mesh has saved operation outputs (Retopology, Rigging, Segment, Texture). It never uses the viewer-only Draco preview cache or legacy Game-Ready/Source Master/LOD variants.
- Workspace Archive packages already-persisted files from explicitly selected categories (mesh, texture/PBR, segmentation, retopology, UV, rigging, animation, thumbnails, and metadata) with an editable archive filename (`.tar.gz`). Categories with no performed operations for the base mesh are disabled with a `SimpleTooltip` explanation (`Operation not performed for this mesh`).
- The archive action is disabled without a workspace ID or when no category is selected. It does not generate missing textures, collision geometry, or other artifacts.
- Do not add duplicate mesh/file download controls to Job Details, Property, Rigging, Segmentation, or UV panels. Dedicated animation clip and animated-GLB export controls remain in the Animation workflow.
- Export state is explicit: idle, exporting with an action identity, success with an action identity, or failure with an action identity and message. Both actions are mutually exclusive and expose their own loading/error/success feedback.

## 10. Rendering and CSS performance

- Do not add decorative full-screen `fixed` layers as direct children of `body`; the app shell and its page surfaces own the visible background.
- Do not animate the root application wrapper with persistent `filter` or `transform` effects using `forwards` fill mode. Keep entrance effects local and avoid blur on the full workspace tree.
- Keep the WebGL canvas and full-screen modal overlays free of `backdrop-filter` and `filter: blur`. Prefer opaque or alpha-only surface backgrounds for floating controls and overlays.
- Do not use CSS `transition: all` or Tailwind `transition-all`. Declare only the properties that actually change; include `width` or `box-shadow` only when the interaction changes them.
- Preserve the shipped `.studio-cta-primary`, `.studio-progress-shimmer`, and `.studio-top-white-veil` classes and the existing `--primary` / `--surface-*` design tokens. Do not add a parallel theme or one-off color system.

## 11. Responsive presentation

- The desktop fused dock, rail, tool panel, inspector and bottom dock are unchanged. Small screens reuse the same components instead of a separate mobile UI.
- Below `md`, the existing tool panel opens as a dismissible full-width overlay sheet (rail hidden, backdrop tap closes it); tool selection happens in the existing mobile nav drawer. On tablet the desktop fused dock stays in place.
- The bottom viewport dock wraps into compact rows below `xl` so Reset, all shading swatches, Explode, Rig, Tool Results and Export stay inside the viewport; at `xl+` it keeps the original single row.
- Viewport Settings/Shortcuts flyouts and the Studio Settings modal are width/height-bounded to the viewport; the Settings tabs wrap on phones. Header Recent Jobs/Activity dropdowns are viewport-bound so they never extend past a 320px screen.
- On phones the right inspector becomes a full-screen sheet with an explicit close control; the command palette remains the way to open it. The load-error card sits top-center so it never covers the bottom dock or Tool Results flyout.
- No generation, scheduler, export-ownership or persistence behavior changes.


## 12. MCP Connection Guide

The existing top header exposes an **MCP** entry that opens a compact token manager. Reuse the existing Radix Dialog and Button primitives, dark surfaces, gold accent tokens, responsive sizing and keyboard dismissal. The dialog shows **Generate Token** when no active token is configured and **Rotate Token** when one is active. The successful mutation response displays the new plaintext token once with a copy action; closing the dialog clears that value, and reopening reports status only. Clipboard feedback appears only after the browser clipboard action succeeds. The status endpoint never returns the plaintext token.

# UI Design System

> **Reviewed:** 2026-11-29  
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
| `--background` | `hsl(228 10% 6%)` | Application canvas |
| `--foreground` | `hsl(0 0% 96%)` | Primary text |
| `--card` | `hsl(228 10% 10%)` | Cards and panels |
| `--popover` / `--surface-2` | `hsl(228 10% 13.5%)` | Floating and nested surfaces |
| `--border` | `hsl(228 10% 17%)` | Borders and separators |
| `--surface-4` | `hsl(228 10% 22%)` | Raised surfaces |
| `--primary` / `--ring` | `hsl(44 90% 61%)` | Gold actions and focus |
| `--accent` | `hsl(241 73% 63%)` | Violet-blue accent |
| `--muted-foreground` | `hsl(228 6% 64%)` | Secondary text |
| `--destructive` | `hsl(0 72% 56%)` | Destructive actions and errors |

The values in `app/globals.css` are authoritative if a written example or palette artwork drifts.

Inside `#forge3d-app-root`, the workspace uses a neutral charcoal surface scale and carries the existing gold primary color through accent, selection, and focus states. On desktop, the 48px header sits 12px from the top and side edges as a translucent rounded pill; its existing controls use restrained glass surfaces, hover shine, and 16px icon targets where applicable. Tool and inspector panels keep their existing full-height, rounded layout without outer borders, and meet the central viewport without horizontal gaps.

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
| Viewport | features/workspace/Viewport/MeshViewer.tsx |
| Viewport overlays | ViewportToolOverlay.tsx and workspace components |
| Assets and properties | features/workspace/RightPanel/ |
| Shared workspace state | features/workspace/store/WorkspaceContext.tsx and Zustand stores |
| Shared primitives | components/ui/ and components/premium/ |

Do not create a parallel workspace shell or duplicate a tool panel that already exists.

## 4. Generate experience

The Generate panel supports image input and mesh input, upload progress, model selection from the API's enabled model list, and model-aware advanced parameters. Model controls are driven by manifest metadata and rendered through ModelAdvancedParams.tsx in the existing advanced flyout.

- Keep model IDs and parameter ranges out of hardcoded UI conditionals.
- Use the selected model's capabilities and default_parameters.
- Preserve explicit upload, loading, unavailable, and error states.
- Do not advertise disabled or unstable models as normal selectable options.

## 5. Viewport behavior

- The viewport uses Three.js and local browser-side mesh loading; GLB/GLTF use GLTFLoader.
- The desktop viewer background defaults to the current charcoal radial gradient (`rgb(87, 90, 93)` center fading to `rgb(14, 14, 16)` at 90%); user-selected environment backgrounds remain authoritative.
- Supported mesh formats and validation rules are owned by the current upload/viewer implementation.
- Camera interaction, material display, orientation tools, mesh statistics, and before/after comparison belong to existing viewport components.
- Do not reintroduce server-side WebSocket/WebRTC mesh streaming.
- Keep comparison tied to verified source/output asset lineage; an operation ID is not a mesh asset ID.

## 6. Advanced controls and interaction

- Use the existing .workspace-advanced-flyout and ModelAdvancedParams.tsx; do not add model-specific inline controls to GeneratePanel.
- Controls are derived from capabilities.parameter_ui and model defaults.
- Reuse existing CSS tokens for surfaces, borders, focus, and action states.
- Keep flyouts height-bounded and internally scrollable.
- Use semantic labels and controls. Icon-only actions need accessible names.
- Preserve keyboard focus, Escape behavior, disabled/loading states, and touch usability.
- Respect reduced-motion preferences and existing motion primitives.

## 7. Routes and navigation

Current workspace route ownership is implemented in WorkspaceShell.tsx and the App Router. Main tool routes include:

- /workspace/generate
- /workspace/texture, /workspace/texture-edit, /workspace/texture-pbr
- /workspace/retopology, /workspace/smart-uv, /workspace/segmentation
- /workspace/rigging, /workspace/animate
- /workspace/assets, /workspace/jobs, /workspace/logs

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

## 9. Download and archive UI

The right workspace panel (`features/workspace/RightPanel/RightAssetsPanel.tsx`) contains a Download / Archive section:

- **Individual Download:** format selector for the formats a mesh can be delivered in. `glb`/`obj`/`stl`/`ply` are always offered and converted on demand from the stored mesh (OBJ/STL/PLY are geometry-only; GLB embeds textures). `gltf`/`fbx` appear only when the asset already ships them. The filename preview reflects the chosen format and a missing artifact errors instead of downloading a renamed file.
- **Archive Workspace:** category checkboxes in two columns (mesh, texture, segmentation, retopology, uv, rigging, animation, thumbnails, metadata), a selected-count line, and a `Download Archive (.tar.gz)` button calling `GET /workspaces/{workspace_id}/archive?include=...`. Disabled when no category is selected or an archive is being built.

Both sections stack in one column inside the right panel, reuse existing design tokens, and label every control (`htmlFor`/`id`, `aria-label`).

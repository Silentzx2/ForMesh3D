# UI Design System

## 1. Product direction

ForMesh3D uses a focused 3D workspace: a central viewport, a tool rail, contextual panels, source-scoped outputs, and a properties/assets inspector. Reuse the shipped components and tokens. Do not introduce a second workspace shell or a parallel design system.

The top-header **Connect** control opens the MCP connection manager. It generates or rotates the single personal Bearer token, copies a complete `mcp.json` entry for the Studio `/mcp` endpoint, and tells the user to save the client configuration and restart/reload the AI agent. The internal MCP port is never shown in client setup.

## 2. Visual foundation

The design uses the dark surfaces and shared CSS variables defined in `app/style.css` (with `app/effect.css` and `app/animation.css`). Use the existing `--surface-*`, `--foreground`, `--background`, `--primary`, and destructive tokens. The visual palette reference is `assets/colors.jpeg`.

Use the existing icon packages and shared Radix-based primitives (`StudioSelect` via `@radix-ui/react-select` - never raw HTML `<select>` in panels/flyouts/modals). Do not add decorative full-screen layers, root-wide blur effects, or blanket `transition-all` rules.

### 2.1 Color rules (mandatory)

- **No purple/indigo/violet/cyan/neon** in UI components. Brand = black + neutral greys + one yellow (`--brand-yellow: 50 100% 49%`); `--primary` stays neutral white.
- **Tokens only**: Use `--brand-yellow`, `--surface-*`, `--foreground`, `--muted-foreground`, `--destructive`, `--status-online` for all UI colors. No hardcoded hex or palette classes.
- **Yellow is a deliberate accent, not a blanket fill**: use `--brand-yellow` for the primary CTA, brand wordmark/logo, active left-nav indicator, checked toggles, active Assets/Property tab, and upload surfaces/buttons across every panel. Keep preset/section selected pills and tabs white/black, neutral text white, and unchecked/disabled controls gray.
- **Selection** uses `--foreground` / `--background` (white/black) for neutral pills; brand-yellow only for the specific accents above.
- **Shadows**: subtle neutral black shadows only; no colored/yellow glow behind the header or around CTAs. Keep depth light enough to read as premium rather than heavy.
- **StatusDot**: `--status-online` (active), green (success), `--destructive` (error), `--muted-foreground` (idle).
- **ProgressBar**: `--primary` (active/loading), `--status-online` (success), `--destructive` (error), `--muted-foreground` (idle).
- **Functional 3D visualization colors excluded**: shading modes (cyberpunk/Neon Dual-Tone), segmentation part colors, axis gizmo, UV/normal/weight visualization, material data. These remain unchanged.

### 2.2 UploadDropzone component

Reusable drop zone for file uploads. Used in Generate panel (Image and 3D Mesh tabs).

**Props**: `icon`, `title`, `dragTitle`, `hint?`, `note?`, `tip?`, `accept`, `multiple?`, `disabled?`, `busy?`, `progress?`, `onFiles(files)`, `ariaLabel`, `height?`, `padding?`, `className?`.

**Colors (tokens only)**:
- Outer card: `bg-surface-1 border-border`
- Dropzone idle: `bg-surface-0 border-dashed border-surface-4 radius-12`
- Icon chip (36px): `bg-surface-2 text-foreground`
- Title: `foreground 13px semibold`
- Hint/note: `muted-foreground 11px`
- Hover: `border-primary/70 bg-surface-1`
- Drag over: `border-primary bg-primary/10`, icon/title → `primary`
- Focus-visible: `ring-2 ring-primary`
- Disabled: `opacity-50`, no hover

**Behavior**: click/Enter/Space opens hidden input; drag-drop accepted; input value reset after selection; progress bar when `busy` + `progress`.

## 3. Workspace hierarchy

| Surface | Owner |
|---|---|
| Application shell and routing | `app/` and `features/workspace/WorkspaceShell.tsx` |
| Header and navigation | `components/` and `features/workspace/` |
| Generate, texture, remesh, UV, LOD, collision, bake, segmentation, rigging, animation | `features/workspace/Panels/` |
| Specialist tools | `features/workspace/Panels/` (`LODPanel.tsx`, `CollisionPanel.tsx`, `BakePanel.tsx`, etc.) | Contextual right/left-dock tool controls, advanced flyouts, and source-scoped QA summaries. |
| Node Workflow Editor | `features/workspace/Workflows/` |
| Three.js viewer and overlays | `features/workspace/Viewport/` |
| Assets and properties | `features/workspace/RightPanel/` |
| Shared workspace state | `features/workspace/store/` |
| Agent page and mode (prototype) | `features/workspace/Agent/AgentPanel.tsx`, `useAgent.ts`, `components/agents/` | Dedicated `/workspace/agent` and `/c/<conversation_id>` history rail + streaming chat/plan page with SQLite-backed threads and backend chat. |

Keep the desktop workspace layout intact. Small-screen behavior reuses the same panels and controls in responsive overlays, not a separate mobile application.

The left tool rail keeps one flat list; a parent tool reveals its child tools inline directly below it whenever the parent or a child is active (Model → Refine, Texture → PBR Bake, Rig → Animate), and clicking that active parent again toggles the children closed. Children use the same rail item styling, never a side flyout or a separate tree glyph, and every tool must also stay reachable from the command palette so nothing depends on hover.

## 3.1 Typography, icons, and panel rhythm

- **Type**: `Plus Jakarta Sans` is the workspace UI face (`--font-ui`, loaded in `app/layout.tsx`), with `JetBrains Mono` reserved for ids, seeds, and technical badges. Do not reintroduce a second UI sans (for example Inter) or mix typefaces within one panel.
- **Tool icons**: one family only - Phosphor, imported through the single facade `components/icons/hugeicons-components.tsx` (`Studio*` exports). Rail icons are `weight="fill"` at 20px; active uses `--primary` with a soft glow, inactive uses `zinc-400` (hover `zinc-200`). Do not mix a second icon family or per-file stroke weights in the rail.
- **Panel headers**: every tool panel header uses `py-3 px-3.5` with a bottom hairline, a 24px rounded icon chip (`bg-primary/15`), a 13px semibold title with `tracking-[-0.01em]`, and an optional mono capability badge on the right. Tool bodies use `p-3.5`. Keep this one rhythm instead of per-panel padding.
- **Rail geometry**: the rail is 60px wide so a 20px icon plus an 11px-or-smaller label fits without clipping; rail rows are `py-3`. Changing either value requires re-checking the longest labels (`Collision`, `Smart UV`, `PBR Bake`, `Animate`).
- **Mesh intake**: mesh-driven tools start with the shared `ActiveMeshBar` (active mesh, Switch/Assets, Upload, drag-and-drop, upload progress). Tools that exist only to consume a mesh (LOD, Collision) pass `dropZoneWhenEmpty` so the empty state is a full dashed drop target ("Drop a mesh or click to upload") instead of a thin row plus a duplicate text-only card.
- **Surfaces, not glass**: panels, docks, the top header, HUD pills, and tooltips use solid surface tokens (`surface-0`–`surface-3`). Do not use translucent + `backdrop-blur` "glassmorphism" on UI chrome. `backdrop-blur-sm` is reserved for modal/drawer scrims (`ui/dialog`, `ui/alert-dialog`, `ui/drawer`, delete/orientation modals, mobile overlay scrims) where blur communicates depth behind a blocking layer.
- **Top header**: `surface-3` (one step above the panels) with a hairline border and inset top highlight, so the bar reads as its own raised layer instead of merging with the panel or the page background.

### 3.2 Agent page and mode

- **Entry points:** Agent is the first left-rail item and a top-header shortcut pill (`AgentHeaderButton`) that calls `navigateToMain('agent')` for `/workspace/agent`, while each saved chat uses a `/c/<hash>` URL. The pill uses `aria-current="page"` when open and announces "Agent mode is open" vs "Open Agent mode".
- **Scope boundary:** Agent chat is conversational/workflow-only. Never add, mount, navigate to, or automatically open a 3D viewer/viewport inside Agent chat as an initiative. Navigate to the existing workspace viewer only when the user explicitly requests it.
- **Layout:** a `Chat history` rail (`240px`, hidden below `md`) with New chat and recent local threads, plus the `Agent chat` main section with the header (Agent mark, title, `CHAT` badge, dynamic context meter), `MessageScroller` with a collapsible `Agent Plan` `TodoList`, streamed messages with thinking blocks, beUI activity steps and a copy control, starter prompts, workflow confirmation and one-time destructive-action approval cards, an existing workspace upload picker, and the `PromptInput` composer (context actions, `/` commands, stop while busy). The composer supports one image and one mesh per turn; duplicate same-kind selections are replaced/skipped because the backend context schema has one slot per kind.
- **Attachments and messages:** uploaded or existing image/mesh references render in compact beUI `Card` previews above the user bubble; both references must be workspace-scoped to the same workspace. Temporary preview URLs are revoked on remove, replacement, workspace/chat switch, and unmount. User bubbles use the neutral gray surface with a border; assistant activity shows pending, complete, failed, and cancelled tool states.
- **Resend:** user messages expose a small `Resend` action below the bubble; it reuses that same user message (truncating later replies and passing `resend: true`) instead of appending a duplicate message.
- **Context meter:** when the hosted model metadata reports a context window, the adapted beUI pill in the chat header opens a breakdown of System prompt, Conversation, Agent Plan, and Free tokens against that metadata-derived limit, with warning/danger states and a `Compact` action that calls backend conversation compaction. Escape, outside click, or the header button closes it and restores focus to the trigger. No hardcoded context limit is shown when metadata is unavailable.
- **State:** chat, streaming responses, reasoning output, and tool events come from `POST /api/v1/agent/chat/stream` through the hosted OpenAI-compatible API; threads and UI messages persist in SQLite via `/api/v1/agent/conversations`, the `/c/<hash>` URL is the conversation ID, and deletion removes the DB row. Agent Settings supports persona/avatar, hosted endpoint URL/model ID, and reasoning effort (`off`/`auto`/`low`/`medium`/`high`) with an explicit **Save** button; changes are not auto-saved. Selecting `off` omits the `reasoning_effort` parameter from the provider request entirely. Sampling parameters and response-length controls are not exposed. Hooks model thread load, conversation load, and per-message stream status explicitly (`loading`/`ready`/`error`/`not_found`, `streaming`/`complete`/`error`/`cancelled`). `ToolApproval` handles workflow confirmation and server-enforced one-time destructive approvals. Uncertain approval responses reconcile through `GET /api/v1/agent/tool-approvals/{approval_id}`; consumed approvals are never blindly replayed. Dynamic option selection is transient until submitted, and failed turn acquisition/save leaves the card recoverable. Chat/workspace switches stop the active stream and fence late callbacks from mutating the newly active conversation.
- **Responsive:** below `md` the history rail is hidden and the chat pane is shown full width; keep the composer, plan, and context meter reachable.
- **Workspace execution feedback:** clicking Generate only reports submission/queue state; success is announced when the job completes. Every running-tool Cancel CTA uses the solid `--status-danger` treatment. The MeshViewer generation HUD is a top-center timing-only pill and does not show stage labels or cover the bottom-left orientation control.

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

The Mesh Viewer bottom dock is the mesh export entrypoint. Its modal exposes Individual Mesh, Game Engine Pack, and selected-category Workspace Archive modes. Animation clip and animated-GLB exports remain in the Animation workflow. Do not add duplicate download buttons to specialist panels.

## 7. Rig Mode and animation

Rig Mode edits bones and roles in browser state. It creates mirrored left/right bone counterparts when supported by the rig editor, binds CPU-generated skin weights, and uses the bundled CC0 animation library for in-place retargeting.

The viewer renders the active rig. Export is explicit and remains separate from the retained source mesh until the user exports the rigged or animated result.

## 8. Node Workflow Editor

The Workflow Editor is a React Flow DAG editor for `formesh3d.workflow` v1 definitions. Node types, model IDs, ports, and parameters come from the backend workflow catalog. It supports validation, saved revisions, sequential runs, cancellation, retries, progress, and terminal output handoff to the viewer.

Keep queue and run state backend-owned. The UI may retain draft state for recovery, but a local draft is not a saved workflow or a completed run.

## 9. Routes and navigation

Main tool routes:

- `/workspace/generate`
- `/workspace/agent`
- `/workspace/texture`, `/workspace/texture-edit`, `/workspace/texture-pbr` (legacy alias → bake)
- `/workspace/retopology`, `/workspace/smart-uv`, `/workspace/lod`, `/workspace/collision`, `/workspace/bake`, `/workspace/segmentation`
- `/workspace/rigging`, `/workspace/animate`
- `/workspace/workflows`
- `/workspace/assets`, `/workspace/jobs`, `/workspace/logs`

Workspace deep links carry workspace identity. The bare `/workspace` entry redirects to Generate.

The workspace shell keeps the 3D viewport mounted and paused while full-page views (Agent, Assets, Logs, Workflows, Jobs) cover it. The active tool panel, right inspector, and Agent chat remain mounted when hidden so switching views does not freeze on WebGL teardown/rebuild or panel remounts.

The Agent header includes the beUI context meter pill: it shows context window use, expands to a segmented token breakdown (system prompt, conversation, agent plan), and offers a Compact action to trim older conversation context.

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

# Changelog

## Workspace status colors, viewer cleanup, bell pill & Agent docs - 2026-12-21

- Fixed 454 broken `hsl(var(--status-*))` references across 56 files (`--status-danger`, `--status-success`, `--status-success-bright`, `--status-warning` are hex tokens in `app/style.css`), restoring red Cancel/Delete actions and status colors in Generate, Asset Delete, and all tool panels.
- Removed the top-center `AgentProgress` timer pill from `MeshViewer` during active generation.
- Updated the header notification bell unread badge (and `N new` chip) from white (`primary`) to `--brand-yellow`.
- Expanded Agent `generate_mesh` Hinglish triggers and auto-included `generate_mesh` when an image is attached; shortened Agent descriptions in `README.md`.

## Workspace execution UX and Agent runtime selection - 2026-12-18

- Generate no longer shows a success toast when the request is only queued; completion remains owned by the job lifecycle. All running-tool and upload Cancel CTAs use solid `--status-danger`, and the MeshViewer generation HUD is now a top-center timing-only pill clear of the bottom-left controls.
- Agent installation now uses only Qwen3-0.6B, detects NVIDIA GPUs for the CUDA llama.cpp build, and `RuntimeManager` requests scheduler GPU admission before GPU offload with CPU fallback when admission or GPU startup fails.

## Agent prototype (v2.0.2) - 2026-12-18

- Shipped the ForMesh3D Agent prototype: local llama.cpp runtime (`backend/config/agent.yaml`, `scripts/install_agent.sh`, `scripts/setup.sh --agent`) running Qwen3-0.6B Q4_K_M with lazy startup, cross-worker shared state lock, scheduler admission, and idle unload.
- Added `/api/v1/agent` routes: `POST /chat`, `POST /chat/stream` (SSE activity/thinking/token/tool events), `GET /health`, `POST/GET /thinking`, `GET/PUT /conversations/{id}` and `GET /conversations`, `POST /conversations/{id}/compact`, and `DELETE /conversations/{id}`.
- Rebuilt `AgentPanel` around the backend: SQLite-persisted chat threads addressed by `/c/<hash>` URLs, explicit loading/error/stream status state machines, streaming responses with copy, thinking output and toggle, image/mesh attachment uploads, context meter on the 8k window, and retained plan/tool-approval UI.
- Agent streaming executes tool calls internally in a bounded multi-round loop with `activity`/`tool_call`/`tool_result` SSE events, real tool arguments/results in expanded beUI activity steps, cleaned model output, and deterministic fallback summaries; `resend: true` resumes the same user message without duplication.
- Uploaded media renders in a compact beUI `Card` above the neutral-gray user bubble (mesh thumbnail preview via the existing thumbnail endpoint, no cropping), with the `Resend` action moved below the message.
- Updated README and project docs to label the Agent as a prototype with SQLite conversation persistence, `/c/<hash>` routing, and delete-to-DB semantics.

## Viewer: crisp studio HDR lighting - 2026-12-18

- Added local Poly Haven CC0 `public/hdri/studio_small_03_1k.hdr` (1.7 MB) as the MeshViewer environment via PMREM.
- Tuned Studio lighting defaults for crisp mesh detail: Neutral tone mapping, exposure 1.0, environment strength 0.75, rotation 25°, key 1.25 at `[4.5,6.5,3.2]`, fill 0.15 at `[-6,3,3]`, rim 0.85 at `[-4,4,-6]`; neutral studio floor grid, gray-center/black-edge charcoal backdrop, and soft focus vignette.
- Normalized untextured raw mesh imports (OBJ/STL/PLY/FBX/GLB) to a neutral studio PBR material, preserved loader-provided normals and vertex colors, and isolated frequent execution/environment UI updates from the WebGL viewer to reduce re-renders.

This log records recent shipped changes. Older implementation detail belongs in Git history.

## v2.0.4 - 2026-12-17

### Single-origin MCP connection

- Proxied the public `/mcp` endpoint and authenticated transfer routes through the Studio Next.js server; the MCP service now binds to loopback and its port is not published.
- Changed the Studio header entry point to a **Connect** control that generates/rotates the personal token and copies a complete `mcp.json` entry. Client setup now documents only the generic `mcp.json` workflow and agent restart.
- Updated MCP tool transfer URLs and architecture, API, deployment, and setup documentation to use the Studio `/mcp` origin.

### Smooth workspace navigation, Agent page/mode, and context meter

- Added the dedicated Agent page/mode at `/workspace/agent`, reachable from the first left-rail item and the top-header Agent shortcut pill. The two-pane layout pairs an `Agent chat` pane (plan checklist, messages, starter prompts, workflow approval card, prompt composer with models/actions/commands) with a `Mesh output stage` pane (generation preview, standalone camera triad, animated download/delete controls). Agent state is browser-local for now, with no backend agent API or persistence.
- Kept the shared Three.js viewport mounted and paused off-screen across workspace views so switching between Generate, Agent, Assets, Logs, Workflows, and tools no longer tears down and rebuilds WebGL; the active tool panel, right inspector, and Agent chat stay alive when hidden.
- Removed the exit-wait animation from full-page view switches and warmed route/panel chunks after first paint for near-instant transitions.
- Added the beUI Agent context meter (`components/agents/context-meter.tsx`) to the Agent header with a live token breakdown (system prompt, conversation, agent plan), warning/danger states, and a Compact action that trims older conversation context.
- Refined the color and shadow system: `--primary` stays neutral white so selected presets/sections remain white/black, while brand yellow is reserved for the header wordmark, active Assets/Property tab, checked switches, and fully yellow upload dropzones/buttons across all panels. Replaced the yellow header glow and CTA halos with subtle neutral black shadows.

## v2.0.3 - 2026-12-16

### Generate panel: reusable UploadDropzone component

- Added `features/workspace/components/UploadDropzone.tsx` — presentational drop zone with hidden input, drag-drop, keyboard (Enter/Space), click, and progress bar.
- Replaced both Image and 3D Mesh upload areas in Generate panel with the new component.
- Colors: outer card `surface-1`/`border`, dropzone idle `surface-0`/`surface-4` dashed, icon chip `surface-3`, hover `border-primary/70 bg-surface-1`, drag-over `border-primary bg-primary/10`, focus ring `primary`, disabled `opacity-50`.
- Removed lightbulb glow drop-shadow and icon scale animation; tooltip preserved.
- Kept validation, upload, preview, and state handlers in GeneratePanel; component passes `FileList` to parent `onFiles`.
- Other panels (RefinePanel, TexturePanel, ActiveMeshBar) have different behavior — left unchanged, listed for future reuse.

## v2.0.2 - 2026-12-16

### Design system: color migration to neutral + primary yellow

- Removed all purple/indigo/violet/cyan/neon styling from UI components. Brand is now black + neutral greys + one yellow (`--primary: 50 100% 49%`).
- `--accent` reassigned to neutral surface (`--surface-3`, `0 0% 18%`) for hover states only; `--selection` now uses `--primary`.
- Deleted `NeonButton`, `GlowButton`, `shimmer-button` (unused neon components).
- Migrated `StatusDot` and `ProgressBar` to semantic tokens: primary (active), green (success), destructive (error), muted (idle).
- Replaced hardcoded yellows (`#f9cf00`, `#fad933`, `#FFD866`, `#F5C542`, `#E0A800`) and purple/cyan hex (`#5c54ed`, `#503be3`, `#8b5cf6`, `#6366f1`, `#a855f7`, `#06b6d4`, `#083344`, `#c084fc`, `#f472b6`) with token references.
- Removed `--neon-*` CSS variables and neon glow shadows from `app/globals.css` and `tailwind.config.ts`.
- Functional 3D visualization colors preserved: shading modes (cyberpunk/Neon Dual-Tone), segmentation part colors, axis gizmo, UV/normal/weight visualization, material data.

## v2.0.1 - 2026-12-16

### Game-ready mesh production

- Added static mesh LOD generation with immutable source preservation, measured geometry metadata, quality checks, and retained LOD1-LOD3 outputs.
- Added collision generation for convex decomposition, single convex hulls, and primitive proxies, including dense-mesh handling, cancellable isolation, non-destructive viewport overlays, and structural/approximation QA.
- Added high-to-low texture baking with Blender Cycles for Normal, AO, Curvature, optional Base Color, ORM packing, GLB material binding, source immutability checks, and retained bake artifacts.
- Added Game Engine Pack export profiles for Unreal Engine 5, Unity, Godot 4, and Generic glTF. Export preparation applies consistent pivot and scale transforms to visual meshes, LODs, and colliders on temporary copies.
- Integrated Bake, LOD, Collision, and Game Engine Pack into the existing workspace and Mesh Viewer export flows.
- Exposed MCP tools plus authenticated streaming proxy routes for LOD, collision, bake, and engine export; proxy downloads omit stale upstream `Content-Length` when compressed responses are decoded.
- Fixed uploaded-asset deletion to remove the persisted workspace thumbnail along with the asset file and record.

### Model pipeline and runtime

- Rebuilt Pixal3D and TRELLIS.2 adapters as thin native wrappers over vendored pipelines, preserving native output handling and scheduler-owned resource placement.
- Rebuilt the TaoFlowForge geometry-only adapter around its vendored pipeline, with local asset resolution, scheduler low-VRAM offload mapping, stage progress, GLB validation, visible stage step/CFG/threshold plus `fill_holes` parameters, and an `offload` auto/on/off control; threshold bounds now stay inside upstream's strict (0,1) validation.
- Aligned model manifests and parameter schemas with upstream pipeline contracts, including model-owned texture and resolution settings.
- Updated the vendored third-party source pointer for the newly integrated model pipelines.

### Workspace experience and maintenance

- Added dedicated LOD, Collision, and Bake panels with advanced flyouts, source-scoped results, progress and cancellation handling, and non-destructive previews.
- Added Game Engine Pack to the existing Export modal and expanded export inventory and packaging behavior.
- Refined workspace navigation, panel layout, typography, icon consistency, loading skeletons, lazy loading, and mesh drop targets.
- Removed obsolete settings and presentation components, unused loading UI, and stale glassmorphism styles.
- Improved scheduler lifecycle handling, cancellation coordination, artifact publication, and generation parameter isolation.

This release records the implementation changes integrated on `dev`. Exact API contracts remain defined by the live OpenAPI schema and current router code.

## 2026-12-15: Native model adapter rebuilds

- Rebuilt Pixal3D as a thin CUDA-required wrapper around the vendored image-to-3D pipeline and native GLB export path. Its parameter schema now follows the upstream cascade, token, preprocessing, low-VRAM, camera, and sampler controls.
- Rebuilt TRELLIS.2 image-to-3D and image-mesh-painting adapters as thin wrappers around vendored pipelines, preserving native modern-GPU execution and model-owned texture resolution settings.
- Rebuilt TaoFlowForge as a geometry-only adapter around the vendored staged pipeline, with local asset resolution, scheduler low-VRAM offload mapping, progress reporting, and GLB validation.
- Removed obsolete model-specific patcher dependencies and aligned model manifests with adapter capabilities.

## 2026-12-15: Workspace UI refresh (Tripo-referenced typography, rail icons, panel rhythm)

- Switched the workspace UI face to `Plus Jakarta Sans` (`--font-ui` in `app/layout.tsx`, consumed by `--font-sans`) while keeping `JetBrains Mono` for ids/seeds/badges; the previous Inter stack is gone.
- Replaced the mixed Hugeicons/lucide tool glyphs with one Phosphor family behind the existing `components/icons/hugeicons-components.tsx` facade: filled 20px rail icons (Model cube, Segment shapes, Retopo quad grid, Smart UV unwrap corners, Texture brush, PBR Bake oven, Rig bone, Animate run, LOD stack, Collision bounds, Nodes graph, Assets folder, Logs terminal), `--primary` fill plus soft glow when active, `zinc-400` otherwise.
- Normalized every tool-panel header to one rhythm (`py-3 px-3.5`, hairline, 24px primary-tinted icon chip, 13px semibold title, mono capability badge) and tool bodies to `p-3.5`; Generate/Refine adopted the same bordered header instead of their bespoke light header, and rail rows use `py-3` in a 60px rail.
- Fixed rail child disclosure so a nested tool reached from the palette or a deep link always reveals its own row even after the parent was manually collapsed.
- Removed glassmorphism from the workspace chrome: top header is now solid `surface-3` with a hairline border and inset highlight, HUD pills/tooltips/dropdowns use solid surfaces, `backdrop-blur` is limited to modal/drawer scrims, and the LOD panel now shares the panel (`surface-2`) background instead of the rail surface. Also dropped the dead `GlassCard`/`MetricCard` components plus unused glass/appearance tokens and duplicated `blur-*`/`scrollbar-thin`/`spotlight` CSS (~82 lines removed from `app/globals.css`).
- Added `ActiveMeshBar dropZoneWhenEmpty` so LOD and Collision show the same dashed drag-and-drop / click-to-upload mesh target as Generate instead of a text-only empty state, and deleted the unused root `app/loading.tsx` spinner (panels keep their own skeletons).

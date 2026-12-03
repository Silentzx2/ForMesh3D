# PERF-REGRESSION: Workspace + Viewport Smoothness (Audit + Task Block)

Branch: `dev` (audited at head `84152b3`, 2026-12-03). Status: OPEN. Priority: P0.
Method: STATIC code audit only, nothing was profiled in a browser. Line numbers are from `84152b3`; re-locate by symbol name if they drift.
Stack seen: Next 16.3.8, React 19.3.0, three 0.186.1, zustand 5.0.15, @tanstack/react-query 5.104.1, motion 13.4.6.

## 0. AGENT RULES (READ FIRST)

1. Follow `AGENTS.md` Task Lifecycle Gate and the 10-check post-implementation audit. Read `Docs/MISTAKES.md` first, append to it last.
2. Do NOT scan the whole repo. Read only `AGENTS.md`, `Docs/MISTAKES.md`, `Docs/TASKS.md`, `Docs/ARCHITECTURE.md`, then only the files named in each task.
3. No new dependencies. `zustand` 5 already ships `useShallow` (`zustand/react/shallow`).
4. Do not run `bun run dev` / `bun run build` (USER-BAN). Verify with `bun run tsc --noEmit` and `bun test`.
5. Startup flow must not change: re-check `supervisord.conf`, `scripts/start.sh`, `Dockerfile`, `package.json` scripts. Production serves with `next start`.
6. One commit per task group (A to D below). Push to `origin dev`; on reject `git pull --rebase origin dev`, never force-push.
7. Output style: diffs/snippets with exact paths only, no filler, root cause max 2 sentences per task.

## 1. PROTECTED INVARIANTS (DO NOT CHANGE, EVEN WHILE REFACTORING)

The 5-second GPU/VRAM/system telemetry polling is intentional and owner-mandated. It must keep working exactly as it does now.

| Protected item | Location | Must stay |
|---|---|---|
| Provider telemetry query | `features/workspace/store/WorkspaceContext.tsx` ~L449-458: `useQuery(['system-stats'])` | `refetchInterval: 5000`, `staleTime: 4000`, `refetchOnWindowFocus: false`, same `queryFn` (`apiClient.getSystemStats()`), same query key. Keep the `useQuery` call inside the provider. |
| Offline toast effect | same file ~L784-800 | unchanged behavior |
| ResourceMonitor poll | `features/workspace/Header/ResourceMonitor.tsx` ~L40-72 | `fetchStats` on mount + `setInterval(fetchStats, 5000)`, in-flight guard, `document.hidden` guard, endpoint `/api/v1/system/stats`, `cache: 'no-store'` |
| Backend endpoint cadence | `/api/v1/system/stats` | do not slow, pause, batch, throttle, disable, or replace with WS/SSE |

Notes:
- Both live pollers hit the SAME endpoint (`/api/v1/system/stats`) every 5s. That duplication is known and LEFT AS IS by owner decision. Do not merge or remove either.
- Allowed: change WHO re-renders when telemetry data arrives (Task C1). Not allowed: change WHEN/HOW OFTEN it is fetched.
- `components/premium/GpuVramLineChart.tsx` has its own 10s poll but is NOT mounted anywhere (verified: zero imports). Leave the file untouched.

## 2. EXECUTIVE SUMMARY

Symptom: workspace was 60fps earlier; now it stutters, and even an EMPTY viewport (no mesh) feels janky.

Root causes (ranked by confidence and impact):
1. Merged mega-context (`WorkspaceContext.tsx`, 3394 lines): 7 memoized values are spread into ONE value; `useWorkspace()` returns all of it. Any change (5s telemetry tick, 1.2s job poll, hover, any slider) re-renders ALL 32 consumers, including `MeshViewer` (2228 lines) and `ViewportToolOverlay` (1316 lines). This explains the empty-panel jank.
2. Commit `5923d4c`: browser-side Draco encode on the MAIN thread after every GLB load, plus CDN-dependent encoder/decoder. Freezes the UI on heavy meshes.
3. Commit `2fc9481`: adaptive pixel ratio samples frame time in a render-on-demand viewer, so idle gaps look like slow frames, then every `setPixelRatio` reallocates the canvas buffer (blur + stutter).
4. Smaller multipliers: no-op state writes from job polling, un-coalesced ResizeObserver, whole-store zustand destructuring, 118 `transition-all`, 13 stray console calls, extra WebGL contexts to verify.

## 3. AUDIT RESULT: VERIFIED HEALTHY (DO NOT TOUCH)

- MeshViewer render loop is on-demand (`scheduleRender` + `keepAnimating`), no continuous rAF while idle.
- Shadows are removed (`shadowMapSize` gone); no shadow-map cost.
- `CameraTriad` updates via refs/DOM attributes, no React re-render per frame.
- Camera quaternion sync uses a window event + refs (cheap).
- `backdrop-filter` usage in `globals.css` DECREASED since the last good commit (`6bcffaa`); workspace panels do not use glass classes over the canvas.
- `LogsPanel` (350ms tail poll) is mounted only on the logs tab.
- Job polling (`WorkspaceContext.tsx` ~L1775-1790, 1.2s) runs only while a job is active; hidden-tab backoff exists.
- `RecentJobsChip` (45s) and `useBackendData` health (60s) already skip when `document.hidden`.
- Asset list is paginated, thumbnails use `loading="lazy"` + `decoding="async"`.
- `useAppStore` persist uses a bounded `partialize` (no job history / thumbnails in localStorage).
- Heavy panels and MeshViewer are code-split with `next/dynamic` (13 `ssr: false` sites).
- `MeshOrientationModal` and `RealModelPreviewCanvas` call `renderer.dispose()` on cleanup (but see AUD-9).
- Production start is `bun run start` in `supervisord.conf`; local `bun run dev` is not representative for perf.

## 4. FINDINGS (FULL LIST)

| ID | Sev | Finding | Where | Task |
|---|---|---|---|---|
| F1 | P0 | Merged context fan-out re-renders all 32 consumers on any state change | `store/WorkspaceContext.tsx` L3269-3394 | C1 |
| F2 | P0 | Draco encode on main thread after every GLB load (edgebreaker, gltf-transform WebIO), GLB parsed twice | `lib/dracoPreview.ts` L225-257, `MeshViewer.tsx` ~L1750-1760 | A1 |
| F3 | P0 | Draco encoder loaded from jsdelivr CDN; Draco decoder from gstatic CDN (self-hosted/offline/Kaggle risk, extra latency) | `dracoPreview.ts` L6, `MeshViewer.tsx` L48-49 | A1, A2 |
| F4 | P0 | Pixel-ratio adaptation counts idle gaps as slow frames; `setPixelRatio` per frame reallocates canvas | `MeshViewer.tsx` ~L633-651, `meshOrientation.ts` `adaptPixelRatioForFrameTime` | B1 |
| F5 | P1 | Job poll writes state even when payload is unchanged, causing re-renders every 1.2s while a job runs | `WorkspaceContext.tsx` ~L1700-1790 | C2 |
| F6 | P1 | ResizeObserver calls `renderer.setSize` on every event, no rAF coalescing, no min delta | `MeshViewer.tsx` ~L884-903 | B2 |
| F7 | P1 | Whole-store zustand destructuring (`useAppStore()`) subscribes to every key | `RightPanel/RightAssetsPanel.tsx` L74, `components/ActivityLogger.tsx` L124 | C3 |
| F8 | P2 | 118 `transition-all` (GeneratePanel 16, ViewportToolOverlay 11, ActivityLogger 8, SettingsModal 6, ResourceMonitor 6) animate layout/paint properties | `features`, `components` | D1 |
| F9 | P2 | 13 non-test `console.log/debug/info` calls; verify none are in hot paths | `features`, `components`, `hooks`, `stores`, `services`, `lib` | D2 |
| F10 | P2 | `countUniqueGeometryEdges` builds string keys per vertex for non-indexed geometry (up to 250k faces = ~750k strings) in one main-thread block at load | `Viewport/meshStats.ts` L5-47 | D3 |
| F11 | P2 | Extra WebGL contexts (MeshOrientationModal, RealModelPreviewCanvas): confirm created only while open and context is released on close | `components/MeshOrientationModal.tsx` L145, `dynamic/RealModelPreviewCanvas.tsx` L92 | D4 |
| F12 | P2 | Other pollers without a hidden-tab guard (verify): `hooks/useTaskManager.ts` (5s), batch interval `WorkspaceContext.tsx` ~L1490. NOT telemetry, safe to guard | listed files | D5 |
| F13 | P3 | `productionBrowserSourceMaps: true` inflates build output and devtools load (no runtime FPS effect) | `next.config.ts` L7 | D6 |
| F14 | P3 | Always-running CSS infinite animations (21 sites in `globals.css`, plus `animate-pulse` on header status dot with glow): confirm none are on always-mounted large surfaces | `app/globals.css`, `Header/TopHeader.tsx` L207 | D7 |
| F15 | INFO | Telemetry duplicate polling (provider + ResourceMonitor, same endpoint). PROTECTED, no action | see Section 1 | none |
| F16 | INFO | `GpuVramLineChart` unmounted dead code with its own poll. No action | see Section 1 | none |

## 5. EXECUTION ORDER

Group A (viewport load freeze) -> Group B (viewport frame pacing) -> Group C (re-render storms, biggest win) -> Group D (polish). Run `bun run tsc --noEmit` after every task and `bun test` after every group.

---

## GROUP A: Draco / load path (commit: `perf(viewport): stop main-thread Draco encode, vendor decoder`)

### A1. Disable browser-side Draco encode (F2, F3)
Files: `features/workspace/lib/dracoPreview.ts`, `features/workspace/Viewport/MeshViewer.tsx`.
1. In `dracoPreview.ts` add `export const ENABLE_BROWSER_DRACO_PREVIEW = false;` with a 2-line comment: main-thread encode freezes UI; revive only via Worker or backend-generated preview.
2. In `MeshViewer.tsx` `handleObjectLoaded` (~L1750): guard the `ensureDracoPreview(...)` call with the flag.
3. In the model-load effect (~L1822-1860): when the flag is false, skip `getCachedDracoPreview` and call `loadCanonicalModel()` directly (no extra awaits / CacheStorage round trip).
4. `loadBrowserDracoEncoder()` must never be reached while the flag is false (no CDN script injection).
5. Keep exports, tests (`dracoPreview.test.ts`) and cache-invalidation helpers intact; tests must still pass, add one test: with flag false the MeshViewer path never calls the encoder.
Acceptance: opening a heavy GLB shows no long task (>50ms) after parse; no request to `cdn.jsdelivr.net`.

### A2. Vendor the Draco decoder (F3)
Files: `MeshViewer.tsx` L48-49, `public/draco/gltf/*`.
1. Verify `node_modules/three/examples/jsm/libs/draco/gltf/` exists (draco_decoder.js, draco_decoder.wasm, draco_wasm_wrapper.js).
2. Copy those files to `public/draco/gltf/` (committed static files, no install-script change).
3. `dracoLoader.setDecoderPath('/draco/gltf/')`; remove the gstatic URL.
4. If the source folder is missing, STOP this subtask and report; do not fall back to a new dependency.
Acceptance: Draco GLB decodes with the network tab showing `/draco/gltf/*` only.

---

## GROUP B: Viewport frame pacing (commit: `perf(viewport): fix idle-gap pixel-ratio adaptation, coalesce resize`)

### B1. Make pixel-ratio adaptation continuous-animation-only (F4)
Files: `MeshViewer.tsx` (`renderFrame`, ~L633-651), `Viewport/meshOrientation.ts` (`adaptPixelRatioForFrameTime`), `meshOrientation.test.ts`.
1. Track whether the previous frame scheduled this one (`keepAnimating` was true). If not (first frame after idle or after an event-driven render): reset `previousFrameTimestamp = null`, `averageFrameIntervalMs = 16.67`, `frameSamples = 0`, and skip sampling.
2. Ignore intervals > 50ms (instead of the current 1000ms cutoff).
3. Require >= 15 consecutive slow samples before lowering the ratio.
4. Change ratio in steps of 0.25 only, minimum 500ms between `setPixelRatio` calls.
5. Never call `setPixelRatio` on idle or first frames.
6. Keep the exported function signature; update/add tests: idle-gap intervals never change the ratio; sustained slow frames lower it stepwise; recovery raises it stepwise.
Acceptance: orbit, pause 300ms, orbit again: resolution stays constant; no per-frame canvas resize.

### B2. Coalesce ResizeObserver (F6)
File: `MeshViewer.tsx` ~L884-903.
1. Store the latest size, apply in one `requestAnimationFrame`.
2. Skip when |dw| < 1 and |dh| < 1.
3. One `setSize` per frame max; cancel pending rAF on cleanup.
Acceptance: dragging a panel splitter causes at most one renderer resize per frame.

---

## GROUP C: Re-render storms (commit: `perf(workspace): split WorkspaceContext, skip no-op writes, narrow store subscriptions`)

### C1. Split the merged context (F1) [highest impact]
File: `features/workspace/store/WorkspaceContext.tsx` L3269-3394, then consumers.
1. Create 7 contexts fed by the existing memoized values: viewport, tool, asset, system, execution, generationSettings, generationActions.
2. Export hooks: `useWorkspaceViewport`, `useWorkspaceTool`, `useWorkspaceAssets`, `useWorkspaceSystem`, `useWorkspaceExecution`, `useWorkspaceGenerationSettings`, `useWorkspaceGenerationActions`. Each must throw if used outside the provider (same as today).
3. Keep `useWorkspace()` as a deprecated aggregate with the IDENTICAL return shape (composed from the 7 contexts in the hook) so unmigrated files keep working. Mark with a `@deprecated` JSDoc.
4. Provider renders the 7 providers nested; `children` stays a stable prop.
5. PROTECTED: the telemetry `useQuery(['system-stats'])` stays in the provider with unchanged options. Its data flows only into the system context (`systemStats`, `refreshSystemStats`).
6. List all `useWorkspace()` consumers with the fields each destructures, then migrate in this order (hot path first), each to ONLY the narrow hook(s) it needs:
   `Viewport/MeshViewer.tsx`, `Viewport/ViewportToolOverlay.tsx`, `Header/TopHeader.tsx`, `Viewport/AnimationPlayerBar.tsx`, `Header/SnapshotMenu.tsx`, `WorkspaceShell.tsx`, `components/ActiveMeshBar.tsx`, `Panels/GeneratePanel.tsx`, `RightPanel/RightAssetsPanel.tsx`, `RightPanel/RightPropertyPanel.tsx`, `RightPanel/RightWorkspacePanel.tsx`, `Navigation/LeftNavigation.tsx`, then the remaining panels/modals.
7. `MeshViewer` and `ViewportToolOverlay` MUST NOT subscribe to the system context (no telemetry-driven re-renders). If one reads `systemStats` today, replace with a store/selector or a prop from a leaf component.
8. Tests: aggregate hook returns the same key set as before; `useWorkspaceViewport` consumers do not re-render when only system stats change (render-count test with a stub provider).
Acceptance (manual, by owner): React DevTools Profiler with "Highlight updates", idle empty workspace for 30s: `MeshViewer` and `ViewportToolOverlay` never flash on telemetry ticks; the header status/resource widgets may re-render.

### C2. Skip no-op state writes in job polling (F5)
File: `WorkspaceContext.tsx` ~L1700-1790.
1. Before `setJobsById`, shallow-compare the incoming job (status, progress, step/stage, error_message, updated timestamps) with the current `jobsByIdRef.current[id]`; skip the write when identical.
2. Same rule for any `setIsExecuting`, progress, or step setter in the poll: write only on change.
3. Do not change poll cadence (1200ms visible / 3000ms hidden) or toast/notification logic.
Acceptance: while a job is running and nothing changes between polls, no React commit is triggered by the poll.

### C3. Narrow whole-store zustand subscriptions (F7)
Files: `RightPanel/RightAssetsPanel.tsx` L74, `components/ActivityLogger.tsx` L124.
1. Replace `const {...} = useAppStore()` with `useAppStore(useShallow((s) => ({...})))` (import from `zustand/react/shallow`), selecting only the keys used.
2. Grep once for any other whole-store destructure (`use*Store()` with no selector) and fix the same way.
3. Actions (stable refs) can be selected individually.
Acceptance: typing in unrelated app-store fields does not re-render these components.

---

## GROUP D: Polish and hygiene (commit: `perf(ui): narrow transitions, strip prod console, guard non-telemetry pollers`)

### D1. Replace `transition-all` (F8)
Replace with the specific properties actually animated (`transition-colors`, `transition-opacity`, `transition-transform`, or an explicit `[transition-property:...]`). Priority files: `GeneratePanel.tsx` (16), `ViewportToolOverlay.tsx` (11), `ActivityLogger.tsx` (8), `SettingsModal.tsx` (6), `ResourceMonitor.tsx` (6). Do not change durations/easing. Visual result must be identical.

### D2. Strip console noise in production (F9)
1. List the 13 non-test `console.log/debug/info` calls; delete any in hot paths (render loop, polling callbacks, store setters).
2. Add `compiler: { removeConsole: { exclude: ['error', 'warn'] } }` to `next.config.ts` (production builds only strip; dev unaffected).

### D3. Cheaper edge-count stat (F10)
File: `Viewport/meshStats.ts`.
For non-indexed geometry, avoid per-vertex string keys: hash quantized positions into a numeric key, or lower the non-indexed cap (e.g. 80_000 faces) and return `null` above it. Keep the indexed path as is. Keep `meshStats.test.ts` green and add a test for the new cap/hash.

### D4. Audit extra WebGL contexts (F11)
Files: `components/MeshOrientationModal.tsx`, `dynamic/RealModelPreviewCanvas.tsx`.
Confirm each renderer is created only while visible/open, and on cleanup also calls `renderer.forceContextLoss()` after `dispose()` and removes its canvas. Fix only if missing. Report findings in the final A/B/C report.

### D5. Hidden-tab guards for non-telemetry pollers (F12)
Files: `hooks/useTaskManager.ts`, `WorkspaceContext.tsx` ~L1490 (batch poll).
Add the same `document.hidden` early-return already used elsewhere, keeping the visible-tab cadence unchanged. Do NOT apply this to the protected telemetry pollers in Section 1.

### D6. Source maps (F13) [needs owner OK, default: leave]
`productionBrowserSourceMaps: true` stays unless the owner explicitly says otherwise. Only mention in the report.

### D7. Always-on CSS animation audit (F14)
List infinite animations that sit on always-mounted large surfaces. Add `@media (prefers-reduced-motion: reduce)` pause where missing. Do not remove the header status dot pulse (small, opacity-only). Report list; change only clear offenders.

---

## 6. TEST + VERIFICATION PLAN

Agent (automated): `bun run tsc --noEmit`, `bun test` (all touched test files + full suite at the end).

Owner (manual, production build or `bun run start`, not `bun run dev`):
1. Chrome DevTools > Performance: record 10s of orbiting a heavy mesh. Expect no long tasks after load, frame times steady, no canvas resize churn.
2. React DevTools Profiler, "Highlight updates", empty workspace, 30s idle: MeshViewer/ViewportToolOverlay do not flash on 5s telemetry ticks.
3. Start a generation job: no commit storm in the viewport every 1.2s.
4. Network tab: `/api/v1/system/stats` still fires every ~5s from both existing pollers (PROTECTED check), no jsdelivr/gstatic Draco requests.
5. Open/close MeshOrientationModal several times: GPU memory does not climb.

## 7. DEFINITION OF DONE

- All Group A to D tasks implemented or explicitly reported as skipped with reason.
- Protected telemetry polling verified unchanged (diff shows no edits to the protected lines, or only edits that keep behavior identical).
- `bun run tsc --noEmit` and `bun test` green.
- AGENTS.md 10-check audit run, final A/B/C report delivered.
- Docs synced (Section 8).
- Pushed to `origin dev`.

## 8. DOCUMENTATION SYNC (FINAL STEP, MANDATORY)

- `Docs/ARCHITECTURE.md`: context split + hook map, "telemetry stays in provider, only system context subscribes", Draco preview disabled flag, vendored decoder path, pixel-ratio adaptation rules.
- `Docs/CHANGELOG.md`: one entry per group commit.
- `Docs/TASKS.md`: mark this block done, move unfinished items (D6, any skipped) to backlog.
- `Docs/MISTAKES.md`, append (1-2 lines each):
  1. Never merge unrelated, frequently-changing state into one React context.
  2. Never sample frame time across idle gaps in an on-demand renderer; never resize the canvas per frame.
  3. Never run heavy geometry encode on the main thread; no CDN-loaded runtime codecs in a self-hosted app.
  4. Never remove or retime the 5s GPU/VRAM telemetry polling (USER-BAN).

## 9. BACKLOG (NOT NOW)

- Optional later, only with owner approval: backend-generated Draco/meshopt preview GLB at job completion (replaces browser encode).
- Optional later: split `MeshViewer.tsx` (2228 lines) into loader / lighting / shading modules for maintainability.
- Optional later: auto-disable full-triangle wireframe overlay above a triangle threshold (dense mesh wireframe is heavy).

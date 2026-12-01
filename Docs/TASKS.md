# Active Task Tracker

> **Updated:** 2026-12-01  
> **Active Task:** `ui refator` (Phase: Audit & Plan — awaiting approval before edits)  
> **Rule:** `Docs/TASKS.md` <= 150 lines; active work only.

## 1. Active Task: `ui refator` — Reference Color & Surface Alignment

**Goal:** Align ForMesh3D workspace panels, mesh viewer, buttons, borders, and active/selection states with the extracted Tripo Studio reference palette (`uploaded_media_1796114446079.jpg`), using `app/globals.css` CSS tokens (`Docs/DESIGN.md` authority) with zero isolated one-off hex literals.

### Extracted Reference Color Palette (Visual Estimates — PIL not installed for pixel sampling)

| Role | Ref Hex (Est.) | Ref HSL (Est.) | Target `app/globals.css` Token |
|---|---|---|---|
| Outer shell / header / rail | `~#0E0F13` – `#14151A` | `228 14% 7–9%` | `--background` / `--surface-0` (`228 10% 6%`) |
| Panel cards (`Generate`, `Assets`, `Property`) | `~#1B1C22` | `228 11% 12%` | `--card` / `--surface-1` (`228 10% 10%`) |
| Nested cards & floating pills | `~#22232A` – `#24252D` | `228 11% 15–16%` | `--popover` / `--surface-2` (`228 10% 13.5%`) |
| Raised surfaces / hover chips | `~#2B2D36` | `228 11% 19%` | `--surface-4` (`228 10% 22%`) |
| Borders & hairline dividers | `~#2E303A` | `228 11% 20%` | `--border` (`228 10% 17%`) |
| Viewport radial backdrop | `~#2E3036` → `#16171C` | `225 8% 20%` → `228 12% 10%` | Viewport canvas gradient |
| Primary CTA (`Generate`) & active tool | `~#F5C736` (ink `#111215`) | `45 91% 59%` | `--primary` (`44 90% 61%`) |
| Export CTA & active upload/card border | `~#6155F5` / `~#5E54E8` | `244 89% 65%` | `--accent` / `--selection` (`241 73% 63%`) |
| Inverted active segmented pill (`HD Model`) | `~#F5F5F7` (ink `#141519`) | `240 11% 96%` | `--foreground` / `--background` |
| Primary / secondary / muted text | `~#F4F4F6` / `#A1A4B0` / `#6E717D` | — | `--foreground` / `--muted-foreground` |

### Audit Findings (Current Codebase)

1. **`app/globals.css`**: Core `--surface-0..4`, `--primary`, `--accent`, `--selection`, `--border` already match the reference hue (`228`) and dual-accent structure (gold + indigo-violet), but panel contrast (`10%` vs `12%` lightness) and viewport radial gradient need tuning.
2. **`features/workspace/components/GlowButton.tsx`**: Hardcodes hex colors (`#F9CF00`, `#8B5CF6`, `#6366F1`, `#F43F5E`, `#EF4444`) instead of CSS variables.
3. **`TopHeader.tsx` & `LeftNavigation.tsx`**: Mix `bg-[hsl(var(--surface-0))]` with `bg-white/[0.04]` / `border-white/[0.08]` instead of semantic surface/border tokens.
4. **`GeneratePanel.tsx` & `RightAssetsPanel.tsx`**: Active upload frame and selected asset cards should consistently use `--selection` / `--accent`, and primary action CTAs `--primary`.
5. **`MeshViewer.tsx` & `ViewportToolOverlay.tsx`**: Align viewport radial backdrop (`#2E3036` → `#16171C`), floating pill docks (`--surface-2`), and Export CTA (`--accent`).

### Implementation Plan (`ui refator`)

- [ ] **Step 1 — Tokens (`app/globals.css`, `Docs/DESIGN.md`)**: Tune `--surface-0..4`, `--border`, `--primary`, `--accent`, `--selection`, and viewport gradient tokens to match the extracted palette while preserving contrast (>= 4.5:1 text, >= 3:1 UI).
- [ ] **Step 2 — Shared Primitives (`GlowButton.tsx`, `components/ui/`)**: Replace hardcoded hexes in `GlowButton.tsx` with `hsl(var(--...))` tokens.
- [ ] **Step 3 — Shell & Navigation (`TopHeader.tsx`, `LeftNavigation.tsx`, `RightWorkspacePanel.tsx`)**: Unify header, rail, and tab surfaces/borders to `--surface-0..2` and `--border`.
- [ ] **Step 4 — Panels (`GeneratePanel.tsx`, `RightAssetsPanel.tsx`, `RightPropertyPanel.tsx`, specialist panels)**: Align upload dropzone border (`--selection`), inverted segmented pills, gold `Generate` CTA (`--primary`), and asset selection glow.
- [ ] **Step 5 — Mesh Viewer (`MeshViewer.tsx`, `ViewportToolOverlay.tsx`)**: Apply radial viewport backdrop, floating dock surfaces (`--surface-2`), and indigo-violet `Export` CTA (`--accent`).
- [ ] **Step 6 — Verify**: Run `bun run test`, `bun run lint`, `bun test`, `bun run build`, and visually check contrast/focus states.

## 2. Retained Project Follow-ups

- [ ] Keep Direct3D-S2 disabled until refiner, VAE decode, and final mesh extraction produce valid geometry end-to-end.
- [ ] Record full GPU validation for each supported model; CPU CI does not certify GPU inference.
- [ ] Validate ARDY coordinate handedness and translation units against real checkpoint output.
- [ ] Complete `P0–P7` API/persistence compatibility cleanup only when explicitly scheduled.

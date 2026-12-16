# UI/UX Design Specification (`BakePanel` + `ExportModal` Engine Pack)\n\n> Implementation status: the Bake panel and Game Engine Pack UX described here are shipped in `v2.0.1`. `Docs/DESIGN.md` records the current shared workspace design rules.

Guided by Anthropic `frontend-design` + `Docs/DESIGN.md` tokens (`--surface-0/1/2/3`, `#f9cf00` primary yellow, crisp sans headings + `tabular-nums` monospace telemetry). Zero AI-slop gradient washes, zero tracked ALL-CAPS eyebrow clutter above every label, sentence-case active copy, and strict restraint.

---

## 1. Visual Direction & Design Principles

- **Studio Craft Aesthetic:** Both `BakePanel` and `ExportModal` sit seamlessly inside ForMesh3D's dark technical CAD workspace. Structural borders (`border-[hsl(var(--border))]`), compact readouts (`tabular-nums`), and semantic color-coding (`#f9cf00` primary actions, emerald `#3fdd78` validated states, amber warnings, rose errors) guide eye flow without decorative chrome.
- **Clarity Over Jargon:** Label controls by what the artist controls ("High-poly source", "Low-poly target", "Target engine") rather than internal implementation names. Use active verbs ("Bake Textures", "Export Unreal 5 Pack").
- **Non-Destructive Confidence:** Previewing baked textures (`Preview Baked` toggle) swaps the viewport preview URL temporarily without mutating canonical asset selection or source meshes.

---

## 2. Main Panel Wireframe (`BakePanel.tsx` → `/workspace/bake`)

Fits `1440×900` right/left studio sidebar (~`256px` panel width) cleanly without forced horizontal overflow or clipped labels (`whitespace-normal` on pills/buttons):

```text
┌──────────────────────────────────────────────┐
│ [Icon] Texture Baking            [Blender 4] │
│ Bake high-poly detail onto low-poly UVs      │
├──────────────────────────────────────────────┤
│ Low-poly target (UVs required)               │
│ [thumbnail] warrior_LOD1.glb   [Switch]      │
│ 8,420 tris · UV0 Ready (0.01..0.99)          │
├──────────────────────────────────────────────┤
│ High-poly source                             │
│ [warrior_source.glb (188,526 tris)      ▾ ]  │
│ Ratio: 22.4x detail reduction · Bounds match │
├──────────────────────────────────────────────┤
│ Maps & packing                               │
│ [x] Normal Map   [x] Ambient Occlusion       │
│ [x] Curvature    [ ] Color Transfer          │
│ [x] Pack ORM (R:AO G:Rough B:Metal)          │
├──────────────────────────────────────────────┤
│ Resolution: [ 512 ] [ 1K ] [ 2K ] [ 4K ]     │
│ Quality:    [ Fast ] [ Balanced ] [ High ]   │
│                                              │
│ [⚙ Advanced Bake Settings               > ]  │
│                                              │
│ [ ✨ Bake Textures                        ]  │
├──────────────────────────────────────────────┤
│ Result · v001                   [Validated]  │
│ [Normal] [AO] [Curv] [ORM]  (mini swatches)  │
│ 2048px · 1.2% ray miss · 3.8 MB · 18.4s      │
│ [ 👁 Preview Baked ]                         │
└──────────────────────────────────────────────┘
```

### Key `BakePanel` Interaction Rules
1. **Zero UV Guard:** If selected low-poly mesh lacks `UV0`, replace maps controls cleanly with an actionable notice: `"This mesh has no UV coordinates yet. Run Smart UV first to unwrap before baking."` + one secondary action button `"Open Smart UV"` (navigates to `/workspace/smart-uv` keeping active asset selected!).
2. **High/Low Pair Auto-Match:** If active asset is an `LOD1..3` or `retopology`/`uv` derived asset, auto-select its lineage `source_asset_id` as **High-poly source**! If active asset is the root high-poly mesh (`188k`), auto-pick latest retained `LOD1` or `Retopo` asset as Low-poly target when available (or prompt user clearly to pick/generate one - never silently bake high-poly onto itself unless intentionally checked!).
3. **Preview Toggle:** `"Preview Baked"` loads `bake/vNNN/baked.glb` into viewer overlay/preview slot (`useViewerStore`) without changing `currentAsset` or source SHA. Toggle off restores original material instantaneously.
4. **Tool Results Integration:** Bottom-dock `Tool Results` adds `"Bake"` category displaying baked map + GLB versions scoped to the source/target pair.

---

## 3. Advanced Flyout (`BakeAdvancedFlyout.tsx`)

Reuses shared `AdvancedSettingsFlyout` (`role="dialog"`, `Escape` focus return, `SimpleTooltip label={...}`, local numeric draft + blur flush + stale timer cancel on source/preset switch):
- **Ray & Cage Casting:**
  - `Normal space`: `OpenGL (+Y - glTF / Unity / Godot)` | `DirectX (-Y - Unreal Engine)`
  - `Cage extrusion`: slider + numeric input (`normalized bbox fraction`, e.g. `0.02`, range `0.001..0.25`)
  - `Max ray distance`: slider + numeric input (`normalized bbox fraction`, e.g. `0.08`, range `0.005..0.5`)
  - `UV bleed margin`: slider + numeric input (`px`, range `2..64`)
- **Pass Quality:**
  - `AO samples`: (`8..128`, disabled with clear hint when `AO` unchecked)
  - `AO distance`: (`bbox fraction`, disabled when `AO` unchecked)
  - `Curvature contrast`: (`0.5..4.0`, disabled when `Curvature` unchecked)
  - `Normal precision`: `8-bit PNG` | `16-bit PNG`
- Preset mutation marks **`Custom`** pill; **`Reset to Balanced`** resets full config & drafts cleanly without touching running jobs.

---

## 4. `ExportModal.tsx` - Game Engine Pack Mode (Single Entry Point Preserved)

Inside existing `ExportModal.tsx`, evolve the top segmented mode strip cleanly:

`[ Individual Mesh ]   [ Game Engine Pack ]   [ Workspace Archive ]`

```text
┌──────────────────────────────────────────────────────────┐
│ Export                                              [×]  │
│ Export single meshes, game-engine packs, or archives.    │
├──────────────────────────────────────────────────────────┤
│ [ Individual Mesh ] [ Game Engine Pack ] [ Workspace ]   │
├──────────────────────────────────────────────────────────┤
│ Target Engine                                            │
│ ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────┐  │
│ │ Unreal 5   │ │ Unity      │ │ Godot 4    │ │ glTF   │  │
│ │ FBX + DX   │ │ GLB/FBX    │ │ GLB Native │ │ Raw    │  │
│ └────────────┘ └────────────┘ └────────────┘ └────────┘  │
│                                                          │
│ Active conventions: +Z Up · cm · UCX_ hulls · DirectX -Y │
├──────────────────────────────────────────────────────────┤
│ Include in package                                       │
│ [x] Base Visual / Baked Mesh (warrior_baked_v001.glb)    │
│ [x] LOD Chain (LOD1, LOD2, LOD3 found)                   │
│ [x] Collision Geometry (48 convex hulls · v001)          │
│                                                          │
│ Prep & optimization                                      │
│ Pivot: [Bottom-Center (Ground) ▾]   Tex Cap: [2048px ▾]  │
│ Scale height (m): [ Keep orig ] or [ 1.80 ]              │
│ Format: [ FBX (UE5 LodGroup) ]  Pack ORM: [On]           │
│                                                          │
│ [ Export Game Engine Pack (.zip)                       ] │
└──────────────────────────────────────────────────────────┘
```

### UI Rules Inside `ExportModal.tsx`
- Zero duplicate controls in `BakePanel`, `LODPanel`, or `CollisionPanel`.
- Disabled toggles (`LOD Chain` disabled with subtle badge `"No LODs saved"` when absent; `Collision` disabled `"No collision saved"` when absent) tell the truth - never pretend missing artifacts will be packed!
- `Asset Name` input sanitizes cleanly (`A-Za-z0-9_-`, auto-defaulted from asset name).
- Export button prevents double-click via `exportLockRef` + loading state `"Packaging Unreal 5 Bundle..."`.
- Responsive on narrow `375×812` mobile screens (`grid-cols-2` engine selector, `max-h-[85vh] overflow-y-auto` dialog body).

# TASKS.md — Rig Mode: click-to-add bones, humanoid mapping, free animation library

> Single source of truth for this feature. The coding AI MUST read this whole file before touching code, then write its own plan into Section 9 (Phase 0). Nothing is implemented before Section 9 is filled.
> Date written: 2026-12-05. Facts marked **[VERIFY]** came from web docs/forums or general knowledge and must be re-checked against the installed code/versions before relying on them.

---

## 0. AGENT OPERATING RULES (follow exactly)

### 0.1 Role
Senior Three.js / React Three Fiber rigging-tools engineer working in a Next.js 16 / React 19 / Zustand / Bun codebase. Browser-only, CPU-only, zero-cost, premade open-source only.

### 0.2 Startup & initialization verification (mandatory first step)
- Read `scripts/setup.sh`, `scripts/start.sh`, `Dockerfile` (read-only check).
- Confirm this feature adds ONLY frontend dependencies via bun (ideally none), no git submodules, no new setup/start steps, no Python deps, no backend model.
- Confirm the 1-click flow and the manual `start.sh` / `stop.sh` in-container flow stay unchanged. If anything conflicts, STOP and report in 2 lines.
- Feature must work on CPU-only installs (no GPU code path).

### 0.3 Context-reading rules (NO full project scan)
Do NOT scan the repo. Read in this order: `AGENTS.md`, `Docs/MISTAKES.md`, this file, `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md`, `Docs/DECISIONS.md`, `Docs/MEMORY.md`. Then open ONLY: the viewer component + its store, the `/animation` page rig flow, `package.json` (three version). Follow `AGENTS.md` for branch, delivery format (e.g. zip of modified files) and the Task Lifecycle Gate.

### 0.4 Output & token-optimization rules
- Zero conversational filler. No empty newlines, no excess whitespace, no re-printing unchanged code.
- Output ONLY diffs / targeted snippets with exact file paths.
- Design or root-cause note: max 1–2 short sentences.
- Ambiguity: state a one-line assumption, proceed. Do not ask the user unless a hard constraint (Section 1.2) would be broken.

### 0.5 Batch discipline
Work in the 3 batches of Section 8. After each batch: run checks, update docs (Section 11), run the `AGENTS.md` post-implementation audit, give the A/B/C report, then STOP and wait for the user to say "next".

---

## 1. GOAL AND CONSTRAINTS

### 1.1 Goal (what the user wants, in plain words)
In the existing 3D viewer the user picks a mesh and enters **Rig Mode**:
1. Clicks an **Add Bone** button, then clicks on the mesh/viewport with the mouse — a bone appears there. Can add as many bones as wanted.
2. Clicks a bone and presses a **Delete Bone** button (or the Delete key) — it is removed.
3. Moves/renames bones, optionally gives each bone a **humanoid role** (Hips, LeftUpperArm, …).
4. Presses **Bind** — the mesh gets skin weights so it deforms with the bones (CPU, in browser).
5. Picks a **free animation** from a bundled CC0 library and sees it play on THEIR bones (retarget).
6. Exports a rigged GLB (skeleton + chosen clips) to use in Godot / Unity / Unreal.

User is a game developer; the target is a free "Mixamo-like" flow inside ForMesh3D.

### 1.2 Hard constraints (never break)
- NO Blender, NO Python, NO GPU/VRAM, NO new AI model or weights, NO cloud or paid API.
- Premade open-source building blocks first; only thin glue code.
- Never modify or overwrite `master/source.glb` (immutable master). Never change the existing per-job storage structure (`master/`, `game_ready/`, `lods/`, `collision/`, `textures/`, `previews/`, `metadata/`). v1 export = browser download only.
- UI: use the project's own CSS tokens/colors (`Docs/DESIGN.md`); do not invent a palette. Premium-SaaS look, self-hosted tool.
- Do not touch SkinTokens/ARDY adapters or the existing auto-rig endpoint in this task.
- Do not upgrade `three` or add dependencies silently; if needed, justify in the plan and list it in the docs.

### 1.3 Non-goals (v1)
Auto-rig pill (GPU SkinTokens), weight painting, mirror/symmetry, IK, quadruped retarget, saving rig into job storage, ARDY motion retarget, facial rigs. See Section 10 backlog.

---

## 2. RIGGING AND ANIMATION CONCEPTS (read so you do not implement it backwards)

- **Bone (three.js)**: `THREE.Bone` is a joint/node (position + quaternion + parent). It has NO length. A "bone" in Blender (head→tail) is drawn by `SkeletonHelper` as a line from a joint to its child. A leaf joint has no visible tail.
- **Skeleton**: ordered `bones[]` + `boneInverses[]` (inverse bind matrices). `SkinnedMesh` stores per vertex `skinIndex` (4 bone indices) and `skinWeight` (4 weights). Indices refer to positions in `skeleton.bones`. **Deleting or inserting a bone changes indices → v1 rule: every Bind recomputes the whole skin from scratch** with the current bone array. Do not try to patch old indices.
- **Bind pose / rest pose**: pose at the moment of binding. `skeleton.calculateInverses()` after the bones are placed; call `mesh.bind(skeleton)` accordingly. Editing bone positions AFTER Bind without re-Bind distorts the mesh — show a "needs re-bind" badge.
- **Skin weights**: per-vertex influence of up to 4 bones, summing to exactly 1. Default three.js skinning uses 4 influences, so cap at 4 **[VERIFY: installed three version]**.
- **Distance-based weights (v1 algorithm)**: for each vertex, distance to each bone *segment* (parent joint → child joint; point distance for leaf joints); take the 4 nearest bones; weight ∝ 1/(d^p + eps) (p≈3, tunable); normalize. Known weakness: ignores mesh topology, so nearby limbs/torso can leak influence. Label the result "Basic weights" in UI. Better method (volumetric heat diffusion) is backlog.
- **Animation clip**: `AnimationClip` = tracks keyed by **bone name** (e.g. `Hips.quaternion`). A clip plays on any skeleton that has bones with the same names. Different names or hierarchy → need **retargeting**.
- **Retargeting**: transferring motion from a source skeleton (the library rig) onto a target skeleton (the user's bones) via a **bone name map** (target name → source name), plus hip/scale handling.
- **Why retarget can look wrong** (most important pitfalls): (1) rest poses differ (T-pose vs A-pose); (2) bone local axes differ — user-clicked bones have world-aligned axes, library bones are oriented along limbs, causing twisted/rotated limbs; (3) different body proportions → hip translation scale; (4) clips with root motion drift the character; (5) Euler vs quaternion: always use quaternions; (6) unit/scale mismatch (cm vs m); (7) Y-up (glTF) vs Z-up sources.
- **Unmapped bones** (tail, cape, extra fingers): receive no animation; they stay at rest pose and follow their parent. Never map by array index.
- **Humanoid roles**: a stable vocabulary so any user skeleton can be mapped. Use Godot's humanoid naming as role IDs **[VERIFY]**: Hips, Spine, Chest, UpperChest (optional), Neck, Head, Left/RightShoulder, Left/RightUpperArm, Left/RightLowerArm, Left/RightHand, Left/RightUpperLeg, Left/RightLowerLeg, Left/RightFoot, Left/RightToes (fingers optional, later).
- **Engine-side retarget**: Unity (Avatar auto-map) and Godot (BoneMap / SkeletonProfileHumanoid) retarget humanoids themselves when bone names follow a known convention. So export naming matters more than in-app retarget (see Section 4, Mixamo preset).
- **glTF export**: rigged GLB must contain skin (joints + inverse bind matrices), `JOINTS_0/WEIGHTS_0`, node hierarchy and the chosen animations. Verify the exported file re-loads in the viewer with the skeleton intact.

---

## 3. RESOURCE REGISTER (what we found, what each is for, how to use, how NOT to use)

### 3.1 USE in this task
| # | Resource | What it is | Role in this task | How to use | Do NOT |
|---|---|---|---|---|---|
| R1 | three.js core: `Bone`, `Skeleton`, `SkinnedMesh`, `SkeletonHelper` | Built-in rigging primitives | Data model + bone overlay | Build bones as `THREE.Bone`, show with `SkeletonHelper` (or own small overlay) | Do not write a custom skinning shader |
| R2 | three.js addon `TransformControls` | Move/rotate gizmo | Move selected bone | Attach to selected bone's object | — |
| R3 | three.js addon `GLTFExporter` / `GLTFLoader` | GLB export / import | Rigged GLB export, reload check | Export skeleton + chosen clips | Do not export via backend/Blender |
| R4 | three.js addon `SkeletonUtils` (`retarget`, `retargetClip`) | Official retarget helper. Options include `names` (target→source bone map), `getBoneName`, `hip`, `hipInfluence`, `scale`, `fps`, `useFirstFramePosition`, `localOffsets`, `hipPosition` **[VERIFY against installed version]** Docs: https://threejs.org/docs/pages/module-SkeletonUtils | In-app retarget preview | Build `names` from roles; set source `hip`; compute `scale` = target hip height / source hip height | Do not hand-write a retargeter. Output clip may need the mixer root to be an ancestor of the skinned mesh — read docs |
| R5 | **Quaternius Universal Animation Library — Standard** (CC0). Sources: https://quaternius.itch.io/universal-animation-library , https://opengameart.org/content/universal-animation-library , https://quaternius.com/packs/universalanimationlibrary.html | Free humanoid animation kit on one universal rig; Standard free version has ~45 animations (full 120+ is paid); CC0 = free for commercial use, no credit needed | The "Mixamo-like" free clip library | Download Standard, bundle needed GLB(s) as static assets, load character+clips as the retarget SOURCE | Do not bundle the paid Source/Pro packs. Check asset size first; if large (>~20 MB) report instead of committing. Record source + CC0 in the third-party license doc |

### 3.2 REFERENCE ONLY (read for ideas, do not copy code)
| Resource | Why | Rule |
|---|---|---|
| **PolyEcho** https://github.com/CharmingBlaze/polyecho (Vue 3 + Three.js) | Has bone extrusion, parenting, symmetrize, distance-based 4-influence skinning, GLB export — closest UX/logic reference | Different framework (Vue). **Licence unverified [VERIFY]** → do NOT copy code until licence is confirmed permissive; otherwise reimplement from scratch |
| **Poseforge** https://github.com/wolfgangjblack/poseforge (MIT, Next.js 15, React 19, three.js) | Same stack; pose editor with gizmo + bone panel — UI structure reference | Ignore its Meshy cloud rigging. If code is reused, keep MIT notice |
| three.js forum — weights: https://discourse.threejs.org/t/programmatic-bone-weight-calculation-in-2023/57067 | Confirms no ready JS auto-skin lib; distance formula is "not great" | Context for the "Basic weights" label |
| three.js forum — retarget bugs: https://discourse.threejs.org/t/fixing-skeletonutils-retarget-and-retargetclip-functions/65149 | Reports retarget/retargetClip giving odd results even between identical models | Reason for the EARLY GATE (Batch 3) |
| sketchpunklabs auto-skinning https://sketchpunklabs.github.io/autoskinning ; Wolfire volumetric heat diffusion https://www.gamedeveloper.com/programming/volumetric-heat-diffusion-skinning | Better weight algorithms (voxel/heat diffusion) | Backlog only |
| Cinevva animation tool https://app.cinevva.com/tools/animations | Proof that CC0 library retargeting works in-browser | Closed tool; do not copy, do not call |

### 3.3 EXISTING in repo (do not change here)
- SkinTokens auto-rig (GPU, ~14 GB) via `/api/v1/auto-rigging/generate-rig`, ARDY motion (CPU). Only READ their output format (bone names, hierarchy, scale) so Rig Mode can later open their results. Do not modify.

### 3.4 REJECTED by the user (never use or suggest)
ComfyUI (any), hosted/cloud APIs (Rodin, Meshy, Tripo, PicoBerry, Loopcut, ohao/MoGen3D), Blender or Blender add-ons (incl. KBS-DEV Retarget), mesh-editing models (VoxHammer, CraftMesh), anything needing VRAM for this feature.

### 3.5 Other findings — BACKLOG, NOT part of this task (do not implement)
Z-Image-Turbo text→image front-end for text-to-3D; Hi3DGen adapter (sharper geometry); P3-SAM (Hunyuan3D-Part) for Segment page; SAM 3D Objects; ttyd/frontail for Admin Logs; gltf-transform compression; Apprise/ntfy notifications; CHORD / StableMaterials PBR materials; UniRig / RigAnything (GPU rigging).

---

## 4. DESIGN DECISIONS (already made — follow)

1. **Where**: frontend only. No new backend endpoint in v1. Agent finds the right folders by reading docs (do not assume paths).
2. **State**: Zustand `rigStore` — `bones: {id, name, parentId, position(local), role|null}[]`, `selectedId`, `mode`, `needsBind`, undo/redo stacks (snapshots of `bones`). Three objects are derived from this state.
3. **Add Bone**: click a point on mesh surface (raycast) → new bone at hit point; parent = currently selected bone, else it becomes root. If no hit, place on the camera ray at the mesh bounding-box depth.
4. **Delete Bone**: removes the bone; its children are re-parented to the deleted bone's parent (or become roots). Button + Delete key. Undo supported.
5. **Unlimited bones**: no hard cap; Bind uses 4 nearest, so performance scales with bones×vertices — spatial pruning or worker handles big meshes.
6. **Existing skeleton on the mesh** (e.g. from SkinTokens): Rig Mode may load it as editable bones; Bind always recomputes all weights (old weights discarded) in v1.
7. **Bind**: CPU, in a Web Worker above a vertex threshold (agent picks, documents it); transferable typed arrays; progress + cancel; UI never blocks.
8. **Mixamo naming preset** (export option): map role → Mixamo name (e.g. Hips→`mixamorigHips`, Spine→`mixamorigSpine`, Chest→`mixamorigSpine1`, UpperChest→`mixamorigSpine2`, UpperArm→`mixamorigLeftArm`, LowerArm→`mixamorigLeftForeArm`, Hand→`mixamorigLeftHand`, UpperLeg→`mixamorigLeftUpLeg`, LowerLeg→`mixamorigLeftLeg`, Foot→`mixamorigLeftFoot`, Toes→`mixamorigLeftToeBase`). three.js strips `:` from node names, so the colon-less form is the one that survives **[VERIFY]**. Make presets a small table so Godot/Unreal presets can be added later. "Custom (as typed)" is the default.
9. **Retarget (optional layer)**: `names` map built from roles; auto-fill by role; unmapped = rest; "In place" toggle strips root translation; rest-pose mismatch warning.
10. **Export**: browser download of GLB (skeleton + selected clips). No storage write in v1 (would change job structure — needs user approval later).

---

## 5. UX SPEC (shapes and logic; colors from project CSS)
- Viewer toolbar gets a **Rig** toggle. Rig panel (docked): [Add Bone] [Delete Bone] [Bind] [Export GLB], bone tree list (select/rename/role dropdown/visibility), undo/redo, "needs re-bind" badge, "Basic weights" note.
- Add Bone is a mode: cursor changes, each click adds a bone, Esc exits.
- Selected bone: highlighted + TransformControls gizmo. Orbit controls disabled while dragging the gizmo.
- Animation tab (Batch 3): library list with search, Play/Pause, "In place" toggle, mapping table (bone ↔ role ↔ source bone), warnings.
- Empty/error states: no mesh selected, mesh too heavy, bind failed, retarget unavailable.
- Keyboard: Delete = remove bone, Ctrl/Cmd+Z / Shift+Z = undo/redo, Esc = leave add mode.

---

## 6. GUARDRAILS — COMMON WRONG TURNS (do not do these)
1. Do not use Blender, Python, a GPU model or any cloud service anywhere in this feature.
2. Do not edit `master/source.glb` or the job storage layout.
3. Do not map bones by index, and do not rename bones silently — always show the mapping.
4. Do not store more than 4 influences per vertex; do not skip normalization (sum must be 1 ± 1e-5).
5. Do not patch old `skinIndex` after a bone delete — recompute on Bind.
6. Do not promise perfect weights; keep the "Basic weights" label.
7. Do not copy PolyEcho code before its licence is verified.
8. Do not auto-upgrade `three`, add heavy deps, or add a new setup step.
9. Do not implement backlog items (Section 3.5) or the auto-rig pill.
10. Do not invent UI colors; no new design tokens without need — document any.
11. Do not print whole files; diffs only.
12. If retarget is visibly broken at the early gate, STOP retarget work and keep only the Mixamo naming export (Section 4.8).

---

## 7. ACCEPTANCE CRITERIA (definition of done)
- Batch 1: add/delete/select/move/rename/role/undo/redo work with ≥100 bones without UI lag; delete re-parents children; helper overlay matches state; unit tests pass.
- Batch 2: Bind completes for a ≥200k-vertex mesh without freezing UI; every vertex has ≤4 influences and weights sum to 1; moving a bone after Bind deforms the mesh; exported GLB re-loads with intact skeleton; Mixamo naming option works.
- Batch 3: library clip plays on a user rig through role mapping; unmapped bones stay at rest; "In place" works; rest-pose warning shown; export includes chosen clips; early gate result recorded in Section 9.
- Always: `bun test`, `bun run lint`, `npx tsc --noEmit` green; no backend change; CPU-only works; docs synced.

---

## 8. TASK LIST (execute in order; tick boxes as done)

### Phase 0 — Understand and plan (NO code)
- [ ] Complete 0.2 startup verification.
- [ ] Read per 0.3. Locate: viewer component + store, `/animation` rig flow, how GLB is loaded, three version and available addons, test setup, CSS tokens.
- [ ] Verify every **[VERIFY]** item; record results in Section 9.4.
- [ ] Fill Section 9 completely (plan, file list, risks). Self-review against Section 6. Then proceed to Batch 1.

### Batch 1 — Bone editor
- [ ] `rigStore` + pure helper functions (add, delete+reparent, rename, role, undo/redo).
- [ ] Rig Mode UI: toolbar toggle, panel, bone tree, Add/Delete buttons, shortcuts.
- [ ] Raycast add, TransformControls move, overlay, selection.
- [ ] Unit tests for pure helpers. Docs sync. A/B/C report. STOP.

### Batch 2 — Bind and export
- [ ] Skin-weight computation (segment-distance, 4 influences, normalized) as a pure function + worker wrapper with progress/cancel.
- [ ] Build `Skeleton`/`SkinnedMesh`, bind, "needs re-bind" logic, load existing skeleton if present.
- [ ] GLB export (skeleton, skin) + download + reload verification; Mixamo naming preset.
- [ ] Tests: weights sum/influence cap, naming map, delete-reparent. Docs sync. A/B/C report. STOP.

### Batch 3 — Animation library and retarget
- [ ] Verify licence/size of Quaternius UAL Standard; bundle needed GLB(s) + license note.
- [ ] Inspect UAL rig: bone names, rest pose, scale, root motion; record in Section 9.4.
- [ ] Animation tab: list, play/pause, role-based `names` map, mapping table, "In place", scale from hip height, rest-pose warning.
- [ ] **EARLY GATE**: test `retargetClip` on 2 clips with a humanoid rig made in Rig Mode. Record result. If broken → apply guardrail 12 and skip the in-app retarget UI.
- [ ] Export with chosen clips baked in. Tests for map building. Docs sync. A/B/C report. STOP.

---

## 9. AGENT PLAN (Phase 0 output — the AI fills this BEFORE coding)

### 9.1 Existing code map
(viewer component, store, `/animation` flow, loaders, test setup, CSS tokens — with file paths)

### 9.2 Proposed file list
(new files / modified files, one line each)

### 9.3 Data model, algorithms and risks
(rigStore shape, bind pipeline, worker threshold, retarget pipeline, risks + mitigations, deviations from this file with reason)

### 9.4 Verification results ([VERIFY] items)
(three version and addon availability; retarget option names; role names; Mixamo name form; UAL bone names/rest pose/size/licence; PolyEcho licence; ARDY/SkinTokens output skeleton format)

### 9.5 Early gate result
(Batch 3: retarget works / partially / broken + decision)

---

## 10. BACKLOG (separate tasks, not now)
Auto-rig pill using existing SkinTokens endpoint (GPU-only, optional) · better weights (volumetric heat diffusion) · mirror/symmetry · weight painting · auto-orient bones along children · save rig into job storage (needs user OK) · ARDY motion retarget · quadruped support · text-to-3D (Z-Image) · Hi3DGen · P3-SAM · gltf-transform · log viewer (ttyd/frontail) · notifications · PBR materials (CHORD).

---

## 11. AUTOMATIC DOCUMENTATION SYNC (final step of every batch)
Output exact md patches for: `README.md` (feature line), `Docs/TASKS.md` (tick this file's boxes / merge), `Docs/CHANGELOG.md`, `Docs/MEMORY.md`, `Docs/DECISIONS.md` (new ADR: browser-only rigging, distance weights, CC0 library, retarget decision + early-gate outcome), `Docs/ARCHITECTURE.md`, `Docs/DESIGN.md` (new components), third-party license doc (three.js, Quaternius CC0, any reused MIT code), `Docs/MISTAKES.md` (only if a mistake occurred). Then run the `AGENTS.md` 10-check audit and give the final A/B/C report.
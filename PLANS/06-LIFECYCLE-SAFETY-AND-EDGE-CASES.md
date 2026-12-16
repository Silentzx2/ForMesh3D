# Operation Lifecycle, Implicit State Machines, Security & Failure Handling\n\n> Implementation status: the lifecycle and safety design described here is implemented in `v2.0.1`. Current service and scheduler code remain authoritative.

---

## 1. Explicit State Machines (No Boolean Soup)

### Bake Lifecycle FSM
| Domain | States | Trigger & Guard |
|---|---|---|
| Source pair readiness | `empty` \| `single_only` \| `missing_uv` \| `ready` \| `unsupported` | `ready` requires persisted high + persisted low in same workspace, valid finite bounds, overlapping bboxes, and `UV0` on low-poly |
| Subprocess cancel | `idle` → `cancelling` → `cancelled` | UI waits cleanly on scheduler `cancelled` acknowledgement (`activeTask` state); never shows cancelled optimistically before `/cancel` succeeds |
| Worker cancellation | Running → `InterruptedError` | Linux `PR_SET_PDEATHSIG` kills Blender on worker death + `1.0s` read-only `sqlite3 ?mode=ro` query stops Blender cleanly within ~1s without DB write spam |
| Staging publish | `staging` → `qa_checked` → `published` \| `failed` | Only QA-valid `bake/.staging_<op_id>/` promotes atomically to `bake/vNNN/`; previous valid bake stays active on failed regeneration |
| Preview state | `off` \| `loading` \| `active` \| `error` | Stored separately in `useViewerStore` (`bakedPreviewUrl`, `bakedPreviewTargetId`, `bakedPreviewVisible`); cleared on source switch |

### Engine Export FSM
| State | Trigger & Guard |
|---|---|
| `idle` → `validating` → `packaging` → `downloading` → `idle` \| `error` | Synchronous `exportLockRef` prevents double submits; switches to `error` with actionable text (never clears selected preset/files on failure) |

---

## 2. Geometry & Edge-Case Failure Matrix

| Edge Case | Detection & Safe Behavior |
|---|---|
| Low-poly has **no UV map** | Capability & `POST /api/v1/bake` block up front with `LOW_POLY_NO_UV`; UI offers direct 1-click switch to `Smart UV` |
| High-poly == Low-poly same asset selected | UI blocks accidental identical asset selection cleanly (`"Choose a distinct high-poly source or target low-poly mesh"`) |
| High-poly and Low-poly **bounding boxes disjoint** (moved/misaligned origin or completely different scale) | Capability warns if IoU `< 0.1` or scale differs `> 3x`; fails preflight if boxes have zero overlap after scale alignment check |
| Dense `100k–200k+` high-poly sculpt (`civitai_man0` `188k` tris) | Cycles `BVH` builds fast in Blender 4.0.2 C++ (`O(N log N)`), unlike CoACD MCTS, and normal/curvature passes use low sample counts (`1–4` samples) while AO samples use bounded BVH ray distance (`ao_distance`); set `BAKE_TIMEOUT_SECONDS = 300` |
| UV islands overlap / mirror UVs | Bake emits QA warning if >5% UV overlap detected or flipped UV winding (`dot(cross, N)` check); MikkTSpace tangents handle mirrored seams cleanly |
| `ray_miss_pct > 5%` | Structural QA publishes as `qa_status="warn"` with actionable hint: `"High ray-miss rate (X%); increase Cage Extrusion in Advanced Settings."` |
| Blender executable missing | `GET /api/v1/bake/profiles` reports `blender_available: false`; `POST /api/v1/bake` returns HTTP `503` cleanly; UE5/Unity FBX option disabled cleanly in `ExportModal` with fallback to `.glb` (`@gltf-transform`) |
| Stale high-poly / low-poly edited mid-bake | Pre/post SHA-256 comparison fails publication cleanly (`SOURCE_MUTATED`) before DB commit |
| Zip-slip / path traversal in asset naming or export pack | Strict regex `^[A-Za-z0-9_-]{1,64}$` on `asset_name`, `resolve_workspace_path(..., strict=True)`, `os.path.commonpath` check on zip entries, dot-dir filter (`not part.startswith(".")`), max archive size bounds |
| Concurrent user actions (double-click, rapid preset/source switch, reload mid-bake) | `submitLockRef` + SQLite `enqueue_operation` dedupe + source/method-keyed draft timers cleared cleanly on switch/unmount + URL deep-link hydration on reload |

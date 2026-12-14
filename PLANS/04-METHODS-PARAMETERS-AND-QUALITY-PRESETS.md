# Methods, parameters and quality presets

## One configuration source

Every method has its own backend-owned schema. That schema owns defaults, allowed values, bounds, units, descriptions, dependencies, warnings and presets. The same resolved settings object drives:
- preset initialization;
- Advanced values;
- validation;
- API payload;
- algorithm invocation;
- saved metadata;
- QA report.

Never duplicate parameter defaults in the frontend.

## Convex Decomposition — CoACD

The installed pinned binding determines available controls. Candidate controls from the official Python CLI include:

| Parameter | Meaning | Dependency/risk |
|---|---|---|
| Concavity threshold | Fit versus number of hulls | Lower generally produces finer/more parts and more time |
| Preprocess mode | Auto / On / Off | Off is unsafe on non-manifold input |
| Preprocess resolution | Input remesh detail | Higher may increase detail, triangles, memory and runtime |
| Hausdorff sampling resolution | Sampling effort | Exact range from binding |
| MCTS nodes | Candidate search count | More work |
| MCTS iterations | Search effort | More work; not guaranteed quality |
| MCTS max depth | Search depth | More work/parts |
| PCA | Align non-axis-oriented geometry | Verify inverse transform |
| Merge | Merge adjacent hulls | Changes hull count and fit |
| Maximum hull count | Limit final hull count | Only when merge supports it; can break concavity target |
| Decimate | Limit hull complexity | Verify convexity after operation |
| Maximum hull vertices | Per-hull vertex cap | Only when decimate is active |
| Extrude | Expand adjacent hulls | May increase overfill/overlap |
| Extrusion margin | Expansion amount | Only when extrude enabled; units must be clear |
| Seed | Sampling seed | Persist it |
| Real metric mode | Express threshold in world units | Only if binding supports it and source units are known |

The CLI `--split` option writes files and is not an algorithm argument. Do not expose it as a Python API control. Do not automatically expose `apx_mode=box` because Primitive Proxy is its own method; prove a clear use case before duplicating semantics.

## Single Convex Hull

Compute exactly one hull from selected geometry with transforms applied. Explain that concavities and holes are filled. Do not expose MCTS, merge or decomposition settings. A fake Fast/Balanced/Precise selector is forbidden.

## Primitive Proxy

Initial candidate types: Box, Sphere, Capsule. Each type is selectable only after a real fit implementation exists and QA passes.

Advanced candidate controls:
- primitive type;
- fit orientation (axis aligned / oriented bounds) if verified;
- margin/padding with source-unit semantics;
- tessellation only if it changes serialized geometry and is measured.

A single primitive may under-fit or over-approximate a complex mesh. Display measured QA warnings; do not claim it preserves detail.

## Preset construction

Do not invent preset numbers. Start from runtime defaults and benchmark fixtures:
- convex box;
- concave L-shape/bracket/handle;
- thin walls and small gaps;
- disconnected components;
- open/non-manifold input;
- multi-node GLB with transforms;
- dense mesh.

Measure wall time, peak memory, hull count, per-hull complexity, surface coverage/deviation and over-approximation. Choose:
- Fast: measurably cheaper while within blocking QA limits.
- Balanced: recommended normal use.
- Precise: measurably more effort/quality where metrics justify it.

If tests do not show meaningful differences, do not fake preset distinctions. Publish actual preset settings and warnings from the backend.

## Custom and reset behavior

- Any parameter change => Custom.
- Selecting a preset replaces the full parameter object.
- Reset replaces all values and validation/draft state.
- Switching method loads that method's schema; do not leak hidden values.
- Source switch resets source-scoped settings/drafts.
- Persist effective runtime settings and backend version, not just preset label.

## Units and validation

- UI labels actual unit and converts explicitly at the boundary.
- Fractions are not shown as percentages without a controlled conversion.
- Never infer units from file extension or mesh bounds.
- Empty, NaN, infinity, wrong integer, invalid enum, out-of-range and cross-field dependency errors are blocked on both client and server.
- Schema values are authoritative. Do not hardcode fallback bounds when capability is still loading.

## M2 exit

Every visible control maps to a consumed backend argument/action, presets are evidence-based, method settings are isolated and invalid combinations fail on the server.

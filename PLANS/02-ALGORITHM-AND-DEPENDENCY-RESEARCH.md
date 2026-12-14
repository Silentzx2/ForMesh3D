# Algorithm and dependency research

**Research snapshot:** 2026-12-14. Re-check official sources and pinned runtime before implementation.

## Default backend: CoACD

Use CoACD for the initial production Convex Decomposition path, subject to runtime validation.

The current `backend/requirements.txt` already declares `coacd>=1.0`; do not duplicate it. The checked stable PyPI release is **1.0.14** (2026-08-28), MIT licensed upstream, Python >=3.9. Its published wheels include Linux x86_64 / ARM64 and Windows x86_64; validate the exact wheel selected by the actual target image/host.

After the real backend runtime passes import and output smoke checks, pin the existing declaration to `coacd==1.0.14`. If it fails, stop pinning and document the exact incompatibility and supported alternative. Project setup documentation currently describes Python 3.10; verify actual worker interpreter, architecture, glibc, package installer and Docker path.

## Python API

Official CoACD usage:

~~~python
import coacd
import trimesh

mesh = trimesh.load_mesh(source_path)
coacd_mesh = coacd.Mesh(mesh.vertices, mesh.faces)
parts = coacd.run_coacd(coacd_mesh)
~~~

Input must be triangle geometry. Output is a list of convex hull vertex/face arrays. The README also documents metric threshold usage, but the pinned Python binding must be inspected before exposing it.

## Parameters and upstream discrepancy

The official Python CLI currently passes these keywords to `run_coacd`:
- `threshold`, `max_convex_hull`, `preprocess_mode`, `preprocess_resolution`, `resolution`;
- `mcts_nodes`, `mcts_iterations`, `mcts_max_depth`;
- `pca`, `merge`, `decimate`, `max_ch_vertex`;
- `extrude`, `extrude_margin`, `apx_mode`, `seed`.

The CLI `--split` option is output-file behavior, not necessarily a Python algorithm keyword. Do not surface it as a backend argument.

Important mismatch: the current README table states 100 MCTS iterations, while current Python CLI source defaults to 150. Do not copy README defaults into UI. Inspect the installed pinned binding's signature/docstring/source and record the actual effective defaults.

Semantics:
- `threshold`: lower generally means finer decomposition/more parts; higher means coarser/fewer parts.
- `preprocess_mode`: auto/on/off. Off is unsafe for unsuitable non-manifold input.
- `preprocess_resolution`: higher can retain more detail but costs runtime and memory.
- `resolution`: Hausdorff sampling; use only installed binding's verified range.
- MCTS nodes/iterations/depth: more search work may improve cuts but costs time and does not guarantee monotonic quality.
- `max_convex_hull`: only useful when merge is enabled; a cap may violate the target concavity.
- `max_ch_vertex`: conditional on decimation.
- `extrude_margin`: conditional on extrusion; can expand hulls and increase overlap.
- `pca`: verify inverse transforms.
- `merge`: do not assume CLI and Python API defaults match.
- `apx_mode`: upstream has convex-hull and box approximations; avoid duplicating Primitive Proxy as a confusing mode unless evidence justifies it.
- `seed`: persist actual seed.
- `real_metric`: expose only if the pinned binding supports it and source units are known.

Only show a parameter if it exists in the selected pinned API, is safe for this project and has a real effect. Validate every field on the backend.

## CuACD — optional research, not the default

[CuACD upstream](https://github.com/eliphatfs/cuacd) and [PyPI](https://pypi.org/project/cuacd/) document a GPU-resident alternative. The checked PyPI release is 0.1.0 (2026-09-23), LGPL-2.1-or-later.

Verified caveats:
- Requires NVIDIA GPU + driver; prebuilt kernels do not require CUDA toolkit/PyTorch at runtime.
- Python >=3.10; checked wheels are Linux x86_64 and Windows x86_64.
- Published GPU architecture matrix must be checked against target GPUs.
- Python API expects contiguous float32 vertices and int32 faces normalized so largest extent is about 2; output must be transformed back to world coordinates.
- Context/JIT startup cost exists.
- Upstream reports nondeterministic output; part count may vary by one or two, so compare aggregate QA metrics, not byte-identical geometry.
- Upstream status lists unfinished work, including ternary cut refinement and centroid-based volume improvements.
- LGPL licensing requires distribution/notice review.

**Decision:** CuACD remains optional/research-only. Do not add it to required dependencies or expose it as a production backend unless target GPU, memory safety, parity, licensing, cancellation, concurrency and QA are all validated. CoACD must remain the reliable CPU path.

## Single hull / primitive stack

Use already-declared Trimesh/SciPy capabilities where adequate:
- `Trimesh.convex_hull` / `Scene.convex_hull`;
- `trimesh.load_scene` for scene-aware input;
- `trimesh.bounds.oriented_bounds` as a candidate OBB fit, after transform verification;
- `trimesh.creation.box`, sphere/icosphere and capsule primitives.

Do not add pyVHACD just because Trimesh exposes an optional `convex_decomposition` wrapper. CoACD is already present and selected as the initial decomposition implementation.

## Dependency procedure

1. Inspect requirements, Docker/setup installation and CI.
2. Run `python -m pip show coacd trimesh numpy scipy rtree` and `python -m pip check` inside the real worker environment.
3. Inspect the installed `run_coacd` signature/docstring.
4. Run a small in-memory mesh through the actual Python API and validate its hull output.
5. Verify wheel resolution on the target OS/architecture/Python/glibc.
6. If valid, pin the existing declaration to `coacd==1.0.14`; update a real lock/image manifest only if the repository uses one.
7. Record version, wheel filename/hash, runtime details and smoke-test result.
8. Keep CuACD optional and disabled unless separately validated and approved.

## Sources

- [CoACD README](https://github.com/SarahWeiii/CoACD)
- [Official CoACD Python CLI](https://github.com/SarahWeiii/CoACD/blob/main/python/package/bin/coacd)
- [CoACD 1.0.14 PyPI](https://pypi.org/project/coacd/1.0.14/)
- [CuACD repository](https://github.com/eliphatfs/cuacd), [PyPI](https://pypi.org/project/cuacd/), [paper](https://arxiv.org/abs/2609.28731)
- [Trimesh load](https://trimesh.org/trimesh.exchange.load.html), [Scene](https://trimesh.org/trimesh.scene.html), [creation](https://trimesh.org/trimesh.creation.html), [mesh API](https://trimesh.org/trimesh.base.html)
- [Khronos glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)

These are planning references, not proof that either backend runs in ForMesh3D.

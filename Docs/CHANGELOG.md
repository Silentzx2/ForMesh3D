# Changelog

This log records recent shipped changes. Older implementation detail belongs in Git history.

## 2026-12-13: Focused workspace loading states

- Added first-load skeletons for workspace assets, job history and saved workflows; added lazy-module fallbacks for workspace panels, viewport controls, rig editor and property inspectors. Existing operation progress, mesh loading and background-refresh content remain unchanged.
- Documented the initial-load-only and reduced-motion loading contract in `Docs/DESIGN.md`.

## v2.0.0 - 2026-12-12

- Set the ForMesh3D application and package release version to `2.0.0`.
- Removed all repository test files and test-only CI jobs at the owner's explicit direction. Frontend TypeScript, backend Python compilation, and shell syntax checks remain; automated regression coverage is no longer present.
- Updated the README and maintained project references for the v2.0.0 release.

## 2026-12-12: Dynamic Rigging/UV property inspector controls

- Rigging inspector: the native bone `<select>` is now the project's custom listbox dropdown, and pose edits/pose presets now update the in-panel 3D preview as well as the main viewport. Pose controls are disabled unless a skinned mesh and mapped bones are present, and the selected bone stays valid when the rig changes.
- UV inspector: "Highlight Seam Cuts" now draws real UV seams (UV discontinuities and island boundaries) instead of sharp/crease edges, and is disabled when the mesh has no UVs. Shared rig bone helpers moved to `features/workspace/dynamic/rigBones.ts`; seam extraction lives in `uvSeams.ts` with unit tests.

## 2026-12-12: Model and viewport reliability

- Consolidated the preceding development changes into a single baseline commit while preserving the verified tree.
- Improved Tool Results interactions and viewport zoom.
- Added model-specific compatibility updates for Hi3D, Hunyuan3D Paint, TRELLIS, Stable Fast 3D, thumbnails, and scheduler worker diagnostics.
- Aligned PartUV UI controls, request fields, parameter YAML, packing options, regression tests, and documentation. Unsupported atlas, margin, strategy, symmetry, and separate-parts controls are no longer presented as working features.
- Fixed TriFlow weight resolution to honor `MODEL_STORAGE_ROOT` via the shared `backend/loader` resolver, and removed its silent decimation fallback. Missing weights now fail loudly instead of returning a downgraded mesh.
- Fixed TriFlow startup failure `No module named 'pyfqmr_triflow.Simplify'`: the adapter no longer injects the unbuilt `pyfqmr-triflow` source dir onto `sys.path`, so the installed compiled wheel is used.
- Fixed PartUV UV-unwrap failure after successful unwrapping: `find_blender_binary` was referenced but not imported in the adapter, so Blender packing crashed with `NameError`.
- Silenced PartUV's per-part `PART: ... created with charts: ...` C++ stdout spam; the vendored pipeline prints it regardless of `CONFIG_verbose`, so the adapter redirects fd 1 to `/dev/null` for the pipeline call.
- Fixed PartUV Blender packing always failing with exit 2: Blender keeps its own flags in `sys.argv`, but the vendored `pack_blender.py` parses argv with argparse, which never saw `--mesh_folder`. The adapter now normalizes `sys.argv` before the script loads and logs the tail of Blender stderr on failure.
- Fixed AI segmentation jobs reporting inference success then failing while publishing per-part meshes: PartField deleted its `partfield_parts_*` temp dir before the scheduler copied it, and the dir name did not match the `<output_stem>_parts` persistence contract. Parts are now written next to the output mesh and published in place.

## 2026-12-11: Workspace lifecycle and security hardening

- Workspace and derived-asset deletion is permanent. The trash, restore, and purge subsystem was removed.
- Hardened workspace file boundaries, uploads, job artifacts, archive extraction, cleanup, and destructive operations.
- Preserved supported legacy job storage reads while keeping canonical workspace paths SQLite-authoritative.
- Merged the security hardening work from `security-fix` into `dev` through PR #114.
- Fixed backend import paths, server-side API-key forwarding, and related runtime regressions.

## 2026-12-10: Workflows, viewport, and MCP transfer

- Improved Node Workflow Editor polling, progress, connection validation, layout, and route handling.
- Updated MCP upload and download transfer paths. The MCP download proxy requires the personal Bearer token and streams data instead of embedding large assets in tool JSON.
- Updated upload metadata, workspace asset identity, and workflow input handling.

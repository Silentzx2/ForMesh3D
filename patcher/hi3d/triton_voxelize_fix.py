"""Worker-scoped Triton 3.2.0 fix for Hi3D sparse voxelization (_emit_intersections_kernel)."""

from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

_PATCHED = False


def apply_triton_voxelize_patch() -> bool:
    """Replace _emit_intersections_kernel to avoid Triton 3.2.0 nested-loop key-zeroing bug."""
    global _PATCHED
    if _PATCHED:
        return True

    import triton
    import triton.language as tl
    import sparc3d.ops.triton.voxelize as vox_mod

    # Triton JIT resolves globals from the defining function's module namespace.
    globals()["triton"] = triton
    globals()["tl"] = tl
    globals()["_load_triangle"] = vox_mod._load_triangle
    globals()["_triangle_overlaps_voxel"] = vox_mod._triangle_overlaps_voxel

    vox_mod._emit_intersections_kernel = _get_fixed_kernel(triton)
    _PATCHED = True
    logger.info("Applied Hi3D Triton voxelize key-packing patch (_emit_intersections_kernel)")
    return True


def _get_fixed_kernel(triton_mod):
    @triton_mod.jit
    def _emit_intersections_kernel_fixed(
        vertices_ptr,
        faces_ptr,
        offsets_ptr,
        keys_ptr,
        face_ids_ptr,
        resolution: tl.constexpr,
    ):
        face_id = tl.program_id(0)
        a0, a1, a2, b0, b1, b2, c0, c1, c2 = _load_triangle(
            vertices_ptr, faces_ptr, face_id
        )
        start_x = tl.maximum(tl.floor(tl.minimum(tl.minimum(a0, b0), c0)).to(tl.int32), 0)
        start_y = tl.maximum(tl.floor(tl.minimum(tl.minimum(a1, b1), c1)).to(tl.int32), 0)
        start_z = tl.maximum(tl.floor(tl.minimum(tl.minimum(a2, b2), c2)).to(tl.int32), 0)
        end_x = tl.minimum(tl.floor(tl.maximum(tl.maximum(a0, b0), c0)).to(tl.int32), resolution - 1)
        end_y = tl.minimum(tl.floor(tl.maximum(tl.maximum(a1, b1), c1)).to(tl.int32), resolution - 1)
        end_z = tl.minimum(tl.floor(tl.maximum(tl.maximum(a2, b2), c2)).to(tl.int32), resolution - 1)

        # Flatten 3D box into 1D loop so Triton 3.2.0 does not zero x/y in nested scf.for.
        dx = tl.maximum(end_x - start_x + 1, 0)
        dy = tl.maximum(end_y - start_y + 1, 0)
        dz = tl.maximum(end_z - start_z + 1, 0)
        dxy = dx * dy
        total = dxy * dz
        output = tl.load(offsets_ptr + face_id)
        for idx in range(0, total):
            z = start_z + idx // dxy
            rem = idx % dxy
            y = start_y + rem // dx
            x = start_x + rem % dx
            hit = _triangle_overlaps_voxel(
                a0, a1, a2, b0, b1, b2, c0, c1, c2, x, y, z
            )
            if hit:
                key = (z.to(tl.int64) << 22) | (y.to(tl.int64) << 11) | x.to(tl.int64)
                tl.store(keys_ptr + output, key)
                tl.store(face_ids_ptr + output, face_id)
                output += 1

    return _emit_intersections_kernel_fixed

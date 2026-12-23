"""Router module initialization"""
import importlib

__all__ = [
    "agent",
    "auto_rigging",
    "file_upload",
    "mesh_bake",
    "mesh_collision",
    "mesh_generation",
    "mesh_lod",
    "mesh_refinement",
    "mesh_retopology",
    "mesh_segmentation",
    "mesh_uv_unwrapping",
    "motion_generation",
    "system",
    "workflows",
]


def __getattr__(name: str):
    if name in __all__:
        return importlib.import_module(f".{name}", __name__)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

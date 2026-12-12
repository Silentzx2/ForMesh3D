"""High-quality, shared thumbnail generation utilities for 3D meshes."""

import logging
import os
import threading
from pathlib import Path
from typing import List, Optional, Tuple, Union

import numpy as np
import trimesh
from PIL import Image, ImageFilter

logger = logging.getLogger(__name__)
_RENDER_LOCK = threading.Lock()

# Matches MeshViewer's DEFAULT_VIEWPORT_BACKGROUND radial-gradient stops exactly:
# radial-gradient(ellipse 65% 60% at 50% 50%, #5c5c5c 0%, #424242 22%, #2b2b2b 46%, #181818 68%, #0b0b0b 86%, #000000 100%)
_BG_STOPS = np.array([0.0, 0.22, 0.46, 0.68, 0.86, 1.0], dtype=np.float64)
_BG_VALUES = np.array([92.0, 66.0, 43.0, 24.0, 11.0, 0.0], dtype=np.float64)

try:
    import pyrender

    PYRENDER_AVAILABLE = True
except ImportError:
    logger.warning("pyrender not available. Thumbnail generation will use the basic fallback.")
    PYRENDER_AVAILABLE = False


def create_meshviewer_background(width: int, height: int) -> Image.Image:
    """Create the exact neutral elliptical radial-gradient backdrop used by MeshViewer."""
    y_grid, x_grid = np.mgrid[0:height, 0:width]
    nx = (x_grid / max(width - 1, 1) - 0.5) / 0.65
    ny = (y_grid / max(height - 1, 1) - 0.5) / 0.60
    dist = np.clip(np.sqrt(nx * nx + ny * ny), 0.0, 1.0)
    lum = np.interp(dist, _BG_STOPS, _BG_VALUES)
    rgb = np.stack((lum, lum, lum), axis=-1).astype(np.uint8)
    return Image.fromarray(rgb, mode="RGB")


def _composite_contact_shadow_and_mesh(
    background: Image.Image,
    mesh_rgba: Image.Image,
) -> Image.Image:
    """Composite a soft contact shadow underneath the rendered RGBA mesh onto the MeshViewer backdrop."""
    w, h = background.size
    rgba = mesh_rgba.convert("RGBA")
    alpha = rgba.getchannel("A")
    bbox = alpha.getbbox()
    if bbox is None:
        return background

    _, top, _, bottom = bbox
    mesh_h = max(1, bottom - top)
    shadow = Image.new("L", (w, h), 0)
    # Shift silhouette slightly downward for a subtle studio contact shadow without a gray floor slab
    shadow.paste(alpha, (0, max(2, int(mesh_h * 0.035))))
    shadow = shadow.point(lambda p: int(p * 0.48))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=max(6, int(min(w, h) * 0.025))))

    base = background.convert("RGBA")
    shadow_layer = Image.new("RGBA", (w, h), (0, 0, 0, 255))
    base = Image.composite(shadow_layer, base, shadow)
    base.alpha_composite(rgba)
    return base.convert("RGB")


class MeshThumbnailGenerator:
    """Render close-up mesh previews matching MeshViewer's framing, materials, and backdrop."""

    def __init__(
        self,
        thumbnail_size: Tuple[int, int] = (512, 512),
        background_color: Tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0),
        use_antialiasing: bool = True,
    ):
        del background_color
        self.thumbnail_size = thumbnail_size
        self.use_antialiasing = use_antialiasing

    def generate_thumbnail(
        self,
        mesh_path: str,
        output_path: str,
        camera_distance: Optional[float] = None,
        elevation_angle: float = 16.0,
        azimuth_angle: float = 25.0,
        overwrite: bool = False,
    ) -> bool:
        try:
            target = Path(output_path)
            if not overwrite and target.exists() and target.stat().st_size > 0:
                return True

            loaded = self._load_scene_or_mesh(mesh_path)
            if loaded is None:
                return False
            combined_mesh, scene_geometries = loaded

            success = False
            if PYRENDER_AVAILABLE:
                try:
                    with _RENDER_LOCK:
                        success = self._generate_with_pyrender(
                            combined_mesh,
                            scene_geometries,
                            output_path,
                            camera_distance,
                            elevation_angle,
                            azimuth_angle,
                        )
                except Exception as exc:
                    logger.warning("Pyrender failed for %s: %s", mesh_path, exc)

            if not success or not target.exists() or target.stat().st_size == 0:
                success = self._generate_fallback(
                    combined_mesh,
                    output_path,
                    elevation_angle=elevation_angle,
                    azimuth_angle=azimuth_angle,
                )
            return success
        except Exception:
            logger.exception("Failed to generate thumbnail for %s", mesh_path)
            return False

    def _load_fbx_via_blender(self, path: Path) -> Optional[Union[trimesh.Scene, trimesh.Trimesh]]:
        import json
        import tempfile
        from pipelines.mesh_utils import run_blender_script

        with tempfile.TemporaryDirectory(prefix="thumb_fbx_") as tmp_dir:
            obj_path = Path(tmp_dir) / "mesh.obj"
            script = (
                "import bpy\n"
                "bpy.ops.wm.read_factory_settings(use_empty=True)\n"
                f"bpy.ops.import_scene.fbx(filepath={json.dumps(str(path))})\n"
                f"bpy.ops.export_scene.obj(filepath={json.dumps(str(obj_path))}, use_materials=False)\n"
            )
            ok, log = run_blender_script(script, timeout_sec=60)
            if not ok or not obj_path.is_file():
                logger.warning("FBX thumbnail conversion skipped for %s: %s", path.name, log)
                return None
            return trimesh.load(obj_path)

    def _load_scene_or_mesh(
        self, mesh_path: str
    ) -> Optional[Tuple[trimesh.Trimesh, List[Tuple[trimesh.Trimesh, np.ndarray]]]]:
        try:
            path = Path(mesh_path)
            if not path.exists():
                logger.error("Mesh file not found: %s", path)
                return None
            if path.suffix.lower() == ".fbx":
                loaded = self._load_fbx_via_blender(path)
                if loaded is None:
                    return None
            else:
                loaded: Union[trimesh.Scene, trimesh.Trimesh] = trimesh.load(path)
            geometries: List[Tuple[trimesh.Trimesh, np.ndarray]] = []
            if isinstance(loaded, trimesh.Scene):
                for node_name in loaded.graph.nodes_geometry:
                    transform, geom_name = loaded.graph[node_name]
                    geom = loaded.geometry.get(geom_name)
                    if isinstance(geom, trimesh.Trimesh) and len(geom.vertices) > 0:
                        geometries.append((geom, np.asarray(transform, dtype=np.float64)))
                combined = loaded.dump(concatenate=True)
            else:
                combined = loaded
                if isinstance(combined, trimesh.Trimesh) and len(combined.vertices) > 0:
                    geometries.append((combined, np.eye(4, dtype=np.float64)))

            if not isinstance(combined, trimesh.Trimesh) or len(combined.vertices) == 0:
                logger.error("Loaded object is not a non-empty mesh: %s", type(combined))
                return None
            return combined, geometries
        except Exception:
            logger.exception("Failed to load mesh from %s", mesh_path)
            return None

    def _generate_with_pyrender(
        self,
        mesh: trimesh.Trimesh,
        scene_geometries: List[Tuple[trimesh.Trimesh, np.ndarray]],
        output_path: str,
        camera_distance: Optional[float],
        elevation_angle: float,
        azimuth_angle: float,
    ) -> bool:
        renderer = None
        try:
            bounds = np.asarray(mesh.bounds, dtype=np.float64)
            center = bounds.mean(axis=0)
            radius = max(float(np.linalg.norm(bounds[1] - bounds[0]) * 0.5), 1e-4)
            distance = max(float(camera_distance or radius * 3.0), radius * 1.4)

            scene = pyrender.Scene(
                bg_color=(0.0, 0.0, 0.0, 0.0),
                ambient_light=[0.28, 0.28, 0.30],
            )
            # Add each geometry with its exact scene transform so textures/materials stay intact
            for geom, pose in scene_geometries:
                scene.add(pyrender.Mesh.from_trimesh(geom, smooth=True), pose=pose)

            key_pose = self._calculate_camera_pose(mesh, radius * 4.0, 48.0, 35.0)
            scene.add(pyrender.DirectionalLight(color=[1.0, 0.98, 0.94], intensity=2.0), pose=key_pose)

            fill_pose = self._calculate_camera_pose(mesh, radius * 4.0, 22.0, -50.0)
            scene.add(pyrender.DirectionalLight(color=[0.82, 0.88, 1.0], intensity=0.75), pose=fill_pose)

            rim_pose = self._calculate_camera_pose(mesh, radius * 4.0, 30.0, 175.0)
            scene.add(pyrender.DirectionalLight(color=[0.92, 0.94, 1.0], intensity=0.85), pose=rim_pose)

            camera_pose = self._calculate_camera_pose(
                mesh, distance, elevation_angle, azimuth_angle
            )
            corners = np.array([
                [x, y, z]
                for x in (bounds[0, 0], bounds[1, 0])
                for y in (bounds[0, 1], bounds[1, 1])
                for z in (bounds[0, 2], bounds[1, 2])
            ])
            relative = corners - center
            projected_x = relative @ camera_pose[:3, 0]
            projected_y = relative @ camera_pose[:3, 1]
            # Tight studio framing so the subject is zoomed in and clearly legible
            half_extent = max(
                float(np.max(np.abs(projected_x))),
                float(np.max(np.abs(projected_y))),
                radius * 0.04,
            ) * 1.05
            camera = pyrender.OrthographicCamera(
                xmag=half_extent,
                ymag=half_extent,
                znear=max(radius * 0.001, 1e-4),
                zfar=max(distance + radius * 5.0, 1.0),
            )
            scene.add(camera, pose=camera_pose)

            if not os.environ.get("PYOPENGL_PLATFORM"):
                os.environ["PYOPENGL_PLATFORM"] = "egl"
            width, height = self.thumbnail_size
            renderer = pyrender.OffscreenRenderer(width * 2, height * 2)
            color, _ = renderer.render(scene, flags=pyrender.RenderFlags.RGBA)

            mesh_rgba = Image.fromarray(color, mode="RGBA")
            backdrop = create_meshviewer_background(width * 2, height * 2)
            composed = _composite_contact_shadow_and_mesh(backdrop, mesh_rgba)

            resample = (
                Image.Resampling.LANCZOS
                if self.use_antialiasing
                else Image.Resampling.BICUBIC
            )
            composed = composed.resize((width, height), resample)
            target = Path(output_path)
            target.parent.mkdir(parents=True, exist_ok=True)
            composed.save(target, format="PNG", optimize=True)
            return target.exists() and target.stat().st_size > 0
        except Exception:
            logger.exception("Pyrender thumbnail failed for %s", output_path)
            return False
        finally:
            if renderer is not None:
                try:
                    renderer.delete()
                except Exception as exc:
                    logger.debug("Non-fatal EGL cleanup notice: %s", exc)

    def _generate_fallback(
        self,
        mesh: trimesh.Trimesh,
        output_path: str,
        elevation_angle: float = 16.0,
        azimuth_angle: float = 25.0,
    ) -> bool:
        """Rasterize shaded mesh faces with MeshViewer's radial backdrop when EGL is absent."""
        try:
            from PIL import ImageDraw

            width, height = self.thumbnail_size
            canvas_size = (width * 2, height * 2)
            background = create_meshviewer_background(canvas_size[0], canvas_size[1])

            vertices = np.asarray(mesh.vertices, dtype=np.float64)
            faces = np.asarray(mesh.faces, dtype=np.int64)
            if len(vertices) == 0 or len(faces) == 0:
                return False

            bounds = np.asarray(mesh.bounds, dtype=np.float64)
            center = bounds.mean(axis=0)
            yaw, pitch = np.radians([azimuth_angle, elevation_angle])
            cy, sy = np.cos(yaw), np.sin(yaw)
            cp, sp = np.cos(pitch), np.sin(pitch)
            centered = vertices - center
            rotated_x = centered[:, 0] * cy - centered[:, 2] * sy
            rotated_z = centered[:, 0] * sy + centered[:, 2] * cy
            rotated_y = centered[:, 1] * cp - rotated_z * sp
            depth = centered[:, 1] * sp + rotated_z * cp
            projected = np.column_stack((rotated_x, rotated_y))
            span = max(
                float(np.ptp(projected[:, 0])),
                float(np.ptp(projected[:, 1])),
                1e-8,
            )
            margin = min(canvas_size) * 0.055
            projection_scale = (min(canvas_size) - margin * 2) / span
            projected_center = np.array([
                (projected[:, 0].min() + projected[:, 0].max()) * 0.5,
                (projected[:, 1].min() + projected[:, 1].max()) * 0.5,
            ])
            px = (
                canvas_size[0] * 0.5
                + (projected[:, 0] - projected_center[0]) * projection_scale
            )
            py = (
                canvas_size[1] * 0.5
                - (projected[:, 1] - projected_center[1]) * projection_scale
            )
            screen = np.column_stack((px, py))

            face_step = max(1, int(np.ceil(len(faces) / 30000)))
            render_faces = faces[::face_step]
            render_normals = np.asarray(mesh.face_normals, dtype=np.float64)[::face_step]
            render_depth = depth[render_faces].mean(axis=1)

            # Preserve vertex/face colors when present; otherwise neutral studio clay
            face_colors = None
            visual = getattr(mesh, "visual", None)
            if visual is not None:
                fc = getattr(visual, "face_colors", None)
                if fc is not None and len(fc) == len(faces):
                    face_colors = np.asarray(fc[::face_step, :3], dtype=np.float64)
                else:
                    vc = getattr(visual, "vertex_colors", None)
                    if vc is not None and len(vc) == len(vertices):
                        face_colors = np.asarray(vc[render_faces, :3], dtype=np.float64).mean(axis=1)

            mesh_layer = Image.new("RGBA", canvas_size, (0, 0, 0, 0))
            draw = ImageDraw.Draw(mesh_layer)
            light_dir = np.array([0.35, 0.82, 0.45], dtype=np.float64)
            light_dir /= np.linalg.norm(light_dir)
            rim_dir = np.array([-0.45, 0.25, 0.86])
            default_base = np.array([196.0, 200.0, 208.0])
            for face_index in np.argsort(render_depth):
                face = render_faces[face_index]
                polygon = [(int(screen[i, 0]), int(screen[i, 1])) for i in face]
                normal = render_normals[face_index]
                diffuse = max(0.0, float(np.dot(normal, light_dir)))
                rim = max(0.0, float(np.dot(normal, rim_dir)))
                intensity = min(0.95, 0.26 + diffuse * 0.56 + rim * 0.12)
                base_rgb = face_colors[face_index] if face_colors is not None else default_base
                rgb = tuple(np.clip(base_rgb * intensity, 28, 245).astype(int).tolist())
                draw.polygon(polygon, fill=(rgb[0], rgb[1], rgb[2], 255))

            composed = _composite_contact_shadow_and_mesh(background, mesh_layer)
            composed = composed.resize((width, height), Image.Resampling.LANCZOS)
            target = Path(output_path)
            target.parent.mkdir(parents=True, exist_ok=True)
            composed.save(target, format="PNG", optimize=True)
            return target.exists() and target.stat().st_size > 0
        except Exception:
            logger.exception("Fallback thumbnail failed for %s", output_path)
            return False

    def _calculate_camera_pose(
        self,
        mesh: trimesh.Trimesh,
        camera_distance: Optional[float],
        elevation_angle: float,
        azimuth_angle: float,
    ) -> np.ndarray:
        bounds = np.asarray(mesh.bounds, dtype=np.float64)
        center = bounds.mean(axis=0)
        radius = max(float(np.linalg.norm(bounds[1] - bounds[0]) * 0.5), 1e-4)
        distance = max(
            float(camera_distance or radius * 3.0), radius * 1.4
        )
        elevation, azimuth = np.radians(
            [elevation_angle, azimuth_angle]
        )
        direction = np.array([
            np.cos(elevation) * np.sin(azimuth),
            np.sin(elevation),
            np.cos(elevation) * np.cos(azimuth),
        ])
        camera_pos = center + direction * distance
        forward = center - camera_pos
        forward /= np.linalg.norm(forward)
        world_up = np.array([0.0, 1.0, 0.0])
        right = np.cross(forward, world_up)
        if np.linalg.norm(right) < 1e-6:
            right = np.cross(forward, [0.0, 0.0, 1.0])
        right /= np.linalg.norm(right)
        up = np.cross(right, forward)
        up /= np.linalg.norm(up)
        pose = np.eye(4)
        pose[:3, 0] = right
        pose[:3, 1] = up
        pose[:3, 2] = -forward
        pose[:3, 3] = camera_pos
        return pose


def generate_mesh_thumbnail(
    mesh_path: str,
    output_path: str,
    thumbnail_size: Tuple[int, int] = (512, 512),
    camera_distance: Optional[float] = None,
    elevation_angle: float = 16.0,
    azimuth_angle: float = 25.0,
    overwrite: bool = False,
) -> bool:
    """Convenience entry point shared by upload and generated-mesh workflows."""
    generator = MeshThumbnailGenerator(thumbnail_size=thumbnail_size)
    return generator.generate_thumbnail(
        mesh_path,
        output_path,
        camera_distance,
        elevation_angle,
        azimuth_angle,
        overwrite=overwrite,
    )


def generate_image_thumbnail(
    image_path: str,
    output_path: str,
    max_size: int = 256,
    overwrite: bool = False,
) -> bool:
    """Generate a resized image thumbnail (max edge `max_size` px) using PIL.

    Returns True on success, False on failure.
    """
    try:
        target = Path(output_path)
        if not overwrite and target.exists() and target.stat().st_size > 0:
            return True

        img = Image.open(image_path)
        img = img.convert("RGB")
        img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
        img.save(target, format="PNG")
        return True
    except Exception:
        logger.exception("Failed to generate image thumbnail for %s", image_path)
        return False

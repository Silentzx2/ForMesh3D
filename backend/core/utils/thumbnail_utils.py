"""High-quality, shared thumbnail generation utilities for 3D meshes."""

import logging
import os
import threading
from pathlib import Path
from typing import Optional, Tuple

import numpy as np
import trimesh
from PIL import Image, ImageFilter

logger = logging.getLogger(__name__)
_RENDER_LOCK = threading.Lock()

try:
    import pyrender

    PYRENDER_AVAILABLE = True
except ImportError:
    logger.warning("pyrender not available. Thumbnail generation will use the basic fallback.")
    PYRENDER_AVAILABLE = False


class MeshThumbnailGenerator:
    """Render close-up mesh previews with studio lighting and automatic framing."""

    def __init__(
        self,
        thumbnail_size: Tuple[int, int] = (512, 512),
        background_color: Tuple[float, float, float, float] = (0.055, 0.06, 0.075, 1.0),
        use_antialiasing: bool = True,
    ):
        self.thumbnail_size = thumbnail_size
        self.background_color = background_color
        self.use_antialiasing = use_antialiasing

    def generate_thumbnail(
        self,
        mesh_path: str,
        output_path: str,
        camera_distance: Optional[float] = None,
        elevation_angle: float = 30.0,
        azimuth_angle: float = 45.0,
    ) -> bool:
        try:
            target = Path(output_path)
            if target.exists() and target.stat().st_size > 0:
                return True

            mesh = self._load_mesh(mesh_path)
            if mesh is None:
                return False

            success = False
            if PYRENDER_AVAILABLE:
                try:
                    with _RENDER_LOCK:
                        success = self._generate_with_pyrender(
                            mesh, output_path, camera_distance, elevation_angle, azimuth_angle
                        )
                except Exception as exc:
                    logger.warning("Pyrender failed for %s: %s", mesh_path, exc)

            if not success or not target.exists() or target.stat().st_size == 0:
                success = self._generate_fallback(mesh, output_path)
            return success
        except Exception:
            logger.exception("Failed to generate thumbnail for %s", mesh_path)
            return False

    def _load_mesh(self, mesh_path: str) -> Optional[trimesh.Trimesh]:
        try:
            path = Path(mesh_path)
            if not path.exists():
                logger.error("Mesh file not found: %s", path)
                return None
            mesh = trimesh.load(path)
            if isinstance(mesh, trimesh.Scene):
                mesh = mesh.dump(concatenate=True)
            if not isinstance(mesh, trimesh.Trimesh) or len(mesh.vertices) == 0:
                logger.error("Loaded object is not a non-empty mesh: %s", type(mesh))
                return None
            return mesh
        except Exception:
            logger.exception("Failed to load mesh from %s", mesh_path)
            return None

    def _generate_with_pyrender(
        self,
        mesh: trimesh.Trimesh,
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
            distance = max(float(camera_distance or radius * 3.5), radius * 1.5)

            scene = pyrender.Scene(
                bg_color=self.background_color,
                ambient_light=[0.38, 0.38, 0.42],
            )
            scene.add(pyrender.Mesh.from_trimesh(mesh, smooth=True))

            # Matte ground plane gives the directional key light a surface for shadows.
            floor_thickness = radius * 0.008
            floor = trimesh.creation.box(
                extents=[radius * 8.0, floor_thickness, radius * 8.0]
            )
            floor.apply_translation([
                center[0],
                bounds[0, 1] - floor_thickness * 0.5 - radius * 0.006,
                center[2],
            ])
            floor_material = pyrender.MetallicRoughnessMaterial(
                baseColorFactor=[0.105, 0.11, 0.13, 1.0],
                metallicFactor=0.0,
                roughnessFactor=0.92,
            )
            scene.add(
                pyrender.Mesh.from_trimesh(
                    floor, material=floor_material, smooth=False
                )
            )

            key_pose = self._calculate_camera_pose(
                mesh, radius * 4.0, 55.0, 35.0
            )
            key = pyrender.DirectionalLight(
                color=[1.0, 0.96, 0.9], intensity=3.2
            )
            scene.add(key, pose=key_pose)

            fill = pyrender.PointLight(
                color=[0.72, 0.82, 1.0], intensity=4.0
            )
            fill_pose = np.eye(4)
            fill_pose[:3, 3] = center + np.array([-2.0, 1.5, 2.0]) * radius
            scene.add(fill, pose=fill_pose)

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
            # Fit the full bounds with a small safety margin, keeping the asset large.
            xmag = max(float(np.max(np.abs(projected_x))) * 1.15, radius * 0.04)
            ymag = max(float(np.max(np.abs(projected_y))) * 1.15, radius * 0.04)
            camera = pyrender.OrthographicCamera(
                xmag=xmag,
                ymag=ymag,
                znear=max(radius * 0.001, 1e-4),
                zfar=max(distance + radius * 5.0, 1.0),
            )
            scene.add(camera, pose=camera_pose)

            if not os.environ.get("PYOPENGL_PLATFORM"):
                os.environ["PYOPENGL_PLATFORM"] = "egl"
            width, height = self.thumbnail_size
            renderer = pyrender.OffscreenRenderer(width * 2, height * 2)
            flags = (
                pyrender.RenderFlags.RGBA
                | pyrender.RenderFlags.SHADOWS_DIRECTIONAL
            )
            color, _ = renderer.render(scene, flags=flags)

            image = Image.fromarray(color)
            resample = (
                Image.Resampling.LANCZOS
                if self.use_antialiasing
                else Image.Resampling.BICUBIC
            )
            image = image.resize((width, height), resample)
            target = Path(output_path)
            target.parent.mkdir(parents=True, exist_ok=True)
            image.save(target, format="PNG", optimize=True)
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

    def _generate_fallback(self, mesh: trimesh.Trimesh, output_path: str) -> bool:
        """Rasterize shaded mesh faces with a soft contact shadow when EGL is absent."""
        try:
            from PIL import ImageDraw

            width, height = self.thumbnail_size
            canvas_size = (width * 2, height * 2)
            y_grid, x_grid = np.mgrid[
                0:canvas_size[1], 0:canvas_size[0]
            ]
            radial = np.maximum(
                0.0,
                1.0
                - (
                    ((x_grid / canvas_size[0]) - 0.5) ** 2
                    + ((y_grid / canvas_size[1]) - 0.42) ** 2
                )
                * 2.2,
            )
            vertical = 25.0 - 9.0 * (
                y_grid / max(canvas_size[1] - 1, 1)
            )
            background_array = np.stack(
                (
                    vertical + 5 * radial,
                    vertical + 6 * radial,
                    vertical + 9 * radial,
                ),
                axis=-1,
            )
            background = Image.fromarray(
                np.clip(background_array, 0, 255).astype(np.uint8)
            )

            vertices = np.asarray(mesh.vertices, dtype=np.float64)
            faces = np.asarray(mesh.faces, dtype=np.int64)
            if len(vertices) == 0 or len(faces) == 0:
                return False

            bounds = np.asarray(mesh.bounds, dtype=np.float64)
            center = bounds.mean(axis=0)
            yaw, pitch = np.radians([45.0, 28.0])
            cy, sy = np.cos(yaw), np.sin(yaw)
            cp, sp = np.cos(pitch), np.sin(pitch)
            centered = vertices - center
            rotated_x = centered[:, 0] * cy + centered[:, 2] * sy
            rotated_z = -centered[:, 0] * sy + centered[:, 2] * cy
            rotated_y = centered[:, 1] * cp - rotated_z * sp
            depth = centered[:, 1] * sp + rotated_z * cp
            projected = np.column_stack((rotated_x, rotated_y))
            span = max(
                float(np.ptp(projected[:, 0])),
                float(np.ptp(projected[:, 1])),
                1e-8,
            )
            margin = min(canvas_size) * 0.105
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

            # Bound CPU cost for very dense meshes while retaining face coverage.
            face_step = max(1, int(np.ceil(len(faces) / 30000)))
            render_faces = faces[::face_step]
            render_normals = np.asarray(mesh.face_normals, dtype=np.float64)[::face_step]
            render_depth = depth[render_faces].mean(axis=1)

            shadow = Image.new("L", canvas_size, 0)
            shadow_draw = ImageDraw.Draw(shadow)
            shadow_offset = int(canvas_size[1] * 0.025)
            for face in render_faces:
                polygon = [
                    (int(screen[i, 0]), int(screen[i, 1] + shadow_offset))
                    for i in face
                ]
                shadow_draw.polygon(polygon, fill=145)
            shadow = shadow.filter(
                ImageFilter.GaussianBlur(
                    radius=max(5, int(min(canvas_size) * 0.025))
                )
            )
            shadow_layer = Image.new("RGB", canvas_size, (0, 0, 0))
            background = Image.composite(shadow_layer, background, shadow)

            draw = ImageDraw.Draw(background)
            light_dir = np.array([0.35, 0.82, 0.45], dtype=np.float64)
            light_dir /= np.linalg.norm(light_dir)
            rim_dir = np.array([-0.45, 0.25, 0.86])
            base = np.array([105.0, 151.0, 181.0])
            for face_index in np.argsort(render_depth):
                face = render_faces[face_index]
                polygon = [
                    (int(screen[i, 0]), int(screen[i, 1])) for i in face
                ]
                normal = render_normals[face_index]
                diffuse = max(0.0, float(np.dot(normal, light_dir)))
                rim = max(0.0, float(np.dot(normal, rim_dir)))
                intensity = min(1.0, 0.28 + diffuse * 0.62 + rim * 0.12)
                color = tuple(
                    np.clip(base * intensity, 28, 235).astype(int).tolist()
                )
                draw.polygon(polygon, fill=color)
                draw.line(
                    polygon + [polygon[0]],
                    fill=tuple(min(255, channel + 18) for channel in color),
                    width=1,
                )

            background = background.resize(
                (width, height), Image.Resampling.LANCZOS
            )
            target = Path(output_path)
            target.parent.mkdir(parents=True, exist_ok=True)
            background.save(target, format="PNG", optimize=True)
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
            float(camera_distance or radius * 3.5), radius * 1.5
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
    elevation_angle: float = 30.0,
    azimuth_angle: float = 45.0,
) -> bool:
    """Convenience entry point shared by upload and generated-mesh workflows."""
    generator = MeshThumbnailGenerator(thumbnail_size=thumbnail_size)
    return generator.generate_thumbnail(
        mesh_path,
        output_path,
        camera_distance,
        elevation_angle,
        azimuth_angle,
    )

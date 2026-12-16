"""File handling utilities"""

import base64
import hashlib
import json
import re
try:
    import imghdr
except ImportError:
    imghdr = None
import logging
import mimetypes
import os
import time
import shutil
import tempfile
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple, Union

import aiofiles
from fastapi import UploadFile
from PIL import Image

from .exceptions import FileUploadError

logger = logging.getLogger(__name__)

# Supported file formats
SUPPORTED_IMAGE_FORMATS = [".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".tga"]
SUPPORTED_MESH_FORMATS = [".glb", ".obj", ".fbx", ".ply", ".stl", ".gltf", ".usdz"]
SUPPORTED_TEXTURE_FORMATS = [".jpg", ".jpeg", ".png", ".tga", ".exr", ".hdr"]

# Validation limits
MAX_IMAGE_RESOLUTION = (8192, 8192)  # Maximum accepted upload image resolution
MAX_MESH_VERTICES = int(os.environ.get("FORMASH_MAX_MESH_VERTICES", 5_000_000))  # Maximum 5,000,000 vertices (5000k)
MAX_MESH_FACES = int(os.environ.get("FORMASH_MAX_MESH_FACES", 5_000_000))  # Maximum 5,000,000 faces (5000k upload limit)

# MIME type mappings
MIME_TYPE_MAPPING = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "image/tiff": ".tiff",
    "model/gltf-binary": ".glb",
    "model/gltf+json": ".gltf",
    "application/wavefront-obj": ".obj",
    "model/fbx": ".fbx",
    "model/ply": ".ply",
    "model/stl": ".stl",
    "model/vnd.usdz+zip": ".usdz",
    "model/usdz": ".usdz",
    "application/octet-stream": None,  # Generic binary
}


def generate_filename(original_filename: str, prefix: str = "") -> str:
    """Generate a unique filename with UUID"""
    file_ext = Path(original_filename).suffix
    unique_id = str(uuid.uuid4())
    if prefix:
        return f"{prefix}_{unique_id}{file_ext}"
    return f"{unique_id}{file_ext}"


def get_file_size_mb(file_path: str) -> float:
    """Get file size in MB"""
    return os.path.getsize(file_path) / (1024 * 1024)


def resolve_server_file_path(path_or_url: Optional[str]) -> Optional[str]:
    """Resolve a client path only inside configured local asset roots."""
    if not path_or_url:
        return path_or_url
    path_str = str(path_or_url).strip()
    if "://" in path_str:
        from urllib.parse import urlparse
        path_str = urlparse(path_str).path

    raw = Path(path_str)
    candidates = [raw] if raw.is_absolute() else [
        Path.cwd() / path_str.lstrip("/"),
        Path.cwd().parent / path_str.lstrip("/"),
        Path.cwd().parent / "backend" / path_str.lstrip("/"),
    ]
    roots_env = os.environ.get("ALLOWED_INPUT_ROOTS", "").strip()
    roots = (
        [Path(p).expanduser().resolve() for p in roots_env.split(os.pathsep) if p.strip()]
        if roots_env else [
            (Path.cwd() / "outputs").resolve(),
            (Path.cwd() / "uploads").resolve(),
            (Path.cwd().parent / "outputs").resolve(),
            (Path.cwd().parent / "uploads").resolve(),
            (Path.cwd().parent / "backend" / "outputs").resolve(),
            (Path.cwd().parent / "backend" / "uploads").resolve(),
            (Path.cwd() / "backend" / "storage").resolve(),
            (Path.cwd().parent / "backend" / "storage").resolve(),
            (Path(__file__).resolve().parents[2] / "storage").resolve(),
            get_storage_base_dir().resolve(),
        ]
    )
    unrestricted = os.environ.get("ALLOW_LOCAL_SERVER_PATH_INPUTS", "false").lower() in {"1","true","yes","on"}
    forbidden = (Path("/proc"), Path("/sys"), Path("/dev"), Path("/etc/shadow"), Path("/etc/passwd"))
    for candidate in candidates:
        try:
            resolved = candidate.resolve(strict=True)
        except (FileNotFoundError, OSError):
            continue
        if any(resolved == root or root in resolved.parents for root in forbidden):
            raise FileUploadError(path_str, "Access to protected server paths is not allowed")
        if unrestricted or any(resolved == root or root in resolved.parents for root in roots):
            return str(resolved)
    raise FileUploadError(path_str, "Server file path is outside configured input roots. Use file_id input instead.")


def detect_file_type_from_content(file_path: str) -> str:
    """Detect file type from content analysis"""
    try:
        # Try to detect if it's an image
        if imghdr is not None:
            img_type = imghdr.what(file_path)
            if img_type:
                return f"image/{img_type}"
        else:
            try:
                with Image.open(file_path) as img:
                    if img.format:
                        return f"image/{img.format.lower()}"
            except Exception:
                pass

        # Check MIME type
        mime_type, _ = mimetypes.guess_type(file_path)
        if mime_type:
            return mime_type

        # Check file extension as fallback
        ext = Path(file_path).suffix.lower()
        if ext in SUPPORTED_IMAGE_FORMATS:
            return "image/generic"
        elif ext in SUPPORTED_MESH_FORMATS:
            return "model/generic"

        return "application/octet-stream"
    except Exception:
        return "application/octet-stream"


def validate_image_file(
    file_path: str,
    max_resolution: Tuple[int, int] = (8192, 8192),
    optimize_large: bool = True,
) -> Dict:
    """Validate and get info about an image file, auto-optimizing large camera photos if needed."""
    try:
        try:
            with Image.open(file_path) as img:
                width, height = img.size
                format_name = img.format or "PNG"
                mode = img.mode

                if width > max_resolution[0] or height > max_resolution[1]:
                    raise ValueError(
                        f"Image resolution {width}x{height} exceeds maximum {max_resolution[0]}x{max_resolution[1]}"
                    )

                TARGET_MAX = 2048
                if optimize_large and (width > TARGET_MAX or height > TARGET_MAX):
                    img_copy = img.copy()
                    img_copy.thumbnail((TARGET_MAX, TARGET_MAX), Image.Resampling.LANCZOS)
                    save_kwargs = {}
                    if format_name in ("JPEG", "JPG"):
                        save_kwargs["quality"] = 95
                    elif format_name == "PNG":
                        save_kwargs["optimize"] = True
                    img_copy.save(file_path, format=format_name, **save_kwargs)
                    width, height = img_copy.size

                return {
                    "valid": True,
                    "width": width,
                    "height": height,
                    "format": format_name,
                    "mode": mode,
                    "file_size_mb": get_file_size_mb(file_path),
                }
        except OSError as pil_err:
            # OpenCV is only a decoder fallback for WebP. Never use it to bypass
            # PIL's resolution/decompression-bomb validation for other formats.
            if Path(file_path).suffix.lower() != ".webp":
                return {"valid": False, "error": str(pil_err)}
            import cv2
            cv_img = cv2.imread(file_path, cv2.IMREAD_UNCHANGED)
            if cv_img is not None:
                h, w = cv_img.shape[:2]
                if w > max_resolution[0] or h > max_resolution[1]:
                    return {
                        "valid": False,
                        "error": (
                            f"Image resolution {w}x{h} exceeds maximum "
                            f"{max_resolution[0]}x{max_resolution[1]}"
                        ),
                    }
                return {
                    "valid": True,
                    "width": w,
                    "height": h,
                    "format": "WEBP",
                    "mode": "RGB",
                    "file_size_mb": get_file_size_mb(file_path),
                }
            return {"valid": False, "error": str(pil_err)}
    except Exception as e:
        return {"valid": False, "error": str(e)}


def validate_mesh_file(
    file_path: str,
    max_vertices: int = MAX_MESH_VERTICES,
    max_faces: int = MAX_MESH_FACES,
) -> Dict:
    """Validate and get info about a mesh file"""
    try:
        if Path(file_path).suffix.lower() == ".gltf":
            try:
                with open(file_path, "r", encoding="utf-8") as handle:
                    gltf_data = json.load(handle)
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError(f"Invalid GLTF JSON: {exc}") from exc

            if not isinstance(gltf_data, dict) or not isinstance(gltf_data.get("asset"), dict):
                raise ValueError('Invalid GLTF JSON: missing required "asset" object.')

            buffers = gltf_data.get("buffers", [])
            images = gltf_data.get("images", [])
            buffer_views = gltf_data.get("bufferViews", [])
            if not isinstance(buffers, list) or not isinstance(images, list) or not isinstance(buffer_views, list):
                raise ValueError("Invalid GLTF JSON: buffers, images, and bufferViews must be arrays.")

            for index, resource in enumerate(buffers):
                uri = resource.get("uri") if isinstance(resource, dict) else None
                if (
                    not isinstance(uri, str)
                    or not uri.strip().lower().startswith("data:")
                    or "," not in uri
                    or not uri.rsplit(",", 1)[1].strip()
                ):
                    raise ValueError(
                        f"GLTF buffer {index + 1} must be embedded as a data URI. "
                        "External GLTF dependencies are not supported; embed all resources or upload a self-contained GLB."
                    )

            for index, image in enumerate(images):
                if not isinstance(image, dict):
                    raise ValueError(f"Invalid GLTF JSON: image {index + 1} must be an object.")
                uri = image.get("uri")
                if isinstance(uri, str) and uri.strip():
                    if (
                        not uri.strip().lower().startswith("data:")
                        or "," not in uri
                        or not uri.rsplit(",", 1)[1].strip()
                    ):
                        raise ValueError(
                            "External GLTF dependencies are not supported. "
                            "Embed buffers and textures as data URIs or upload a self-contained GLB."
                        )
                else:
                    view_index = image.get("bufferView")
                    if isinstance(view_index, bool) or not isinstance(view_index, int) or not 0 <= view_index < len(buffer_views):
                        raise ValueError(
                            f"GLTF image {index + 1} must use an embedded data URI or a valid bufferView."
                        )

        import numpy as np
        import trimesh

        # Load mesh using trimesh with process=False to preserve sharp edges and normals
        mesh = trimesh.load(file_path, process=False)

        # Handle scene objects
        if isinstance(mesh, trimesh.Scene):
            # Get the combined mesh from scene
            mesh = mesh.dump(concatenate=True)

        if not isinstance(mesh, trimesh.Trimesh):
            return {
                "valid": False,
                "error": f"Loaded object is not a valid mesh: {type(mesh)}",
            }

        # Get mesh statistics
        vertex_count = len(mesh.vertices)
        face_count = len(mesh.faces)

        if not np.isfinite(mesh.vertices).all():
            raise ValueError("Mesh contains non-finite vertex coordinates")

        # Check vertex count
        if vertex_count > max_vertices:
            raise ValueError(
                f"Mesh has {vertex_count:,} vertices, which exceeds the maximum allowable upload limit of {max_vertices:,} vertices."
            )

        # Check face count
        if face_count > max_faces:
            raise ValueError(
                f"Mesh has {face_count:,} faces, which exceeds the maximum allowable upload limit of {max_faces:,} (2000k) faces."
            )

        # Basic mesh validation
        if vertex_count == 0 or face_count == 0:
            raise ValueError("Mesh is empty (no vertices or faces)")

        return {
            "valid": True,
            "vertex_count": vertex_count,
            "face_count": face_count,
            "file_size_mb": get_file_size_mb(file_path),
            "is_watertight": bool(mesh.is_watertight),
        }

    except Exception as e:
        return {"valid": False, "error": str(e)}


def validate_base64_data(
    base64_data: str,
    max_bytes: int = 100 * 1024 * 1024,
) -> Tuple[bool, Optional[str], Optional[bytes]]:
    """Validate base64 data and extract content type"""
    try:
        # Check if it has data URL prefix
        content_type = None
        if base64_data[:5].lower() == "data:":
            if "," not in base64_data:
                return False, None, None
            header, base64_data = base64_data.split(",", 1)

            # Extract content type from header
            content_type = header.split(":", 1)[1].split(";", 1)[0].strip().lower()

        if len(base64_data) > ((max_bytes + 2) // 3) * 4:
            return False, None, None
        missing_padding = (-len(base64_data)) % 4
        if len(base64_data) % 4 == 1:
            return False, None, None
        existing_padding = len(base64_data) - len(base64_data.rstrip("="))
        total_padding = existing_padding + missing_padding
        if total_padding > 2:
            return False, None, None
        decoded_size = ((len(base64_data) + missing_padding) // 4) * 3 - total_padding
        if decoded_size > max_bytes:
            return False, None, None
        try:
            # Handle missing base64 padding
            if missing_padding:
                base64_data += "=" * (4 - missing_padding)
            decoded_data = base64.b64decode(base64_data, validate=True)
        except Exception:
            return False, None, None

        # Validate it's not empty
        if len(decoded_data) == 0:
            return False, None, None
        if len(decoded_data) > max_bytes:
            return False, None, None

        return True, content_type, decoded_data
    except Exception:
        return False, None, None


async def save_upload_file(
    upload_file: UploadFile,
    destination_dir: str,
    max_size_mb: int = 100,
    validate_content: bool = True,
) -> Dict[str, Union[str, int, float, bool, Dict]]:
    """Save uploaded file to destination directory with enhanced validation"""
    try:
        # Create destination directory if it doesn't exist
        Path(destination_dir).mkdir(parents=True, exist_ok=True)

        # Validate file extension
        if upload_file.filename and not validate_file_extension(
            upload_file.filename, SUPPORTED_IMAGE_FORMATS + SUPPORTED_MESH_FORMATS
        ):
            raise FileUploadError(
                upload_file.filename,
                f"Unsupported file format. Supported: {SUPPORTED_IMAGE_FORMATS + SUPPORTED_MESH_FORMATS}",
            )

        # Generate unique filename
        filename = generate_filename(upload_file.filename or "upload.bin", "upload")
        file_path = Path(destination_dir) / filename

        max_size_bytes = max_size_mb * 1024 * 1024
        total_bytes = 0
        try:
            async with aiofiles.open(file_path, "wb") as f:
                while chunk := await upload_file.read(1024 * 1024):
                    total_bytes += len(chunk)
                    if total_bytes > max_size_bytes:
                        raise FileUploadError(upload_file.filename or "unknown", f"File size exceeds limit ({max_size_mb}MB)")
                    await f.write(chunk)
        except Exception:
            file_path.unlink(missing_ok=True)
            raise
        file_size_mb = total_bytes / (1024 * 1024)

        # Validate content if requested
        validation_info = {}
        if validate_content and upload_file.filename:
            file_type = get_file_type_from_extension(upload_file.filename)
            if file_type == "image":
                validation_info = validate_image_file(str(file_path))
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        upload_file.filename or "unknown",
                        validation_info.get("error", "Invalid image file"),
                    )
            elif file_type == "mesh":
                validation_info = validate_mesh_file(str(file_path))
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        upload_file.filename or "unknown",
                        validation_info.get("error", "Invalid mesh file"),
                    )

        logger.info(f"Saved uploaded file: {file_path} ({file_size_mb:.1f}MB)")

        return {
            "file_path": str(file_path),
            "original_filename": upload_file.filename or "unknown",
            "saved_filename": filename,
            "file_size_mb": file_size_mb,
            "content_type": upload_file.content_type or "application/octet-stream",
            "file_type": get_file_type_from_extension(upload_file.filename or filename),
            "validation_info": validation_info,
        }

    except Exception as e:
        if isinstance(e, FileUploadError):
            raise
        raise FileUploadError(upload_file.filename or "unknown", str(e))


async def save_base64_file(
    base64_data: str,
    filename: str,
    destination_dir: str,
    validate_content: bool = True,
    max_size_mb: int = 100,
) -> Dict[str, Union[str, int, float, bool, Dict]]:
    """Save base64 encoded data to file with enhanced validation"""
    try:
        # Create destination directory if it doesn't exist
        Path(destination_dir).mkdir(parents=True, exist_ok=True)

        # Validate base64 data
        is_valid, content_type, decoded_data = validate_base64_data(
            base64_data, max_size_mb * 1024 * 1024
        )
        if not is_valid:
            raise FileUploadError(filename, "Invalid base64 data")

        # Determine file extension from content type or filename
        file_ext = None
        if content_type and content_type in MIME_TYPE_MAPPING:
            file_ext = MIME_TYPE_MAPPING[content_type]

        if not file_ext:
            file_ext = Path(filename).suffix
            if not file_ext:
                # Try to detect from decoded data
                with tempfile.TemporaryDirectory() as temp_dir:
                    temp_path = Path(temp_dir) / "content_probe"
                    temp_path.write_bytes(decoded_data or b"")
                    detected_type = detect_file_type_from_content(str(temp_path))
                if detected_type.startswith("image/"):
                    file_ext = ".png"  # Default to PNG for images
                else:
                    file_ext = ".bin"  # Binary for others

        # Create filename with proper extension
        base_name = Path(filename).stem if filename else "base64_file"
        final_filename = f"{base_name}{file_ext}"

        # Validate file extension
        if not validate_file_extension(
            final_filename, SUPPORTED_IMAGE_FORMATS + SUPPORTED_MESH_FORMATS
        ):
            raise FileUploadError(
                filename,
                f"Unsupported file format. Supported: {SUPPORTED_IMAGE_FORMATS + SUPPORTED_MESH_FORMATS}",
            )

        # Generate unique filename
        unique_filename = generate_filename(final_filename, "b64")
        file_path = Path(destination_dir) / unique_filename

        # Save file
        async with aiofiles.open(file_path, "wb") as f:
            await f.write(decoded_data or b"")

        file_size_mb = get_file_size_mb(str(file_path))

        # Validate content if requested
        validation_info = {}
        if validate_content:
            file_type = get_file_type_from_extension(final_filename)
            if file_type == "image":
                validation_info = validate_image_file(str(file_path))
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        filename, validation_info.get("error", "Invalid image file")
                    )
            elif file_type == "mesh":
                validation_info = validate_mesh_file(str(file_path))
                if not validation_info.get("valid", False):
                    os.remove(file_path)
                    raise FileUploadError(
                        filename, validation_info.get("error", "Invalid mesh file")
                    )

        logger.info(f"Saved base64 file: {file_path} ({file_size_mb:.1f}MB)")

        return {
            "file_path": str(file_path),
            "original_filename": filename,
            "saved_filename": unique_filename,
            "file_size_mb": file_size_mb,
            "content_type": content_type or "application/octet-stream",
            "file_type": get_file_type_from_extension(final_filename),
            "validation_info": validation_info,
        }

    except Exception as e:
        if isinstance(e, FileUploadError):
            raise
        raise FileUploadError(filename, f"Failed to save base64 data: {str(e)}")


async def process_mixed_input(
    file_upload: Optional[UploadFile] = None,
    base64_data: Optional[str] = None,
    file_path: Optional[str] = None,
    destination_dir: str = "",
    max_size_mb: int = 100,
) -> Dict[str, Union[str, int, float, bool, Dict]]:
    """Process input that can be upload, base64, or existing file path"""
    if sum(bool(x) for x in [file_upload, base64_data, file_path]) != 1:
        raise ValueError(
            "Exactly one of file_upload, base64_data, or file_path must be provided"
        )

    if file_upload:
        return await save_upload_file(file_upload, destination_dir, max_size_mb)
    elif base64_data:
        filename = "uploaded_file"
        return await save_base64_file(base64_data, filename, destination_dir)
    elif file_path:
        # Validate existing file path
        if not os.path.exists(file_path):
            raise FileUploadError(file_path, "File does not exist")

        file_size_mb = get_file_size_mb(file_path)
        file_type = get_file_type_from_extension(file_path)

        validation_info = {}
        if file_type == "image":
            validation_info = validate_image_file(file_path)
            if not validation_info.get("valid", False):
                raise FileUploadError(
                    file_path, validation_info.get("error", "Invalid image file")
                )
        elif file_type == "mesh":
            validation_info = validate_mesh_file(file_path)
            if not validation_info.get("valid", False):
                raise FileUploadError(
                    file_path, validation_info.get("error", "Invalid mesh file")
                )

        return {
            "file_path": file_path,
            "original_filename": os.path.basename(file_path),
            "saved_filename": os.path.basename(file_path),
            "file_size_mb": file_size_mb,
            "content_type": detect_file_type_from_content(file_path),
            "file_type": file_type,
            "validation_info": validation_info,
        }

    # This should never be reached due to the validation at the start
    raise ValueError("Invalid input combination")


def encode_file_to_base64(file_path: str) -> str:
    """Encode a file to base64 string with data URL format"""
    try:
        content_type = detect_file_type_from_content(file_path)

        with open(file_path, "rb") as f:
            encoded_data = base64.b64encode(f.read()).decode("utf-8")

        return f"data:{content_type};base64,{encoded_data}"
    except Exception as e:
        raise FileUploadError(file_path, f"Failed to encode file to base64: {str(e)}")


def cleanup_temp_files(file_paths: List[str]) -> None:
    """Clean up temporary files"""
    for file_path in file_paths:
        try:
            if os.path.exists(file_path):
                os.remove(file_path)
                logger.debug(f"Cleaned up file: {file_path}")
        except Exception as e:
            logger.warning(f"Failed to cleanup file {file_path}: {str(e)}")


async def cleanup_old_files(directory: str, max_age_hours: int = 24) -> int:
    """Clean up files older than specified hours"""
    cleanup_count = 0
    cutoff_time = datetime.now() - timedelta(hours=max_age_hours)

    try:
        for file_path in Path(directory).iterdir():
            if file_path.is_file():
                file_mtime = datetime.fromtimestamp(file_path.stat().st_mtime)
                if file_mtime < cutoff_time:
                    try:
                        file_path.unlink()
                        cleanup_count += 1
                        logger.debug(f"Cleaned up old file: {file_path}")
                    except Exception as e:
                        logger.warning(
                            f"Failed to cleanup old file {file_path}: {str(e)}"
                        )

    except Exception as e:
        logger.error(f"Error during cleanup of directory {directory}: {str(e)}")

    if cleanup_count > 0:
        logger.info(f"Cleaned up {cleanup_count} old files from {directory}")

    return cleanup_count


def ensure_directory(directory: str) -> None:
    """Ensure directory exists, create if it doesn't"""
    Path(directory).mkdir(parents=True, exist_ok=True)


def get_safe_filename(filename: str) -> str:
    """Get safe filename by removing/replacing problematic characters"""
    import re

    # Remove path separators and other problematic characters
    safe_name = re.sub(r'[<>:"/\\|?*]', "_", filename)

    # Limit length
    if len(safe_name) > 255:
        name, ext = os.path.splitext(safe_name)
        safe_name = name[: 255 - len(ext)] + ext

    return safe_name


def copy_file(src: str, dst: str) -> None:
    """Copy file from source to destination"""
    try:
        shutil.copy2(src, dst)
        logger.debug(f"Copied file from {src} to {dst}")
    except Exception as e:
        raise FileUploadError(src, f"Failed to copy file: {str(e)}")


def move_file(src: str, dst: str) -> None:
    """Move file from source to destination"""
    try:
        shutil.move(src, dst)
        logger.debug(f"Moved file from {src} to {dst}")
    except Exception as e:
        raise FileUploadError(src, f"Failed to move file: {str(e)}")


async def create_temp_directory() -> str:
    """Create a temporary directory"""
    temp_dir = tempfile.mkdtemp(prefix="p3d_")
    logger.debug(f"Created temporary directory: {temp_dir}")
    return temp_dir


def validate_file_extension(filename: str, allowed_extensions: List[str]) -> bool:
    """Validate file extension against allowed list"""
    file_ext = Path(filename).suffix.lower()
    return file_ext in [ext.lower() for ext in allowed_extensions]


def get_file_type_from_extension(filename: str) -> str:
    """Get file type based on extension"""
    ext = Path(filename).suffix.lower()

    if ext in SUPPORTED_IMAGE_FORMATS:
        return "image"
    elif ext in SUPPORTED_MESH_FORMATS:
        return "mesh"
    elif ext in SUPPORTED_TEXTURE_FORMATS:
        return "texture"
    else:
        return "unknown"

def get_storage_base_dir() -> Path:
    """Return canonical storage base directory (e.g. backend/storage)."""
    env_path = os.environ.get("STORAGE_LOCAL_PATH", "").strip()
    if env_path:
        base = Path(env_path)
        if not base.is_absolute():
            # Resolve relative paths from the project root, not from the backend dir.
            # changes made by user - fixed backend/backend/storage bug
            base = (Path(__file__).resolve().parents[3] / base).resolve()
    else:
        base = (Path(__file__).resolve().parents[2] / "storage").resolve()
    base.mkdir(parents=True, exist_ok=True)
    return base


class OutputPathGenerator:
    """Utility class for generating output file paths within canonical storage."""

    def __init__(self, base_output_dir: Optional[Union[str, Path]] = None):
        storage_base = get_storage_base_dir()
        if base_output_dir is None or str(base_output_dir).strip() in ("outputs", "./outputs", "storage", "./storage"):
            self.base_output_dir = storage_base
        else:
            p = Path(base_output_dir)
            if not p.is_absolute():
                self.base_output_dir = (storage_base / p).resolve()
            else:
                self.base_output_dir = p
        self.base_output_dir.mkdir(parents=True, exist_ok=True)

    def generate_mesh_path(
        self,
        model_id: str,
        base_name: str,
        output_format: str = "glb",
        subdirectory: str = "meshes",
    ) -> Path:
        """Generate output path for mesh files."""
        output_dir = self.base_output_dir / subdirectory
        output_dir.mkdir(parents=True, exist_ok=True)

        unique_id = uuid.uuid4().hex
        filename = f"{model_id}_{base_name}_{unique_id}.{output_format}"

        return output_dir / filename

    def generate_segmentation_path(
        self,
        model_id: str,
        base_name: str,
        output_format: str = "glb",
        subdirectory: str = "segmented",
    ) -> Path:
        """Generate output path for segmented mesh files."""
        output_dir = self.base_output_dir / subdirectory
        output_dir.mkdir(parents=True, exist_ok=True)

        unique_id = uuid.uuid4().hex
        filename = f"{model_id}_{base_name}_{unique_id}.{output_format}"

        return output_dir / filename

    def generate_rigged_path(
        self,
        model_id: str,
        base_name: str,
        output_format: str = "fbx",
        subdirectory: str = "rigged",
    ) -> Path:
        """Generate output path for rigged mesh files."""
        output_dir = self.base_output_dir / subdirectory
        output_dir.mkdir(parents=True, exist_ok=True)

        timestamp = int(time.time())
        filename = f"{model_id}_{base_name}_{timestamp}.{output_format}"

        return output_dir / filename

    def generate_info_path(self, mesh_path: Path) -> Path:
        """Generate corresponding JSON info path for a mesh file."""
        return mesh_path.with_suffix(".json")

    def generate_temp_path(self, base_name: str, extension: str = "glb") -> Path:
        """Generate temporary file path."""
        temp_dir = self.base_output_dir / "temp"
        temp_dir.mkdir(parents=True, exist_ok=True)

        unique_id = uuid.uuid4().hex
        filename = f"temp_{base_name}_{unique_id}.{extension}"

        return temp_dir / filename

    def cleanup_temp_files(self, max_age_hours: int = 24):
        """Clean up temporary files older than specified hours."""
        temp_dir = self.base_output_dir / "temp"
        if not temp_dir.exists():
            return

        current_time = time.time()
        max_age_seconds = max_age_hours * 3600

        for temp_file in temp_dir.iterdir():
            if temp_file.is_file():
                file_age = current_time - temp_file.stat().st_mtime
                if file_age > max_age_seconds:
                    try:
                        temp_file.unlink()
                        logger.info(f"Cleaned up temp file: {temp_file}")
                    except Exception as e:
                        logger.warning(
                            f"Failed to cleanup temp file {temp_file}: {str(e)}"
                        )


# ==============================================================================
# Workspace Storage Manager & Manifest Projection (Docs/TASKS.md §21 & §22)
# ==============================================================================

class WorkspaceStorageManager:
    """Manages filesystem hierarchy strictly conforming to Section 21 & 22."""

    # Map of operation_type -> workspace subdirectory. No .operations/ staging.
    _TOOL_FOLDER_MAP = {
        "generate": "mesh",
        "texture": "texture/pbr",
        "segmentation": "segmentation",
        "retopology": "retopology",
        "refine": "refine",
        "uv": "uv",
        "rigging": "rigging",
        "animation": "animation",
        "lod": "lod",
        "collision": "collision",
    }

    def __init__(self, storage_root: Optional[Union[str, Path]] = None):
        if storage_root is not None:
            self.storage_root = Path(storage_root).resolve()
        else:
            self.storage_root = get_storage_base_dir().resolve()
        self.storage_root.mkdir(parents=True, exist_ok=True)
        self.temp_root = self.storage_root / "temp"
        # Do not create temp_root eagerly — only when an operation needs it

    def assert_safe_id(self, identifier: str) -> None:
        """Validate that an identifier contains no path traversal sequences."""
        if not identifier:
            raise ValueError("Identifier cannot be empty")
        if ".." in identifier or "/" in identifier or "\\" in identifier:
            raise ValueError(f"Path traversal detected in identifier: {identifier}")
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", identifier):
            raise ValueError(f"Invalid identifier contains illegal characters: {identifier}")

    def mint_workspace_id(self, stem: str, existing_ids: Optional[Set[str]] = None) -> str:
        """Generate collision-safe workspace identifier <name>_<short-hash>."""
        clean = re.sub(r"[^a-zA-Z0-9_-]", "_", stem).strip("_").lower()[:32] or "workspace"
        existing = existing_ids or set()
        while True:
            short_hash = hashlib.sha256(f"{clean}:{time.time_ns()}:{uuid.uuid4().hex}".encode()).hexdigest()[:6]
            candidate = f"{clean}_{short_hash}"
            if candidate not in existing:
                return candidate

    def get_workspace_dir(self, workspace_id: str) -> Path:
        """Resolve a workspace directory without following a workspace-root symlink."""
        self.assert_safe_id(workspace_id)
        expected = self.storage_root / workspace_id
        try:
            target = expected.resolve()
        except (OSError, RuntimeError) as exc:
            raise ValueError(f"Workspace directory cannot be resolved: {workspace_id}") from exc
        if target != expected:
            raise ValueError(f"Workspace directory must not be a symlink: {workspace_id}")
        if not target.is_relative_to(self.storage_root):
            raise ValueError(f"Path traversal detected: {workspace_id}")
        return target

    def resolve_workspace_path(
        self, workspace_id: str, relative_path: Union[str, Path], *, strict: bool = False
    ) -> Path:
        """Resolve a relative path and reject any escape from its owning workspace."""
        workspace_dir = self.get_workspace_dir(workspace_id)
        relative = Path(relative_path)
        if not str(relative_path) or relative.is_absolute():
            raise ValueError("Workspace file path must be relative and non-empty")
        try:
            resolved = (workspace_dir / relative).resolve(strict=strict)
        except (OSError, RuntimeError) as exc:
            raise ValueError("Workspace file path cannot be resolved") from exc
        if not resolved.is_relative_to(workspace_dir):
            raise ValueError("Workspace file path is outside its workspace")
        return resolved

    def create_workspace_tree(self, workspace_id: str, create_subdirs: bool = True) -> Path:
        """Create Section 21 workspace directory structure."""
        ws_dir = self.get_workspace_dir(workspace_id)
        ws_dir.mkdir(parents=True, exist_ok=True)
        if create_subdirs:
            for relative in ("input", "mesh"):
                subdir = self.resolve_workspace_path(workspace_id, relative)
                subdir.mkdir(parents=True, exist_ok=True)
                self.resolve_workspace_path(workspace_id, relative, strict=True)
        return ws_dir


    def get_version_mesh_path(self, workspace_id: str, operation_type: str, ext: str, dest_dir: Path) -> Path:
        """Generate a versioned mesh path only inside its owning workspace."""
        self.assert_safe_id(operation_type)
        if not re.fullmatch(r"\.[a-zA-Z0-9]{1,10}", ext):
            raise ValueError("Invalid mesh file extension")
        workspace_dir = self.get_workspace_dir(workspace_id)
        dest_dir = Path(dest_dir).resolve()
        if not dest_dir.is_relative_to(workspace_dir):
            raise ValueError("Mesh destination is outside its workspace")
        dest_dir.mkdir(parents=True, exist_ok=True)
        if operation_type == "generate":
            final_mesh_path = dest_dir / f"{workspace_id}{ext}"
            if final_mesh_path.exists():
                version = 2
                while True:
                    final_mesh_path = dest_dir / f"{workspace_id}_v{version:03d}{ext}"
                    if not final_mesh_path.exists():
                        break
                    version += 1
            return final_mesh_path

        final_mesh_name = f"{workspace_id}_{operation_type}{ext}"
        final_mesh_path = dest_dir / final_mesh_name
        version = 2
        while final_mesh_path.exists():
            final_mesh_name = f"{workspace_id}_{operation_type}_v{version:03d}{ext}"
            final_mesh_path = dest_dir / final_mesh_name
            version += 1
        return final_mesh_path

    def publish_derived_mesh(
        self,
        workspace_id: str,
        operation_type: str,
        temp_mesh_path: Path,
        temp_thumbnail_path: Optional[Path] = None,
    ) -> Dict[str, Any]:
        """Atomic publication conforming to Section 21 & Section 22.7."""
        self.assert_safe_id(operation_type)
        ws_dir = self.get_workspace_dir(workspace_id)
        subdir_name = self._TOOL_FOLDER_MAP.get(operation_type, operation_type)
        dest_dir = (ws_dir / subdir_name).resolve()
        if not dest_dir.is_relative_to(ws_dir):
            raise ValueError("Operation output directory is outside its workspace")
        dest_dir.mkdir(parents=True, exist_ok=True)

        ext = temp_mesh_path.suffix.lower()
        if not ext:
            raise ValueError(f"Unsupported retained mesh format: no extension")
        final_mesh_path = self.get_version_mesh_path(workspace_id, operation_type, ext, dest_dir)

        # Publish through unique staging paths; remove partial output on failure.
        staging_path = dest_dir / f".staging_{uuid.uuid4().hex}"
        thumb_staging = None
        final_thumb_path = None
        try:
            mesh_source = Path(temp_mesh_path)
            if mesh_source.is_symlink() or not mesh_source.is_file():
                raise FileNotFoundError("Operation mesh output is missing or unsafe")
            mesh_source = mesh_source.resolve(strict=True)
            if mesh_source.is_relative_to(ws_dir):
                os.replace(mesh_source, staging_path)
            else:
                shutil.copy2(mesh_source, staging_path)
            staging_path.replace(final_mesh_path)

            if temp_thumbnail_path and Path(temp_thumbnail_path).exists():
                # Keep each retained mesh version paired with its own thumbnail.
                thumbnail_source = Path(temp_thumbnail_path)
                if thumbnail_source.is_symlink() or not thumbnail_source.is_file():
                    raise ValueError("Operation thumbnail is unsafe")
                thumbnail_source = thumbnail_source.resolve(strict=True)
                final_thumb_path = dest_dir / f"{final_mesh_path.stem}_thumbnail.png"
                thumb_staging = dest_dir / f".staging_thumb_{uuid.uuid4().hex}"
                if thumbnail_source.is_relative_to(ws_dir):
                    os.replace(thumbnail_source, thumb_staging)
                else:
                    shutil.copy2(thumbnail_source, thumb_staging)
                thumb_staging.replace(final_thumb_path)

            relative_mesh_path = str(final_mesh_path.relative_to(ws_dir))
            relative_thumb_path = str(final_thumb_path.relative_to(ws_dir)) if final_thumb_path else None

            return {
                "mesh_path": final_mesh_path,
                "relative_mesh_path": relative_mesh_path,
                "thumbnail_path": final_thumb_path,
                "relative_thumbnail_path": relative_thumb_path,
            }
        except Exception:
            for partial_path in (staging_path, thumb_staging, final_mesh_path, final_thumb_path):
                if partial_path:
                    try:
                        Path(partial_path).unlink(missing_ok=True)
                    except OSError as cleanup_exc:
                        logger.warning("Could not remove partial publication %s: %s", partial_path, cleanup_exc)
            raise

    def publish_lod_levels(
        self,
        workspace_id: str,
        staged_levels: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """Atomically publish validated LOD1..LODN artifacts into <workspace_id>/lod/."""
        self.assert_safe_id(workspace_id)
        ws_dir = self.get_workspace_dir(workspace_id)
        dest_dir = (ws_dir / "lod").resolve()
        if not dest_dir.is_relative_to(ws_dir):
            raise ValueError("LOD output directory is outside its workspace")
        dest_dir.mkdir(parents=True, exist_ok=True)

        version = 1
        while True:
            prefix = f"{workspace_id}_lod_v{version:03d}_lod"
            conflict = any(dest_dir.glob(f"{prefix}*"))
            if not conflict:
                break
            version += 1

        staged_pairs: List[tuple[Path, Path, Dict[str, Any]]] = []
        created_paths: List[Path] = []
        try:
            for item in staged_levels:
                level_num = int(item["level"])
                src_path = Path(item["path"])
                if src_path.is_symlink() or not src_path.is_file():
                    raise FileNotFoundError(f"Staged LOD{level_num} file is missing or unsafe")
                resolved_src = src_path.resolve(strict=True)
                ext = resolved_src.suffix.lower()
                if not re.fullmatch(r"\.[a-zA-Z0-9]{1,10}", ext):
                    raise ValueError(f"Invalid LOD{level_num} extension")

                final_path = dest_dir / f"{workspace_id}_lod_v{version:03d}_lod{level_num}{ext}"
                staging_path = dest_dir / f".staging_lod{level_num}_{uuid.uuid4().hex}"
                created_paths.extend([staging_path, final_path])
                if resolved_src.is_relative_to(ws_dir):
                    os.replace(resolved_src, staging_path)
                else:
                    shutil.copy2(resolved_src, staging_path)
                staged_pairs.append((staging_path, final_path, item))

            published: List[Dict[str, Any]] = []
            for staging_path, final_path, item in staged_pairs:
                staging_path.replace(final_path)
                published.append({
                    **item,
                    "mesh_path": final_path,
                    "relative_mesh_path": final_path.relative_to(ws_dir).as_posix(),
                })
            return published
        except Exception:
            for partial in created_paths:
                try:
                    partial.unlink(missing_ok=True)
                except OSError as cleanup_exc:
                    logger.warning("Could not remove partial LOD publication %s: %s", partial, cleanup_exc)
            raise

    def publish_collision_artifact(
        self,
        workspace_id: str,
        staged_glb_path: Union[str, Path],
        staged_meta_path: Union[str, Path],
        staged_qa_path: Union[str, Path],
        staging_dir: Optional[Union[str, Path]] = None,
    ) -> Dict[str, Any]:
        """Atomically publish validated collision.glb, collision.json, and qa.json into collision/vNNN/."""
        self.assert_safe_id(workspace_id)
        ws_dir = self.get_workspace_dir(workspace_id)
        col_root = (ws_dir / "collision").resolve()
        if not col_root.is_relative_to(ws_dir):
            raise ValueError("Collision output directory is outside its workspace")
        col_root.mkdir(parents=True, exist_ok=True)

        glb_src = Path(staged_glb_path).resolve(strict=True)
        meta_src = Path(staged_meta_path).resolve(strict=True)
        qa_src = Path(staged_qa_path).resolve(strict=True)
        for src in (glb_src, meta_src, qa_src):
            if src.is_symlink() or not src.is_file():
                raise FileNotFoundError(f"Staged collision file is missing or unsafe: {src.name}")

        version = 1
        while True:
            version_tag = f"v{version:03d}"
            final_dir = col_root / version_tag
            if not final_dir.exists() and not final_dir.is_symlink():
                break
            version += 1

        staging_bundle = col_root / f".publish_{uuid.uuid4().hex}"
        try:
            staging_bundle.mkdir()
            shutil.copy2(glb_src, staging_bundle / "collision.glb")
            shutil.copy2(meta_src, staging_bundle / "collision.json")
            shutil.copy2(qa_src, staging_bundle / "qa.json")
            os.replace(staging_bundle, final_dir)

            if staging_dir:
                st_path = Path(staging_dir).resolve()
                if st_path.is_dir() and st_path.is_relative_to(col_root) and st_path.name.startswith(".staging_"):
                    shutil.rmtree(st_path, ignore_errors=True)

            final_glb = (final_dir / "collision.glb").resolve(strict=True)
            final_meta = (final_dir / "collision.json").resolve(strict=True)
            final_qa = (final_dir / "qa.json").resolve(strict=True)
            return {
                "version": version,
                "version_tag": version_tag,
                "artifact_dir": final_dir,
                "glb_path": final_glb,
                "meta_path": final_meta,
                "qa_path": final_qa,
                "relative_glb_path": final_glb.relative_to(ws_dir).as_posix(),
                "relative_meta_path": final_meta.relative_to(ws_dir).as_posix(),
                "relative_qa_path": final_qa.relative_to(ws_dir).as_posix(),
                "filename": f"{workspace_id}_collision_{version_tag}.glb",
            }
        except Exception:
            shutil.rmtree(staging_bundle, ignore_errors=True)
            shutil.rmtree(final_dir, ignore_errors=True)
            raise

    def publish_bake_artifact(
        self,
        workspace_id: str,
        staging_dir: Union[str, Path],
    ) -> Dict[str, Any]:
        """Atomically promote a verified staged bake directory (baked.glb + PNG maps + JSONs) to bake/vNNN/."""
        self.assert_safe_id(workspace_id)
        ws_dir = self.get_workspace_dir(workspace_id)
        bake_root = (ws_dir / "bake").resolve()
        if not bake_root.is_relative_to(ws_dir):
            raise ValueError("Bake output directory is outside its workspace")
        bake_root.mkdir(parents=True, exist_ok=True)

        st_dir = Path(staging_dir).resolve(strict=True)
        if st_dir.is_symlink() or not st_dir.is_dir() or not st_dir.is_relative_to(bake_root):
            raise ValueError("Invalid bake staging directory")

        glb_src = (st_dir / "baked.glb").resolve(strict=True)
        meta_src = (st_dir / "bake.json").resolve(strict=True)
        qa_src = (st_dir / "qa.json").resolve(strict=True)
        for req in (glb_src, meta_src, qa_src):
            if req.is_symlink() or not req.is_file():
                raise FileNotFoundError(f"Staged bake artifact missing: {req.name}")

        version = 1
        while True:
            version_tag = f"v{version:03d}"
            final_dir = bake_root / version_tag
            if not final_dir.exists() and not final_dir.is_symlink():
                break
            version += 1

        staging_bundle = bake_root / f".publish_{uuid.uuid4().hex}"
        try:
            staging_bundle.mkdir()
            for entry in st_dir.iterdir():
                if entry.is_symlink() or not entry.is_file():
                    continue
                if entry.name.startswith("_"):
                    continue
                shutil.copy2(entry, staging_bundle / entry.name)
            os.replace(staging_bundle, final_dir)

            if st_dir.name.startswith(".staging_"):
                shutil.rmtree(st_dir, ignore_errors=True)

            final_glb = (final_dir / "baked.glb").resolve(strict=True)
            final_meta = (final_dir / "bake.json").resolve(strict=True)
            final_qa = (final_dir / "qa.json").resolve(strict=True)
            thumb_cand = final_dir / "bake_thumb.png"
            final_thumb = thumb_cand.resolve() if thumb_cand.is_file() else None
            map_files = {}
            for key in ("normal", "ao", "curvature", "orm", "base_color"):
                cand = final_dir / f"{key}.png"
                if cand.is_file():
                    map_files[key] = cand.relative_to(ws_dir).as_posix()

            return {
                "version": version,
                "version_tag": version_tag,
                "artifact_dir": final_dir,
                "glb_path": final_glb,
                "meta_path": final_meta,
                "qa_path": final_qa,
                "thumb_path": final_thumb,
                "relative_glb_path": final_glb.relative_to(ws_dir).as_posix(),
                "relative_thumb_path": final_thumb.relative_to(ws_dir).as_posix() if final_thumb else None,
                "maps_relative": map_files,
                "filename": f"{workspace_id}_baked_{version_tag}.glb",
            }
        except Exception:
            shutil.rmtree(staging_bundle, ignore_errors=True)
            shutil.rmtree(final_dir, ignore_errors=True)
            raise

    def publish_animation_asset(
        self,
        workspace_id: str,
        clip_name: str,
        animated_glb_path: Path,
        motion_npz_path: Path,
    ) -> Dict[str, Any]:
        """Atomically publish one immutable animation version and its source NPZ."""
        self.assert_safe_id(workspace_id)
        ws_dir = self.get_workspace_dir(workspace_id)
        if not ws_dir.is_dir():
            raise FileNotFoundError("Workspace does not exist")
        safe_name = re.sub(r"[^a-zA-Z0-9_-]+", "_", Path(clip_name).stem).strip("_").lower()[:48] or "animation"
        animation_root = (ws_dir / "animation").resolve()
        if not animation_root.is_relative_to(ws_dir):
            raise ValueError("Animation directory is outside its workspace")
        animation_root.mkdir(parents=True, exist_ok=True)
        version = 1
        while True:
            folder_name = f"{safe_name}_v{version:03d}"
            final_dir = animation_root / folder_name
            if not final_dir.exists() and not final_dir.is_symlink():
                break
            version += 1
        staging_dir = animation_root / f".staging_{uuid.uuid4().hex}"
        try:
            staging_dir.mkdir()
            shutil.copy2(animated_glb_path, staging_dir / "animated.glb")
            shutil.copy2(motion_npz_path, staging_dir / "motion.npz")
            os.replace(staging_dir, final_dir)
            final_glb = final_dir / "animated.glb"
            final_npz = final_dir / "motion.npz"
            return {
                "asset_dir": final_dir,
                "relative_dir": str(final_dir.relative_to(ws_dir)),
                "mesh_path": final_glb,
                "relative_mesh_path": str(final_glb.relative_to(ws_dir)),
                "motion_path": final_npz,
                "relative_motion_path": str(final_npz.relative_to(ws_dir)),
                "version": version,
                "folder_name": folder_name,
            }
        except Exception:
            if staging_dir.exists() and not staging_dir.is_symlink():
                shutil.rmtree(staging_dir, ignore_errors=True)
            raise

    def write_manifest(self, workspace_id: str, manifest_data: Dict[str, Any]) -> Path:
        """Atomic write of unified workspace metadata.json."""
        ws_dir = self.get_workspace_dir(workspace_id)
        ws_dir.mkdir(parents=True, exist_ok=True)
        manifest_path = ws_dir / "metadata.json"
        temp_manifest = ws_dir / f".metadata_{uuid.uuid4().hex}.tmp"
        temp_manifest.write_text(json.dumps(manifest_data, indent=2), encoding="utf-8")
        temp_manifest.replace(manifest_path)
        return manifest_path

    def read_manifest(self, workspace_id: str) -> Optional[Dict[str, Any]]:
        """Read unified workspace metadata.json."""
        ws_dir = self.get_workspace_dir(workspace_id)
        try:
            manifest_path = self.resolve_workspace_path(workspace_id, "metadata.json")
        except ValueError:
            return None
        if not manifest_path.is_file():
            return None
        try:
            return json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def build_manifest_projection(self, workspace_id: str, db_manager: Any) -> Dict[str, Any]:
        """Project unified metadata.json from authoritative DB records + verified disk files."""
        ws_dir = self.get_workspace_dir(workspace_id)
        ws = db_manager.get_workspace(workspace_id)
        assets = db_manager.list_workspace_assets(workspace_id)
        now_iso = datetime.utcnow().isoformat()

        manifest_data = {
            "schema_version": "1.0",
            "workspace_id": workspace_id,
            "name": ws.name if ws else workspace_id,
            "active_mesh_asset_id": ws.active_mesh_asset_id if ws else None,
            "source_asset_id": ws.source_asset_id if ws else None,
            "status": ws.status if ws else "active",
            "created_at": ws.created_at.isoformat() if ws and ws.created_at else now_iso,
            "updated_at": ws.updated_at.isoformat() if ws and ws.updated_at else now_iso,
            "assets": [
                {
                    "asset_id": a.asset_id,
                    "operation_id": a.operation_id,
                    "asset_type": a.asset_type,
                    "source_asset_id": a.source_asset_id,
                    "motion_clip_id": a.motion_clip_id,
                    "relative_path": a.relative_path,
                    "file_type": a.file_type,
                    "original_filename": a.original_filename,
                    "byte_size": a.byte_size,
                    "sha256": a.sha256,
                    "thumbnail_path": a.thumbnail_path,
                    "is_retained": bool(a.is_retained),
                    "verified_on_disk": _workspace_asset_exists(self, workspace_id, a),
                }
                for a in assets
            ],
            "projected_at": now_iso,
        }
        self.write_manifest(workspace_id, manifest_data)
        return manifest_data

    def find_artifact_in_workspace(
        self,
        workspace_id: str,
        operation_type: str,
        extension: str,
        stems: Optional[List[str]] = None,
    ) -> Optional[Path]:
        """Dynamically find an artifact file in a workspace subdir.

        Searches for versioned output files (e.g. <workspace_id><ext>,
        <workspace_id>_v002<ext>, <workspace_id>_<op_type><ext>, etc.)
        without any hardcoded filename like "mesh.glb". Returns the best
        match (exact-stem match preferred over versioned ones).
        """
        self.assert_safe_id(workspace_id)
        self.assert_safe_id(operation_type)
        ws_dir = self.get_workspace_dir(str(workspace_id))
        subdir_name = self._TOOL_FOLDER_MAP.get(operation_type, operation_type)
        try:
            subdir = self.resolve_workspace_path(workspace_id, subdir_name, strict=True)
        except (OSError, ValueError):
            return None
        if not subdir.is_dir():
            return None

        if stems is None:
            stems = [workspace_id]
        stem_set = {s for s in stems if s}
        ext = extension if extension.startswith(".") else f".{extension}"
        ext_lower = ext.lower()

        best_match: Optional[Path] = None
        best_score = -1
        for candidate in subdir.iterdir():
            if not candidate.is_file() or candidate.is_symlink():
                continue
            try:
                candidate = candidate.resolve(strict=True)
                if not candidate.is_relative_to(ws_dir):
                    continue
            except (OSError, RuntimeError, ValueError):
                continue
            if candidate.suffix.lower() != ext_lower:
                continue
            score = 0
            for stem in stem_set:
                if candidate.stem == stem:
                    score += 2
                    break
                if candidate.stem.startswith(stem + "_"):
                    score += 1
                    break
            if score > best_score:
                best_score = score
                best_match = candidate
        return best_match

    # Formats this manager can produce on demand from any loadable mesh.
    # glTF is excluded: .gltf needs a sidecar .bin, so it cannot be one download.
    CONVERTIBLE_MESH_FORMATS = frozenset({"glb", "obj", "stl", "ply"})
    _MESH_SOURCE_EXTENSIONS = ("glb", "gltf", "fbx", "obj", "stl", "ply")
    # shortcut: the whole mesh is loaded into RAM; raise this only after adding
    # streaming/decimation, otherwise a huge asset can OOM the worker.
    MAX_CONVERT_BYTES = 256 * 1024 * 1024

    def convert_mesh_file(self, source: Path, extension: str) -> Tuple[Optional[Path], Optional[Path]]:
        """Convert ``source`` to ``extension`` in a fresh temp dir.

        Returns ``(converted_path, temp_dir)``, or ``(None, None)`` when the
        format is unsupported or the conversion fails. The caller owns
        ``temp_dir`` and must delete it after the response is sent.
        """
        fmt = (extension or "").lower().lstrip(".")
        if fmt not in self.CONVERTIBLE_MESH_FORMATS:
            return None, None
        source_bytes = source.stat().st_size
        if source_bytes > self.MAX_CONVERT_BYTES:
            logger.warning("Mesh conversion skipped, file too large: %s", source)
            return None, None
        started_at = time.time()
        logger.info(
            "Export conversion start: %s -> .%s (%d bytes)",
            source.name, fmt, source_bytes,
        )

        temp_dir: Optional[Path] = None
        try:
            import trimesh

            loaded = trimesh.load(str(source), force="scene")
            scene = loaded if isinstance(loaded, trimesh.Scene) else trimesh.Scene(loaded)
            if not len(scene.geometry):
                return None, None

            self.temp_root.mkdir(parents=True, exist_ok=True)
            temp_dir = Path(tempfile.mkdtemp(prefix="formesh3d_convert_", dir=self.temp_root))
            out_path = temp_dir / f"{source.stem}.{fmt}"

            if fmt == "glb":
                # GLB embeds buffers and textures, so the whole scene is kept.
                scene.export(str(out_path), file_type="glb")
            else:
                # OBJ/STL/PLY are geometry-only single files. Textures and
                # materials are not converted into them here.
                merged = (
                    scene.to_geometry()
                    if hasattr(scene, "to_geometry")  # trimesh >= 4.x
                    else scene.dump(concatenate=True)
                )
                if not len(merged.vertices) or not len(merged.faces):
                    raise ValueError("source mesh has no geometry")
                trimesh.Trimesh(
                    vertices=merged.vertices, faces=merged.faces, process=False
                ).export(str(out_path), file_type=fmt)

            if out_path.is_file() and out_path.stat().st_size > 0:
                logger.info(
                    "Export conversion done: %s -> %s in %.2fs (%d bytes)",
                    source.name, out_path.name, time.time() - started_at,
                    out_path.stat().st_size,
                )
                return out_path, temp_dir
            logger.warning("Mesh conversion produced no output: %s -> %s", source, fmt)
        except Exception as exc:  # noqa: BLE001 - conversion must never 500 the download
            logger.warning("Mesh conversion failed: %s -> %s: %s", source, fmt, exc)

        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)
        return None, None

    def ensure_artifact_format(self, artifact_path: Path, extension: str) -> Tuple[Path, Optional[Path]]:
        """Return ``(path, temp_dir)`` for ``artifact_path`` in ``extension``.

        The artifact itself is reused when it already has that extension.
        ``temp_dir`` is None for a reused file, so the caller only deletes a
        temp dir that this manager created.
        """
        fmt = (extension or "").lower().lstrip(".")
        if not fmt or artifact_path.suffix.lower() == f".{fmt}":
            logger.info("Export reuse: serving existing %s without conversion", artifact_path.name)
            return artifact_path, None
        converted, temp_dir = self.convert_mesh_file(artifact_path, fmt)
        if converted is None:
            raise ValueError(f"Could not convert {artifact_path.name} to {fmt.upper()}")
        return converted, temp_dir

    def find_or_convert_artifact(
        self,
        workspace_id: str,
        operation_type: str,
        extension: str,
        stems: Optional[List[str]] = None,
    ) -> Tuple[Optional[Path], Optional[Path]]:
        """Find ``extension`` in a workspace subdir, converting any mesh if absent.

        Returns ``(path, temp_dir)``; ``(None, None)`` when the format is not
        convertible and no exact file exists.
        """
        found = self.find_artifact_in_workspace(workspace_id, operation_type, extension, stems)
        if found is not None:
            logger.info(
                "Export reuse: found native .%s artifact for workspace %s: %s",
                extension.lower().lstrip("."), workspace_id, found.name,
            )
            return found, None

        fmt = extension.lower().lstrip(".")
        if fmt not in self.CONVERTIBLE_MESH_FORMATS:
            return None, None
        for source_ext in self._MESH_SOURCE_EXTENSIONS:
            if source_ext == fmt:
                continue
            source = self.find_artifact_in_workspace(workspace_id, operation_type, source_ext, stems)
            if source is not None:
                logger.info(
                    "Export format missing: workspace %s has no .%s artifact, converting %s",
                    workspace_id, fmt, source.name,
                )
                return self.convert_mesh_file(source, fmt)
        return None, None


def resolve_workspace_asset_path(
    workspace_id: str,
    relative_path: Union[str, Path],
    *,
    asset_id: Optional[str] = None,
    file_type: Optional[str] = None,
    strict: bool = True,
    storage_manager: Optional[WorkspaceStorageManager] = None,
) -> Path:
    """Resolve an asset only inside its workspace or its exact uploaded-image source directory."""
    manager = storage_manager or get_workspace_storage_manager()
    workspace_dir = manager.get_workspace_dir(workspace_id)
    raw_path = Path(relative_path)
    if not str(relative_path):
        raise ValueError("Asset path is empty")

    if raw_path.is_absolute():
        try:
            resolved = raw_path.resolve(strict=strict)
        except (OSError, RuntimeError) as exc:
            raise ValueError("Asset path cannot be resolved") from exc
        if resolved.is_relative_to(workspace_dir):
            return resolved
        if file_type == "image" and asset_id:
            manager.assert_safe_id(asset_id)
            uploads_root = manager.storage_root / "uploads"
            upload_dir = uploads_root / asset_id
            if uploads_root.is_symlink() or upload_dir.is_symlink():
                raise ValueError("Uploaded source path contains a symlink")
            try:
                upload_dir_resolved = upload_dir.resolve()
            except (OSError, RuntimeError) as exc:
                raise ValueError("Uploaded source directory cannot be resolved") from exc
            if upload_dir_resolved != upload_dir:
                raise ValueError("Uploaded source directory is not canonical")
            if resolved.is_relative_to(upload_dir):
                return resolved
        raise ValueError("Asset path is outside its workspace")

    return manager.resolve_workspace_path(workspace_id, raw_path, strict=strict)


def _workspace_asset_exists(
    manager: WorkspaceStorageManager, workspace_id: str, asset: Any
) -> bool:
    try:
        path = resolve_workspace_asset_path(
            workspace_id,
            asset.relative_path,
            asset_id=getattr(asset, "asset_id", None),
            file_type=getattr(asset, "file_type", None),
            strict=True,
            storage_manager=manager,
        )
        return path.is_file()
    except (OSError, RuntimeError, TypeError, ValueError):
        return False


_workspace_storage_instance: Optional[WorkspaceStorageManager] = None


def get_workspace_storage_manager(storage_root: Optional[Union[str, Path]] = None) -> WorkspaceStorageManager:
    """Get or create singleton instance of WorkspaceStorageManager."""
    global _workspace_storage_instance
    if _workspace_storage_instance is None or storage_root is not None:
        _workspace_storage_instance = WorkspaceStorageManager(storage_root=storage_root)
    return _workspace_storage_instance


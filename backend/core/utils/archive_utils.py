"""
Safe archive extraction utilities.

Provides validated extraction for ZIP and tar.gz archives with:
- Path traversal prevention (absolute paths, ../, alternate separators)
- Symlink/hardlink/device/FIFO rejection
- Case-folding and Unicode NFC collision detection
- Resource limits: entry count, per-entry size, total uncompressed size, path length, depth
- Streaming validation (actual size vs header size) for decompression bombs
- Descriptor-anchored tar extraction with O_NOFOLLOW (tar only)
"""

from __future__ import annotations

import io
import os
import stat
import tarfile
import unicodedata
import zipfile
from pathlib import Path
from typing import BinaryIO, Optional, Set, Tuple

# Resource limits (tunable via env if needed)
MAX_ZIP_ENTRIES = 1_000
MAX_TAR_ENTRIES = 10_000
MAX_ENTRY_UNCOMPRESSED_BYTES = 50 * 1024 * 1024      # 50 MB per member
MAX_UNCOMPRESSED_TOTAL_BYTES = 200 * 1024 * 1024     # 200 MB total
MAX_PATH_LENGTH = 255
MAX_DEPTH = 16

SUPPORTED_ZIP_COMPRESSIONS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})


class ArchiveError(Exception):
    """Raised when archive validation fails."""
    def __init__(self, code: int, message: str):
        self.code = code
        self.message = message
        super().__init__(f"[{code}] {message}")


def _normalize_name(name: str) -> str:
    """Normalize for collision detection: NFC + casefold."""
    return unicodedata.normalize("NFC", name).casefold()


def _validate_member_path(name: str, seen: Set[str]) -> None:
    """Validate a single archive member path."""
    if not name:
        raise ArchiveError(400, "Archive member has empty name")

    if len(name) > MAX_PATH_LENGTH:
        raise ArchiveError(400, f"Archive member path exceeds {MAX_PATH_LENGTH} characters")

    # Reject absolute paths, Windows drive letters, UNC, backslashes
    if (
        name.startswith("/")
        or name.startswith("\\")
        or "\\" in name
        or (len(name) >= 2 and name[1] == ":")
        or name.startswith("//")
    ):
        raise ArchiveError(400, f"Archive member has unsafe absolute/UNC path: {name}")

    # Reject traversal
    parts = name.split("/")
    if ".." in parts:
        raise ArchiveError(400, f"Archive member contains path traversal: {name}")

    depth = len([p for p in parts if p and p != "."])
    if depth > MAX_DEPTH:
        raise ArchiveError(400, f"Archive member exceeds max depth {MAX_DEPTH}: {name}")

    # Case-folding + NFC collision detection
    norm = _normalize_name(name)
    if norm in seen:
        raise ArchiveError(400, f"Archive member collides after normalization: {name}")
    seen.add(norm)


def _check_zip_info(info: zipfile.ZipInfo) -> None:
    """Validate ZipInfo metadata."""
    # Reject directories (we only extract files)
    if info.is_dir():
        raise ArchiveError(400, f"Archive member is a directory: {info.filename}")

    # Reject symlinks (Unix external_attr high bits)
    mode = (info.external_attr >> 16) & 0o170000
    if mode == 0o120000:  # S_IFLNK
        raise ArchiveError(400, f"Archive member is a symlink: {info.filename}")

    # Reject device nodes, FIFOs, sockets
    if mode in (0o060000, 0o020000, 0o010000, 0o140000):  # S_IFBLK, S_IFCHR, S_IFIFO, S_IFSOCK
        raise ArchiveError(400, f"Archive member is a special file: {info.filename}")

    # Reject encrypted entries
    if info.flag_bits & 0x1:
        raise ArchiveError(415, f"Encrypted archive entries not supported: {info.filename}")

    if info.compress_type not in SUPPORTED_ZIP_COMPRESSIONS:
        raise ArchiveError(415, f"Unsupported ZIP compression method: {info.filename}")

    if info.file_size > MAX_ENTRY_UNCOMPRESSED_BYTES:
        raise ArchiveError(413, f"Archive member exceeds max uncompressed size: {info.filename}")


def _check_tar_info(info: tarfile.TarInfo) -> None:
    """Validate TarInfo metadata."""
    if not info.isfile():
        # Reject dirs, symlinks, hardlinks, device nodes, FIFOs, sockets
        raise ArchiveError(400, f"Archive member is not a regular file: {info.name}")

    if info.size > MAX_ENTRY_UNCOMPRESSED_BYTES:
        raise ArchiveError(413, f"Archive member exceeds max uncompressed size: {info.name}")


def safe_extract_zip(
    src: bytes | BinaryIO,
    dest: str | Path,
    *,
    max_entries: int = MAX_ZIP_ENTRIES,
    max_entry_bytes: int = MAX_ENTRY_UNCOMPRESSED_BYTES,
    max_total_bytes: int = MAX_UNCOMPRESSED_TOTAL_BYTES,
    require_npy: bool = False,
) -> dict[str, bytes]:
    """
    Safely extract a ZIP archive (NPZ) to memory.

    Args:
        src: Raw bytes or file-like object containing the ZIP.
        dest: Destination directory (created if needed). Only used for atomic writes if needed.
        max_entries: Maximum number of entries allowed.
        max_entry_bytes: Maximum uncompressed size per entry.
        max_total_bytes: Maximum total uncompressed size.
        require_npy: If True, only extract .npy files and return {key: bytes}.

    Returns:
        Dict mapping member name (without .npy if require_npy) to raw bytes.

    Raises:
        ArchiveError: On any validation failure.
    """
    dest_path = Path(dest)
    dest_path.mkdir(parents=True, exist_ok=True)

    if isinstance(src, bytes):
        bio = io.BytesIO(src)
    else:
        bio = src

    if not bio.getvalue().startswith(b"PK") and hasattr(bio, "getvalue"):
        raise ArchiveError(415, "Unsupported file format: expected a ZIP archive")

    try:
        zf = zipfile.ZipFile(bio, mode="r")
    except zipfile.BadZipFile as exc:
        raise ArchiveError(400, "Invalid or corrupt ZIP archive") from exc

    parsed: dict[str, bytes] = {}
    seen: set[str] = set()
    total_uncompressed = 0

    with zf:
        infos = zf.infolist()
        if len(infos) == 0:
            raise ArchiveError(400, "ZIP archive is empty")
        if len(infos) > max_entries:
            raise ArchiveError(413, f"ZIP archive exceeds maximum entry count ({max_entries})")

        for info in infos:
            _validate_member_path(info.filename, seen)
            _check_zip_info(info)

            if require_npy and not info.filename.endswith(".npy"):
                continue

            # Stream entry in chunks to enforce actual size limits
            entry_buf = io.BytesIO()
            entry_bytes = 0
            try:
                with zf.open(info, mode="r") as member:
                    while True:
                        chunk = member.read(65536)
                        if not chunk:
                            break
                        entry_bytes += len(chunk)
                        total_uncompressed += len(chunk)
                        if entry_bytes > max_entry_bytes:
                            raise ArchiveError(413, f"Entry exceeds max uncompressed size: {info.filename}")
                        if total_uncompressed > max_total_bytes:
                            raise ArchiveError(413, "Archive exceeds total uncompressed size limit")
                        entry_buf.write(chunk)
            except ArchiveError:
                raise
            except (zipfile.BadZipFile, RuntimeError, EOFError, OSError) as exc:
                raise ArchiveError(400, f"Corrupt compressed entry: {info.filename}") from exc

            key = info.filename[:-4] if require_npy and info.filename.endswith(".npy") else info.filename
            parsed[key] = entry_buf.getvalue()

    return parsed


def safe_extract_tar(
    src: bytes | BinaryIO,
    dest: str | Path,
    *,
    max_entries: int = MAX_TAR_ENTRIES,
    max_entry_bytes: int = MAX_ENTRY_UNCOMPRESSED_BYTES,
    max_total_bytes: int = MAX_UNCOMPRESSED_TOTAL_BYTES,
) -> None:
    """
    Safely extract a tar.gz archive to disk using descriptor-anchored O_NOFOLLOW writes.

    Args:
        src: Raw bytes or file-like object containing the tar.gz.
        dest: Destination directory (must exist, will be canonicalized).
        max_entries: Maximum number of entries allowed.
        max_entry_bytes: Maximum uncompressed size per entry.
        max_total_bytes: Maximum total uncompressed size.

    Raises:
        ArchiveError: On any validation failure.
    """
    dest_path = Path(dest).resolve()
    if not dest_path.is_dir():
        raise ArchiveError(400, f"Destination is not a directory: {dest_path}")

    if isinstance(src, bytes):
        bio = io.BytesIO(src)
    else:
        bio = src

    seen: set[str] = set()
    total_uncompressed = 0
    entries_processed = 0

    try:
        with tarfile.open(fileobj=bio, mode="r:gz") as tf:
            for info in tf:
                entries_processed += 1
                if entries_processed > max_entries:
                    raise ArchiveError(413, f"Tar archive exceeds maximum entry count ({max_entries})")

                _validate_member_path(info.name, seen)
                _check_tar_info(info)

                if info.size > max_entry_bytes:
                    raise ArchiveError(413, f"Entry exceeds max uncompressed size: {info.name}")

                total_uncompressed += info.size
                if total_uncompressed > max_total_bytes:
                    raise ArchiveError(413, "Archive exceeds total uncompressed size limit")

                # Descriptor-anchored extraction with O_NOFOLLOW (like S3 archive export)
                parts = Path(info.name).parts
                if Path(info.name).is_absolute() or any(p in {"", ".", ".."} for p in parts):
                    raise ArchiveError(400, f"Invalid archive member path: {info.name}")

                # Open destination root with O_DIRECTORY | O_NOFOLLOW
                dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
                file_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                root_fd = os.open(dest_path, dir_flags)
                opened_dirs: list[int] = []
                out_fd = None

                try:
                    current_fd = root_fd
                    # Open each directory component
                    for part in parts[:-1]:
                        next_fd = os.open(part, dir_flags, dir_fd=current_fd)
                        opened_dirs.append(next_fd)
                        current_fd = next_fd

                    # Create output file with O_NOFOLLOW
                    out_fd = os.open(
                        parts[-1],
                        os.O_WRONLY | os.O_CREAT | os.O_EXCL | file_flags,
                        dir_fd=current_fd,
                        mode=0o644,
                    )

                    # Stream member content
                    member_file = tf.extractfile(info)
                    if member_file is None:
                        raise ArchiveError(400, f"Could not read member: {info.name}")

                    written = 0
                    while True:
                        chunk = member_file.read(65536)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > max_entry_bytes:
                            raise ArchiveError(413, f"Entry actual size exceeds limit: {info.name}")
                        os.write(out_fd, chunk)

                    if written != info.size:
                        raise ArchiveError(400, f"Entry size mismatch: expected {info.size}, wrote {written}")

                finally:
                    if out_fd is not None:
                        os.close(out_fd)
                    for fd in reversed(opened_dirs):
                        os.close(fd)
                    os.close(root_fd)

    except tarfile.TarError as exc:
        raise ArchiveError(400, "Invalid or corrupt tar.gz archive") from exc

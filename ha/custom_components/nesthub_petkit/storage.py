"""Validate and preserve an original MP4 in the HA media share."""

from contextlib import ExitStack, contextmanager
from datetime import date
import mmap
import os
import re
import stat
from uuid import uuid4

MEDIA_ROOT = "/media"
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
MP4_BRANDS = {b"isom", b"iso2", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"M4V ", b"dash"}


def valid_day(value):
    """Accept only a canonical ISO calendar date."""
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def valid_mp4(content):
    """Require a complete MP4 container with recognizable brands and movie data."""
    view = memoryview(content)
    position = 0
    blocks = 0
    movie = media = False
    while position + 8 <= len(view) and blocks < 4096:
        size = int.from_bytes(view[position:position + 4])
        kind = view[position + 4:position + 8]
        header = 8
        if size == 1:
            if position + 16 > len(view):
                return False
            size = int.from_bytes(view[position + 8:position + 16])
            header = 16
        elif size == 0:
            size = len(view) - position
        if size < header or position + size > len(view):
            return False
        if blocks == 0:
            start = position + header
            if kind != b"ftyp" or not 8 <= size - header <= 256 or (size - header) % 4:
                return False
            brands = {bytes(view[start:start + 4])}
            brands.update(bytes(view[offset:offset + 4]) for offset in range(start + 8, position + size, 4))
            if not brands & MP4_BRANDS:
                return False
        elif kind == b"moov":
            movie = size > header
        elif kind == b"mdat":
            media = size > header
        position += size
        blocks += 1
    return position == len(view) and movie and media


@contextmanager
def _directory(root, device_id, create):
    if not isinstance(device_id, str) or not re.fullmatch(r"[1-9][0-9]{0,17}", device_id):
        raise ValueError("Invalid target folder")
    with ExitStack() as stack:
        current = os.open(root, DIRECTORY_FLAGS)
        stack.callback(os.close, current)
        for name in ("petkit-vlog", device_id):
            if create:
                try:
                    os.mkdir(name, 0o700, dir_fd=current)
                except FileExistsError:
                    pass
            current = os.open(name, DIRECTORY_FLAGS, dir_fd=current)
            stack.callback(os.close, current)
        yield current


def _existing(directory, filename):
    try:
        info = os.stat(filename, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(info.st_mode):
        raise OSError("Destination is not a regular file")
    return True


def has_original(root, device_id, day):
    """Read only the target's existing file type, without following symlinks."""
    if not valid_day(day):
        raise ValueError("Invalid target day")
    try:
        with _directory(root, device_id, False) as directory:
            return _existing(directory, f"{day}.mp4")
    except FileNotFoundError:
        return False


def save_original(root, device_id, day, parts):
    """Commit a valid MP4 once, without cloning over an existing entry."""
    if not valid_day(day) or not parts:
        return "failed"
    filename = f"{day}.mp4"
    with _directory(root, device_id, True) as directory:
        if _existing(directory, filename):
            return "exists"
        temporary = f".import-{uuid4().hex}.part"
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        descriptor = os.open(temporary, flags, 0o600, dir_fd=directory)
        try:
            with os.fdopen(descriptor, "w+b") as writer:
                writer.writelines(parts)
                writer.flush()
                if not writer.tell():
                    return "failed"
                with mmap.mmap(writer.fileno(), 0, access=mmap.ACCESS_READ) as media:
                    if not valid_mp4(media):
                        return "failed"
                os.fsync(writer.fileno())
            try:
                os.link(temporary, filename, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
            except FileExistsError:
                return "exists" if _existing(directory, filename) else "failed"
            return "saved"
        finally:
            os.unlink(temporary, dir_fd=directory)

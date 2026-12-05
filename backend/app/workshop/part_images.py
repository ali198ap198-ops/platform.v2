"""Part images: checked, re-encoded and stored on disk.

An upload is decoded with Pillow and accepted only if it really is a JPEG,
PNG or WebP image. It is then turned upright (EXIF orientation), scaled to
at most MAX_SIDE pixels and saved again as WebP. Re-encoding drops all
metadata, such as the GPS position a phone writes into its photos, and
means the file served back is always one the server wrote itself.

Files live in STORAGE_DIR/part-images/<tenant id>/<file name>. Every
upload gets a new file name, so the database row and the file can be
changed safely in two steps (see PartsService.set_image).
"""

import io
import os
import uuid
import warnings

from pathlib import Path

from fastapi import HTTPException, status
from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.config import settings


MAX_UPLOAD_BYTES = 15 * 1024 * 1024
MAX_SIDE = 1600
# A larger image is refused before it is decoded (decompression bombs).
MAX_PIXELS = 50_000_000
ACCEPTED_FORMATS = {"JPEG", "PNG", "WEBP"}
CONTENT_TYPE = "image/webp"

NOT_AN_IMAGE = "The file is not a JPEG, PNG or WebP image"
IMAGE_TOO_LARGE = "The image is larger than 15 MB"
TOO_MANY_PIXELS = "The image has more than 50 megapixels"


def image_dir(tenant_id: uuid.UUID) -> Path:
    return settings.STORAGE_DIR / "part-images" / str(tenant_id)


def image_path(tenant_id: uuid.UUID, file_name: str) -> Path:
    return image_dir(tenant_id) / file_name


def _refuse(detail: str, code: int = status.HTTP_422_UNPROCESSABLE_CONTENT) -> HTTPException:
    return HTTPException(status_code=code, detail=detail)


def process_image(data: bytes) -> bytes:
    """The upload as an upright WebP image of at most MAX_SIDE pixels."""
    content, _ = encode_webp(data, MAX_SIDE)
    return content


def encode_webp(data: bytes, max_side: int) -> tuple[bytes, tuple[int, int]]:
    """The upload as an upright WebP image of at most `max_side` pixels,
    and its size. Refuses anything that is not a JPEG, PNG or WebP image."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise _refuse(IMAGE_TOO_LARGE, status.HTTP_413_CONTENT_TOO_LARGE)

    try:
        with warnings.catch_warnings():
            # Pillow warns, then raises, above its own pixel limit; a
            # warning is treated as a refusal too.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in ACCEPTED_FORMATS:
                    raise _refuse(NOT_AN_IMAGE)
                width, height = image.size
                if width * height > MAX_PIXELS:
                    raise _refuse(TOO_MANY_PIXELS)
                image.load()
                upright = ImageOps.exif_transpose(image)
    except HTTPException:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise _refuse(TOO_MANY_PIXELS) from error
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as error:
        raise _refuse(NOT_AN_IMAGE) from error

    upright.thumbnail((max_side, max_side))
    mode = "RGBA" if "A" in upright.getbands() or "transparency" in upright.info else "RGB"
    output = io.BytesIO()
    upright.convert(mode).save(output, format="WEBP", quality=82, method=4)
    return output.getvalue(), upright.size


def write_image(tenant_id: uuid.UUID, content: bytes) -> str:
    return write_webp(image_dir(tenant_id), content)


def write_webp(directory: Path, content: bytes) -> str:
    """Store `content` in `directory` under a new file name and return the
    name.

    Written to a temporary file and renamed, so a reader never sees a
    half-written image.
    """
    directory.mkdir(parents=True, exist_ok=True)
    file_name = f"{uuid.uuid4().hex}.webp"
    temporary = directory / f".{file_name}.partial"
    try:
        with open(temporary, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, directory / file_name)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return file_name


def delete_image(tenant_id: uuid.UUID, file_name: str | None) -> None:
    if file_name:
        image_path(tenant_id, file_name).unlink(missing_ok=True)

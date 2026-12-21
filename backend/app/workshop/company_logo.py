"""The company's logo: checked, re-encoded as PNG and kept in the database.

An upload is decoded with Pillow and accepted only if it really is a JPEG,
PNG or WebP image (part_images.encode_webp's checks). It is turned upright,
scaled to at most MAX_SIDE pixels, keeps its transparency, and is saved
again as PNG, which reportlab prints on every PDF without extra libraries.
Re-encoding drops all metadata.
"""

import io

from PIL import Image

from app.workshop import part_images

MAX_SIDE = 600
CONTENT_TYPE = "image/png"


def process_logo(data: bytes) -> bytes:
    """The upload as an upright PNG of at most MAX_SIDE pixels."""
    # The same checks as a part image (format, size, pixels), then PNG.
    webp, _ = part_images.encode_webp(data, MAX_SIDE)
    with Image.open(io.BytesIO(webp)) as image:
        image.load()
        output = io.BytesIO()
        image.save(output, format="PNG", optimize=True)
    return output.getvalue()

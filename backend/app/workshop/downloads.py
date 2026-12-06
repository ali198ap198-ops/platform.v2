"""File downloads: PDFs, CSV and Excel files."""

from urllib.parse import quote

from fastapi import Response

from app.workshop.reports import file_name


def attachment(content: bytes, media_type: str, name: str) -> Response:
    """The file as a download named `name` (an ASCII fallback and the
    UTF-8 name). Not cached: the files hold customer and price data."""
    stem, dot, extension = name.rpartition(".")
    ascii_name = f"{file_name(stem).encode('ascii', 'replace').decode().replace('?', '-')}{dot}{extension}"
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "no-store",
        },
    )

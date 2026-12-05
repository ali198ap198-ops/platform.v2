"""The single definition of what a valid article number is.

Rule for every number stored in part_numbers (and therefore parts):

1. Leading and trailing whitespace is trimmed on input, using Python's
   definition of whitespace (str.strip()), which includes U+00A0 and the
   other Unicode spaces. PostgreSQL's btrim() only trims U+0020.
2. After trimming the number must not be empty.
3. It must not contain any FORBIDDEN character anywhere: control characters
   (Cc, e.g. tab and line breaks), invisible format characters (Cf, e.g.
   zero-width space U+200B, soft hyphen U+00AD, BOM U+FEFF), and every
   space or separator (Zs/Zl/Zp) except the ordinary space U+0020.
   Internal U+0020 spaces and hyphens are kept.

Because every character Python treats as whitespace, apart from U+0020,
is FORBIDDEN, a valid number never starts or ends with anything btrim()
would leave behind: Python's strip() and PostgreSQL's btrim() agree on
every valid number. Comparison is upper(btrim(number)), computed only by
PostgreSQL (part_numbers.normalized_number), never by Python.

FORBIDDEN_RANGES is a frozen literal (generated from Unicode 16.0.0) so the
API validator, the database CHECK constraint and the migration use exactly
the same set regardless of the Python or PostgreSQL Unicode version. The
migration a7c3e5f1b2d4 contains a copy; a test asserts they are identical.
"""

import re


FORBIDDEN_RANGES: tuple[tuple[int, int], ...] = (
    (0x0000, 0x001F),
    (0x007F, 0x00A0),
    (0x00AD, 0x00AD),
    (0x0600, 0x0605),
    (0x061C, 0x061C),
    (0x06DD, 0x06DD),
    (0x070F, 0x070F),
    (0x0890, 0x0891),
    (0x08E2, 0x08E2),
    (0x1680, 0x1680),
    (0x180E, 0x180E),
    (0x2000, 0x200F),
    (0x2028, 0x202F),
    (0x205F, 0x2064),
    (0x2066, 0x206F),
    (0x3000, 0x3000),
    (0xFEFF, 0xFEFF),
    (0xFFF9, 0xFFFB),
    (0x110BD, 0x110BD),
    (0x110CD, 0x110CD),
    (0x13430, 0x1343F),
    (0x1BCA0, 0x1BCA3),
    (0x1D173, 0x1D17A),
    (0xE0001, 0xE0001),
    (0xE0020, 0xE007F),
)


def _python_char(code_point: int) -> str:
    return re.escape(chr(code_point))


def _postgres_char(code_point: int) -> str:
    # PostgreSQL ARE escapes. NUL cannot occur in PostgreSQL text, and
    # \u0000 is not accepted in a regex, so the range starts at U+0001.
    code_point = max(code_point, 0x0001)
    if code_point > 0xFFFF:
        return f"\\U{code_point:08X}"
    return f"\\u{code_point:04X}"


def _character_class(render) -> str:
    parts = []
    for first, last in FORBIDDEN_RANGES:
        parts.append(
            render(first) if first == last
            else f"{render(first)}-{render(last)}"
        )
    return "[" + "".join(parts) + "]"


FORBIDDEN_PATTERN = re.compile(_character_class(_python_char))

# For use as: number !~ '<FORBIDDEN_POSTGRES_CLASS>'
FORBIDDEN_POSTGRES_CLASS = _character_class(_postgres_char)


def find_forbidden_character(value: str) -> str | None:
    match = FORBIDDEN_PATTERN.search(value)
    return match.group(0) if match else None

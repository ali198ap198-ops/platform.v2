"""Rules for the barcodes of a part, per symbology.

Fixed-length retail codes (EAN-13, EAN-8, UPC-A) carry a check digit, so a
mistyped code is caught before it is saved. Code 39 has a restricted
character set. The other symbologies (Code 128, QR, Data Matrix) can hold
any text and follow the article number character rule only.
"""

import re


_DIGITS = re.compile(r"[0-9]+")
_CODE39 = re.compile(r"[0-9A-Z \-.$/+%]+")

_LENGTHS = {"ean13": 13, "ean8": 8, "upca": 12}

_NAMES = {"ean13": "EAN-13", "ean8": "EAN-8", "upca": "UPC-A"}


def gtin_check_digit(body: str) -> int:
    """The GS1 check digit for the digits before it.

    From the right, digits are weighted 3, 1, 3, 1, ...; the check digit
    brings the weighted sum up to a multiple of ten.
    """
    total = sum(
        int(digit) * (3 if position % 2 == 0 else 1)
        for position, digit in enumerate(reversed(body))
    )
    return (10 - total % 10) % 10


def barcode_problem(symbology: str, code: str) -> str | None:
    """Why `code` is not a valid barcode of `symbology`, or None."""
    if symbology in _LENGTHS:
        length = _LENGTHS[symbology]
        name = _NAMES[symbology]
        if not _DIGITS.fullmatch(code) or len(code) != length:
            return f"{name} codes have exactly {length} digits"
        if gtin_check_digit(code[:-1]) != int(code[-1]):
            return f"The check digit of the {name} code is wrong"
        return None

    if symbology == "code39" and not _CODE39.fullmatch(code):
        return (
            "Code 39 codes have only digits, capital letters, spaces "
            "and - . $ / + %"
        )

    return None

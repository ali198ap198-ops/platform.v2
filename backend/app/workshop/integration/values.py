"""Values in the ERP's files: read from text and written as text, with the
company's decimal separator and date format."""

from datetime import date
from decimal import Decimal, InvalidOperation

from pydantic import EmailStr, TypeAdapter, ValidationError

from app.workshop.integration.fields import Field
from app.workshop.integration.settings import DATE_FORMATS, IntegrationConfig


MAX_MONEY = Decimal("99999999.99")
_EMAIL = TypeAdapter(EmailStr)
# Spaces people and programs put between thousands.
_GROUPING = (" ", " ", " ", "'")


class ValueProblem(Exception):
    """A value that cannot be read; `code` says why (see the API docs)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _decimal(text: str, separator: str) -> Decimal:
    cleaned = text
    for space in _GROUPING:
        cleaned = cleaned.replace(space, "")
    if separator == ",":
        # "1.234,50" and "1 234,50"; a lone point is not a decimal point here.
        if "." in cleaned and "," not in cleaned:
            raise ValueProblem("invalid_number")
        cleaned = cleaned.replace(".", "").replace(",", ".")
    elif "," in cleaned:
        if "." not in cleaned:
            raise ValueProblem("invalid_number")
        cleaned = cleaned.replace(",", "")
    if cleaned.startswith("+"):
        cleaned = cleaned[1:]
    try:
        number = Decimal(cleaned)
    except InvalidOperation as error:
        raise ValueProblem("invalid_number") from error
    if not number.is_finite():
        raise ValueProblem("invalid_number")
    return number


def _places(number: Decimal, places: int) -> Decimal:
    """The number with at most `places` decimals; trailing zeros are fine
    (12,5000 is 12,50), other decimals are refused, never rounded."""
    normalized = number.normalize()
    exponent = normalized.as_tuple().exponent
    if isinstance(exponent, int) and exponent < -places:
        raise ValueProblem("too_many_decimals")
    return number.quantize(Decimal(1).scaleb(-places))


def read(field: Field, text: str, config: IntegrationConfig):
    """The field's value from the text of a cell or element (never empty)."""
    if field.kind in ("text", "email"):
        if field.max_length is not None and len(text) > field.max_length:
            raise ValueProblem("too_long")
        if field.kind == "email":
            try:
                return str(_EMAIL.validate_python(text))
            except ValidationError as error:
                raise ValueProblem("invalid_email") from error
        return text
    number = _decimal(text, config.decimal_separator)
    if field.kind == "quantity":
        # A stock balance: may be below zero in the ERP too; at most the
        # three decimals Fältkoll keeps.
        if abs(number) > Decimal("999999999.999"):
            raise ValueProblem("too_large")
        return _places(number, 3)
    if number < 0:
        raise ValueProblem("negative")
    if field.kind == "money":
        if number > MAX_MONEY:
            raise ValueProblem("too_large")
        return _places(number, 2)
    if field.kind == "percent":
        if number > 100:
            raise ValueProblem("over_100_percent")
        return _places(number, 2)
    raise ValueError(f"{field.kind} fields are not read from files")


def write(field: Field, value, config: IntegrationConfig) -> str:
    """The value as text in the file; None is an empty cell."""
    if value is None:
        return ""
    if field.kind == "date":
        return value.strftime(DATE_FORMATS[config.date_format]) if isinstance(value, date) else str(value)
    if field.kind in ("money", "percent"):
        text = f"{Decimal(value).quantize(Decimal('0.01')):f}"
    elif field.kind == "quantity":
        number = Decimal(value)
        text = f"{number.quantize(Decimal(1)) if number == number.to_integral_value() else number.normalize():f}"
    else:
        return str(value)
    return text.replace(".", ",") if config.decimal_separator == "," else text

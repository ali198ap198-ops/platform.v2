"""What the assistant's tools return: facts computed in Python and the
objects they come from.

The language model never computes: every number, sum, balance and amount
is in a Fact, formatted here. The model may only interpret, prioritise and
explain them. Every object a fact is about is a Source, which the app shows
as a link.
"""

import re
import uuid

from dataclasses import dataclass, field
from decimal import Decimal

from app.security.permissions import Permission, has_permission

# What a source can be; the app turns each into a link.
SOURCE_KINDS = ("work_order", "part", "stock_count", "reconciliation", "machine", "customer", "document")


def route(kind: str, object_id: uuid.UUID, role: str) -> str | None:
    """Where the object opens in the app for `role`; None when the role
    has no page for it (the app then shows the label as text)."""
    in_field = has_permission(role, Permission.WORK_ON_JOBS) and not has_permission(
        role, Permission.MANAGE_WORK_ORDERS)
    if kind == "work_order":
        return f"/jobb/{object_id}" if in_field else f"/arbetsordrar/{object_id}"
    if kind == "part":
        return f"/lager/artiklar?artikel={object_id}"
    if kind == "stock_count":
        return f"/lager/inventering?inventering={object_id}"
    if kind == "reconciliation":
        return "/lager/avstamning"
    if kind in ("machine", "customer"):
        return None if in_field else "/kunder"
    if kind == "document":
        return "/dokumentation" if has_permission(role, Permission.MANAGE_KNOWLEDGE) else None
    return None


@dataclass(frozen=True)
class Source:
    kind: str
    id: uuid.UUID
    label: str

    def as_dict(self, role: str) -> dict:
        return {"kind": self.kind, "id": str(self.id), "label": self.label,
                "route": route(self.kind, self.id, role)}


@dataclass
class ToolResult:
    """One tool's answer: a heading, facts as short lines, and sources."""

    tool: str
    title: str
    facts: list[str] = field(default_factory=list)
    sources: list[Source] = field(default_factory=list)

    def add(self, fact: str, *sources: Source) -> None:
        self.facts.append(fact)
        for source in sources:
            if source not in self.sources:
                self.sources.append(source)

    def as_dict(self, role: str) -> dict:
        return {
            "tool": self.tool,
            "title": self.title,
            "facts": self.facts,
            "sources": [source.as_dict(role) for source in self.sources],
        }

    def as_text(self) -> str:
        lines = [f"## {self.title}"] + [f"- {fact}" for fact in self.facts]
        return "\n".join(lines)


def kronor(value: Decimal) -> str:
    """12450.5 -> "12 450,50 kr", as on an invoice."""
    whole, cents = f"{Decimal(value).quantize(Decimal('0.01')):.2f}".split(".")
    sign = "-" if whole.startswith("-") else ""
    digits = whole.lstrip("-")
    grouped = re.sub(r"(?<=\d)(?=(\d{3})+$)", " ", digits)
    return f"{sign}{grouped},{cents} kr"


def number(value: Decimal) -> str:
    """2.500 -> "2,5", 3.000 -> "3"."""
    text = f"{Decimal(value).normalize():f}"
    return text.replace(".", ",")


def person(email: str | None) -> str:
    """anna.berg@x.se -> "Anna Berg", like the app's personName()."""
    if not email:
        return "Ingen"
    words = [word for word in re.split(r"[._-]+", email.split("@")[0]) if word]
    if not words or not all(word.isalpha() for word in words):
        return email
    return " ".join(word.capitalize() for word in words)

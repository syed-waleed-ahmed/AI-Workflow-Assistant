"""Characters that no text field should hold."""

from __future__ import annotations

import unicodedata


def without_control_characters(text: str, *, keep: str = "\t\n\r") -> str:
    """Remove control characters. PostgreSQL refuses a NUL, and none of the others can be seen."""
    if text.isprintable():
        return text
    return "".join(ch for ch in text if ch in keep or unicodedata.category(ch) not in ("Cc", "Cs"))

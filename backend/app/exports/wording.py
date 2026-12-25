"""Sentences that the Markdown and the PDF export have in common."""

from __future__ import annotations

from app.schemas.report import Verification


def figures_checked(verification: Verification) -> str:
    count = verification.numbers_checked
    subject = "1 figure was" if count == 1 else f"{count} figures were"
    return f"{subject} checked against computed results."

"""Sentences that the export formats have in common."""

from __future__ import annotations

import re

from app.schemas.report import FigureCheck, ReportSetup, Verification

_SECTIONS = {
    "title": "title",
    "executive_summary": "summary",
    "key_metrics": "key metric",
    "findings": "finding",
    "anomalies": "anomaly",
    "data_quality": "data quality note",
}


def _figures(count: int) -> str:
    return "1 figure" if count == 1 else f"{count} figures"


def figures_checked(verification: Verification) -> str:
    """What the comparison of the figures found, in one or two sentences."""
    count, wrong = verification.numbers_checked, len(verification.unverified_numbers)
    if not verification.figures:
        # Before version 1.3 a figure passed when any computed value of the analysis was equal to it.
        found = f"{_figures(count)} compared with the computed values, without checking what each one refers to."
        return f"{found} {wrong} matched none of them." if wrong else found
    wrong = sum(figure.result == "mismatch" for figure in verification.figures)
    unchecked = sum(figure.result == "not_checked" for figure in verification.figures)
    if count == 0:
        text = "No figure could be compared with the computed results."
    elif wrong:
        text = f"{wrong} of {_figures(count)} {'does' if wrong == 1 else 'do'} not agree with the computed results."
    else:
        text = f"{_figures(count)} {'agrees' if count == 1 else 'agree'} with the computed results."
    if unchecked:
        text += f" {_figures(unchecked)} {'was' if unchecked == 1 else 'were'} not checked."
    return text


def place_name(place: str) -> str:
    """ "finding 1" for `findings[0].detail`."""
    match = re.match(r"(\w+)(?:\[(\d+)\])?", place)
    if match is None:
        return place
    name = _SECTIONS.get(match.group(1), match.group(1))
    return f"{name} {int(match.group(2)) + 1}" if match.group(2) else name


def disagreements(verification: Verification) -> list[str]:
    """One line for every figure that does not agree with its result."""
    wrong: list[FigureCheck] = [figure for figure in verification.figures if figure.result == "mismatch"]
    if not wrong and verification.unverified_numbers:
        return [f"Not matched: {', '.join(verification.unverified_numbers)}"]
    return [f"{figure.text} in {place_name(figure.place)}: {figure.reason}" for figure in wrong]


def setup_limits(setup: ReportSetup) -> str:
    """The tools and limits a set-up gave the analyst, as one sentence, or nothing when it gave none."""
    parts = []
    if setup.tools is not None:
        parts.append(f"only these tools: {', '.join(setup.tools)}")
    if setup.max_rounds is not None:
        rounds = "1 round" if setup.max_rounds == 1 else f"{setup.max_rounds} rounds"
        parts.append(f"at most {rounds} of computations")
    if setup.max_tool_calls is not None:
        calls = "1 computation" if setup.max_tool_calls == 1 else f"{setup.max_tool_calls} computations"
        parts.append(f"at most {calls}")
    return f"The analyst was allowed {'; '.join(parts)}." if parts else ""

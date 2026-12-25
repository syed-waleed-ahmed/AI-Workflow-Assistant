"""Translate the names in a tool call back into those of the file.

Prompts show long or odd column names and values shortened and cleaned (see
`evidence.column_labels`), and the model can only repeat what it saw. A real name always means
itself.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

import pandas as pd

from app.agents.evidence import column_labels, sanitize_text
from app.agents.toolkit import ParsedCall
from app.utils.dataframe_utils import text_values

# Arguments that name columns; every field ending in "_column" does too.
_COLUMN_FIELDS = {"column", "columns", "rows", "value", "group_by", "sort_by"}
# Arguments that name a value, with the argument that names its column.
_VALUE_FIELDS = {"group_a": "group_column", "group_b": "group_column", "success_value": "numerator_column"}
_BACKTICKED = re.compile(r"`([^`]+)`")
# Only a value with one of these can be a changed copy of what the file holds.
_CHANGED_VALUE = re.compile(r"…|\.\.\.$|[‹›' ]")


def _original_value(value: Any, known: list[str] | None) -> Any:
    """The value of the file behind a value the model was shown shortened or cleaned."""
    if known is None or not isinstance(value, str) or not _CHANGED_VALUE.search(value):
        return value
    wanted = value.strip().casefold()
    if any(item.casefold() == wanted for item in known):
        return value
    start = re.sub(r"(…|\.\.\.)$", "", wanted)
    matches = []
    for item in known:
        shown = sanitize_text(item, len(item) + 1).casefold()
        if shown == wanted or (start and start != wanted and shown.startswith(start.rstrip())):
            matches.append(item)
    return matches[0] if len(matches) == 1 else value


def _original_sort_column(
    sort_by: str, metrics: list[dict[str, Any]], group_by: list[str], original: Callable[[Any], Any]
) -> str:
    """`aggregate` sorts by one of its own output columns, whose names contain the column's."""
    columns = [(metric["agg"], metric["column"]) for metric in metrics]
    columns += [("share_pct", column) for agg, column in columns if agg == "sum"]
    outputs = {f"{prefix}_{column}": f"{prefix}_{original(column)}" for prefix, column in columns}
    result_names = [*group_by, "rows", *dict.fromkeys(outputs.values())]
    if sort_by in result_names:
        return sort_by
    return {**dict(zip(column_labels(result_names), result_names, strict=True)), **outputs}.get(sort_by, sort_by)


def resolve_names(call: ParsedCall, df: pd.DataFrame) -> ParsedCall:
    """Replace the names the model was shown by the names in the file."""
    names = [str(name) for name in df.columns]
    data = call.args.model_dump()
    derived = data.get("derived") or []
    metrics = data.get("metrics") or []
    real = {*names, *(item["name"].strip() for item in derived)}
    shown = dict(zip(column_labels(names), names, strict=True))

    def _original(name: Any) -> Any:
        return name if not isinstance(name, str) or name in real else shown.get(name.strip(), name)

    for field, value in data.items():
        if field in _COLUMN_FIELDS or field.endswith("_column"):
            data[field] = [_original(item) for item in value] if isinstance(value, list) else _original(value)
    for item in derived:
        item["expression"] = _BACKTICKED.sub(lambda match: f"`{_original(match.group(1))}`", item["expression"])
    for item in data.get("filters") or []:
        item["column"] = _original(item["column"])
        if item["op"] in ("eq", "ne", "in", "not_in"):
            known = text_values(df, item["column"])
            value = item["value"]
            item["value"] = (
                [_original_value(part, known) for part in value]
                if isinstance(value, list)
                else _original_value(value, known)
            )
    for field, column_field in _VALUE_FIELDS.items():
        if data.get(field) is not None:
            data[field] = _original_value(data[field], text_values(df, data[column_field]))
    if metrics and data.get("sort_by"):
        data["sort_by"] = _original_sort_column(data["sort_by"], metrics, data.get("group_by") or [], _original)
    for metric in metrics:
        metric["column"] = _original(metric["column"])
    return ParsedCall(name=call.name, args=type(call.args).model_validate(data))

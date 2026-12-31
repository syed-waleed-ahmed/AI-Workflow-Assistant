"""What a step hands on, and how later steps read it.

A value is read by a path and in no other way: `step.values.NAME`, or `step.table[ROW].COLUMN` with
`first`, `last` or a row number counted from 1. There are no operators, functions, filters or
attributes. Everything after `values.` or `].` is the name as it is, because column names may
contain dots, spaces and brackets, and it is only ever used as a dictionary key or compared with
the names of the columns.

Of a long table only the first rows are stored, and its last row where the whole table was at hand.
`last` then reads that row. A row between the stored ones is refused, never guessed.

In a message, `{{ path }}` is replaced by the value. Values come from uploaded files, web addresses,
databases and the model, so they are not trusted:

- A filled-in value is never read again, so `{{ … }}` inside data stays text.
- Line breaks and other spacing become single spaces. Otherwise a cell could add lines that look
  like part of the message, or headers to the subject of an email.
- Control characters and marks that reverse the direction of text are removed: they can make a
  message look different from what it says.
- Text is cut after 2,000 characters.
- For Slack, `&`, `<` and `>` are escaped, as Slack asks. They start everything that has an effect
  there: `<!channel>`, `<@user>` and links whose text hides the address. `*` and `_` only change how
  the value looks, so they stay, and `SKU_12_A` stays readable.
- The message around the values belongs to the author and is not changed.

A web address in the data stays visible as the address it is; many programs make it a link. The
rules are for plain text and Slack only: a message shown as HTML needs HTML escaping as well.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import Literal, NamedTuple

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.report import ReportContent
from app.tools.types import Scalar, Table
from app.utils.dataframe_utils import plain_number
from app.utils.plain_text import without_control_characters
from app.workflows.definition import STEP_ID, Branch, StepType
from app.workflows.errors import StepError

Markup = Literal["plain", "slack"]

MAX_PATH_CHARS = 300
MAX_VALUE_CHARS = 2000
MAX_FILLED_CHARS = 20_000
NO_VALUE = "no value"

_PATH = re.compile(
    rf"(?P<step>{STEP_ID})\.(?:values\.(?P<value>\S.*)|table\[(?P<row>first|last|[0-9]{{1,6}})\]\.(?P<column>\S.*))"
)
_DIRECTION_MARKS = re.compile("[\u202a-\u202e\u2066-\u2069]")
_SLACK_ESCAPES = {"&": "&amp;", "<": "&lt;", ">": "&gt;"}

# Steps whose whole table later steps can work on. The table of a compute step is a summary cut to
# the rows worth showing: used as data, it would leave rows out without a word.
DATA_STEPS: frozenset[StepType] = frozenset({"get_data", "transform"})
# Steps whose output has a table to read cells from.
TABLE_STEPS: frozenset[StepType] = DATA_STEPS | {"compute"}

FIGURE_VALUES = ("figures_checked", "figures_not_checked", "figures_mismatch")
# The names in `values` per type of step, which validation compares paths with. Every runner hands on
# exactly these. The values of a compute step depend on the tool and are known after it has run.
STEP_VALUES: dict[StepType, tuple[str, ...] | None] = {
    "get_data": ("rows", "columns"),
    "transform": ("rows", "columns"),
    "compute": None,
    "analyse": ("title", "summary", *FIGURE_VALUES),
    "condition": ("result",),
    "approval": ("decided_by", "comment"),
    "deliver": (),
}


class PathError(StepError):
    """A path or a text with paths that cannot be read, or that leads to nothing."""


class References(BaseModel):
    """What the step made or used. `dataset_id` is the whole table that later steps work on.

    Not readable by a path: ids mean nothing in a message.
    """

    model_config = ConfigDict(extra="forbid")

    dataset_id: uuid.UUID | None = None
    analysis_id: uuid.UUID | None = None
    report_id: uuid.UUID | None = None


class StepOutput(BaseModel):
    """The result of a step, small enough to store with it as JSON."""

    model_config = ConfigDict(extra="forbid")

    summary: str = Field(default="", description="One or two sentences for the page of the run.")
    values: dict[str, Scalar] = Field(default_factory=dict)
    table: Table | None = Field(default=None, description="The first rows only.")
    branch: Branch | None = Field(default=None, description="The outcome of a condition.")
    references: References = Field(default_factory=References)
    notes: list[str] = Field(default_factory=list)
    message: str | None = Field(default=None, description="The text that an approval asks or a delivery sends.")


@dataclass(frozen=True)
class ValuePath:
    """`name` is the name of a value, or of a column when `row` is set."""

    step: str
    name: str
    row: int | Literal["first", "last"] | None = None

    def __str__(self) -> str:
        return f"{self.step}.values.{self.name}" if self.row is None else f"{self.step}.table[{self.row}].{self.name}"


def _quoted(text: str, limit: int = 80) -> str:
    short = " ".join(without_control_characters(text).split())
    return f"'{short if len(short) <= limit else short[: limit - 1] + '…'}'"


def parse_path(text: str) -> ValuePath:
    text = text.strip()
    match = _PATH.fullmatch(text) if len(text) <= MAX_PATH_CHARS else None
    if match is None:
        raise PathError(
            f"{_quoted(text)} is not a value of a step. Write it like 'step.values.total' or 'step.table[last].revenue'."
        )
    row = match["row"]
    if row is None:
        return ValuePath(step=match["step"], name=match["value"])
    position: int | Literal["first", "last"] = "first" if row == "first" else "last" if row == "last" else int(row)
    if position == 0:
        raise PathError(f"{_quoted(text)}: rows are counted from 1.")
    return ValuePath(step=match["step"], name=match["column"], row=position)


def _known(names: list[str]) -> str:
    listed = ", ".join(_quoted(name, 60) for name in names[:12])
    return f"It has {listed}{' and more' if len(names) > 12 else ''}." if names else "It has none."


def _cell(table: Table, path: ValuePath) -> Scalar:
    if path.name not in table.columns:
        raise PathError(f"The table of step '{path.step}' has no column {_quoted(path.name)}. {_known(table.columns)}")
    if not table.rows:
        raise PathError(f"The table of step '{path.step}' has no rows, so there is no value for {_quoted(str(path))}.")
    kept = len(table.rows)
    number = path.row if isinstance(path.row, int) else 1 if path.row == "first" else table.total_rows
    if number > table.total_rows:
        raise PathError(f"The table of step '{path.step}' ends at row {table.total_rows}, so it has no row {number}.")
    if number == table.total_rows and number > kept and table.last_row is not None:
        return table.last_row[table.columns.index(path.name)]
    if number > kept:
        # The last row kept is not the last row of the table: a cut-off list would give a wrong value.
        raise PathError(
            f"Only the first {kept} of {table.total_rows} rows of step '{path.step}' can be read, "
            f"so there is no value for {_quoted(str(path))}."
        )
    return table.rows[number - 1][table.columns.index(path.name)]


def look_up(path: ValuePath | str, outputs: Mapping[str, StepOutput]) -> Scalar:
    """The value that a path names in the outputs of the steps, by their ids."""
    path = parse_path(path) if isinstance(path, str) else path
    output = outputs.get(path.step)
    if output is None:
        raise PathError(f"Step '{path.step}' has no result, so there is no value for {_quoted(str(path))}.")
    if path.row is None:
        if path.name not in output.values:
            raise PathError(f"Step '{path.step}' has no value {_quoted(path.name)}. {_known(list(output.values))}")
        return output.values[path.name]
    if output.table is None:
        raise PathError(f"Step '{path.step}' has no table, so there is no value for {_quoted(str(path))}.")
    return _cell(output.table, path)


# ---------------------------------------------------------------- texts


class _Placeholder(NamedTuple):
    path: str | None  # None when the braces are not closed


def _pieces(text: str) -> Iterator[str | _Placeholder]:
    """The text in order: plain parts and placeholders."""
    position = 0
    while (start := text.find("{{", position)) != -1:
        yield text[position:start]
        end = text.find("}}", start + 2)
        inside = text[start + 2 : end]
        if end == -1 or "{{" in inside:
            yield _Placeholder(None)
            position = start + 2
        else:
            yield _Placeholder(inside)
            position = end + 2
    yield text[position:]


class Placeholders(NamedTuple):
    paths: list[str]
    unclosed: bool


def placeholders(text: str) -> Placeholders:
    """The paths in a text, as they are written, and whether a `{{` is left open."""
    found = [piece.path for piece in _pieces(text) if isinstance(piece, _Placeholder)]
    return Placeholders(paths=[path for path in found if path is not None], unclosed=None in found)


def format_value(value: Scalar) -> str:
    """The value as a reader wants to see it: 680,610.51 for 680610.5138.

    A whole number of four digits has no separator, because it may be a year.
    """
    if value is None:
        return NO_VALUE
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, str):
        return value
    if float(value).is_integer():
        return f"{value:.0f}" if abs(value) < 10_000 else f"{value:,.0f}"
    if abs(value) >= 1:
        return f"{value:,.2f}"
    return plain_number(float(f"{value:.4g}"))


def neutralise(text: str, markup: Markup = "plain") -> str:
    """Make text from data harmless in a message. The start of this module gives the reasons."""
    text = without_control_characters(" ".join(text.split()))
    text = _DIRECTION_MARKS.sub("", text)
    if len(text) > MAX_VALUE_CHARS:
        text = text[: MAX_VALUE_CHARS - 1] + "…"
    # Last, so that nothing cuts an escaped character in half.
    return "".join(_SLACK_ESCAPES.get(ch, ch) for ch in text) if markup == "slack" else text


def fill_text(text: str, outputs: Mapping[str, StepOutput], markup: Markup = "plain") -> str:
    """Replace every `{{ path }}` by its value. A message with a gap is never returned: it raises instead."""
    parts: list[str] = []
    for piece in _pieces(text):
        if isinstance(piece, str):
            parts.append(piece)
        elif piece.path is None:
            raise PathError("A '{{' in the message is not closed with '}}'.")
        else:
            parts.append(neutralise(format_value(look_up(piece.path, outputs)), markup))
    filled = "".join(parts)
    if len(filled) > MAX_FILLED_CHARS:
        raise PathError(f"The message is longer than {MAX_FILLED_CHARS:,} characters with its values filled in.")
    return filled


def report_values(report: ReportContent) -> dict[str, Scalar]:
    """The values of an analyse step. Its figures include the key metrics."""
    results = [figure.result for figure in report.verification.figures]
    counts = (results.count("checked"), results.count("not_checked"), results.count("mismatch"))
    return {
        "title": report.title,
        "summary": report.executive_summary,
        **dict(zip(FIGURE_VALUES, counts, strict=True)),
    }

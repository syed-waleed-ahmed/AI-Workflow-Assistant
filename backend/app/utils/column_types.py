"""Types for text columns: numbers and dates in the notations people really use.

"12,50" is twelve and a half in Italy and "1.250" is one thousand two hundred and fifty, while
"05/03/2026" is a day in March there and a day in May in the United States. One cell often cannot
settle which is meant, so the notation is decided for a whole column from the cells that can
("13/03/2026" has no other reading), then from the other columns of the file, and only then by a
convention. Every choice that is not obvious is written down in a note for the user, and a column
that contradicts itself is left as text instead of being guessed.
"""

from __future__ import annotations

import warnings
from collections.abc import Hashable, Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal

import numpy as np
import pandas as pd

from app.utils.dataframe_utils import is_text

DecimalMark = Literal[".", ","]
DateOrder = Literal["day", "month"]

# A column is converted when this share of its values fits; the rest are left empty and counted.
MIN_SHARE = 0.95

# Spaces include the no-break kinds that spreadsheets put between thousands.
_SYMBOLS = r"[$€£¥₹\s\u00a0\u2007\u2009\u202f]"
# A number that fits only one of these shows which notation its column uses. "1,250" fits both.
_WRITTEN_WITH: dict[DecimalMark, str] = {
    # Groups of two digits after the first are Indian: 12,50,000.
    ".": r"\(?-?(?:[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}|\d+)(?:\.\d*)?%?\)?",
    ",": r"\(?-?(?:[1-9]\d{0,2}(?:\.\d{3})+|\d+)(?:,\d*)?%?\)?",
}
_TIME = r"\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s?[AaPp][Mm])?"
_DAY_AND_MONTH = rf"(\d{{1,2}})([/.-])(\d{{1,2}})([/.-])(\d{{4}}|\d{{2}})(?:[ T]+({_TIME}))?"
_STARTS_WITH_DAY_AND_MONTH = r"\d{1,2}[/.-]\d{1,2}[/.-]\d{2}"
# How Excel shows a month: "Jan-23". The day comes first in its other short form, "23-Jan".
_MONTH_AND_YEAR = (
    r"(?i:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t(?:ember)?)?|oct(?:ober)?|(?:nov|dec)(?:ember)?))(?:-|\s?['\u2019])(\d{2})"
)


def _settle(votes: Mapping[Any, int]) -> tuple[Any, bool]:
    """The reading most cells ask for, and whether too many ask for the other one."""
    winner = max(votes, key=lambda reading: votes[reading])
    if not votes[winner]:
        return None, False
    return winner, votes[winner] / sum(votes.values()) < MIN_SHARE


def _only(values: Iterable[Any]) -> Any:
    found = {value for value in values if value is not None}
    return found.pop() if len(found) == 1 else None


def _split(series: pd.Series, kinds: tuple[type, ...]) -> tuple[pd.Series, pd.Series]:
    """The text cells of a column, and the cells a workbook already stores as one of `kinds`."""
    values = series.dropna()
    stored = pd.Series(False, index=values.index)
    if values.dtype == object:
        stored = values.map(lambda value: isinstance(value, kinds) and not isinstance(value, bool)).astype(bool)
    return values[~stored].astype("string").str.strip(), values[stored]


# ---------------------------------------------------------------- numbers


@dataclass
class _NumberColumn:
    """A column whose cells all look like numbers, before its notation is known."""

    texts: pd.Series
    stored: pd.Series
    fits: dict[DecimalMark, pd.Series]

    @classmethod
    def read(cls, series: pd.Series) -> _NumberColumn | None:
        texts, stored = _split(series, (int, float, np.number))
        texts = texts.str.replace(_SYMBOLS, "", regex=True)
        texts = texts[texts != ""]
        fits = {mark: texts.str.fullmatch(pattern).astype(bool) for mark, pattern in _WRITTEN_WITH.items()}
        fitting = int((fits["."] | fits[","]).sum())
        if not fitting or fitting + len(stored) < MIN_SHARE * (len(texts) + len(stored)):
            return None
        return cls(texts, stored, fits)

    @property
    def votes(self) -> dict[DecimalMark, int]:
        point, comma = self.fits["."], self.fits[","]
        return {".": int((point & ~comma).sum()), ",": int((comma & ~point).sum())}

    def example(self, mark: DecimalMark) -> str | None:
        """A cell that shows the notation: one with a separator in it."""
        shown = self.texts[self.fits[mark] & self.texts.str.contains(r"[.,]")]
        return None if shown.empty else str(shown.iloc[0])

    def convert(self, mark: DecimalMark, target: pd.Index) -> pd.Series | None:
        parsed = _to_numbers(self.texts.where(self.fits[mark]), mark)
        if len(self.stored):
            parsed = pd.concat([parsed, self.stored.astype("float64")])
        if parsed.notna().mean() < MIN_SHARE:
            return None
        parsed = parsed.reindex(target)
        # Above 2**53 a float no longer holds every whole number, and int64 would overflow later.
        if parsed.notna().all() and (parsed % 1 == 0).all() and parsed.abs().max() < 2**53:
            return parsed.astype("int64")
        return parsed


# Why a column was read with a mark that nothing in the file shows.
_USUALLY: dict[DecimalMark, str] = {
    ".": "a point is read as the decimal mark and a comma as a thousands separator where a file shows nothing else",
    ",": "files with semicolons usually have decimal commas and points for thousands",
}


def shows_decimal_commas(frame: pd.DataFrame, sample: int = 1000) -> bool:
    """Whether the first cells of a text column can only be numbers with decimal commas: "12,50"."""
    texts = (frame[name].dropna().head(sample) for name in frame.columns if is_text(frame[name]))
    columns = (_NumberColumn.read(text) for text in texts)
    return any(column is not None and _settle(column.votes)[0] == "," for column in columns)


def _to_numbers(texts: pd.Series, mark: DecimalMark) -> pd.Series:
    thousands = "," if mark == "." else "."
    core = texts.str.strip("()").str.rstrip("%").str.replace(thousands, "", regex=False)
    parsed = pd.to_numeric(core.str.replace(mark, ".", regex=False), errors="coerce").astype("float64")
    negative = (texts.str.startswith("(") & texts.str.endswith(")")).fillna(False).astype(bool)
    return parsed.where(~negative, -parsed)


# ---------------------------------------------------------------- dates


@dataclass
class _DateColumn:
    """A column of dates such as 05/03/2026, before the order of day and month is known."""

    texts: pd.Series
    stored: pd.Series
    parts: pd.DataFrame  # first, second, year, time; empty where a cell has another form
    points: pd.Series

    @classmethod
    def read(cls, series: pd.Series) -> _DateColumn | None:
        texts, stored = _split(series, (date,))  # includes datetime and Timestamp
        texts = texts[texts != ""]
        fitting = texts.str.fullmatch(_DAY_AND_MONTH).astype(bool)
        if not fitting.any() or len(texts) + len(stored) < 2 or fitting.mean() < MIN_SHARE:
            return None
        parts = texts.where(fitting).str.extract(f"^{_DAY_AND_MONTH}$")
        parts.columns = pd.Index(["first", "mark", "second", "mark_2", "year", "time"])
        points = (parts["mark"] == ".").fillna(False).astype(bool)
        # "1.2.24" is more likely a version than a date; "01.02.24" is a date.
        padded = (parts["first"].str.len() == 2) & (parts["second"].str.len() == 2)
        dated = (parts["mark"] == parts["mark_2"]) & (~points | (parts["year"].str.len() == 4) | padded)
        parts = parts.where(dated.fillna(False).astype(bool))
        if parts["year"].notna().mean() < MIN_SHARE:
            return None
        return cls(texts, stored, parts, points)

    @property
    def votes(self) -> dict[DateOrder, int]:
        first, second = pd.to_numeric(self.parts["first"]), pd.to_numeric(self.parts["second"])
        # Dates written with points always start with the day.
        day = self.points | ((first > 12) & (second <= 12)).fillna(False)
        month = ~self.points & ((second > 12) & (first <= 12)).fillna(False)
        return {"day": int(day.sum()), "month": int(month.sum())}

    def convert(self, order: DateOrder, target: pd.Index) -> pd.Series | None:
        day, month = ("first", "second") if order == "day" else ("second", "first")
        year = pd.to_numeric(self.parts["year"]).astype("float64")
        short = self.parts["year"].str.len().fillna(4) == 2
        year = year.where(~short.astype(bool), year + np.where(year < 69, 2000, 1900))
        fields = {"year": year, "month": pd.to_numeric(self.parts[month]), "day": pd.to_numeric(self.parts[day])}
        parsed = pd.to_datetime(pd.DataFrame(fields).astype("float64"), errors="coerce")
        times = self.parts["time"]
        if times.notna().any():
            # An impossible time leaves the cell empty; only a missing one means midnight.
            parsed = parsed + times.map(_time_of_day(times)).where(times.notna(), pd.Timedelta(0))
        if len(self.stored):
            parsed = pd.concat([parsed, pd.to_datetime(self.stored)])
        if parsed.notna().mean() < MIN_SHARE:
            return None
        return parsed.reindex(target)


def _time_of_day(times: pd.Series) -> dict[Hashable, pd.Timedelta]:
    written = times.dropna().unique()
    stamps = pd.to_datetime([f"2000-01-01 {time}" for time in written], format="mixed", errors="coerce")
    return dict(zip(written, stamps - pd.Timestamp("2000-01-01"), strict=True))


def _written(series: pd.Series) -> pd.Series:
    values = series.dropna().astype("string").str.strip()
    return values[values != ""]


def _months(series: pd.Series) -> pd.Series | None:
    """Months such as Jan-23. pandas would take the year for a day, in the year 1."""
    values = _written(series)
    if len(values) < 2 or values.str.fullmatch(_MONTH_AND_YEAR).mean() < MIN_SHARE:
        return None
    parts = values.str.extract(f"^{_MONTH_AND_YEAR}$")
    parsed = pd.to_datetime(parts[0].str[:3] + "-" + parts[1], format="%b-%y", errors="coerce")
    return parsed.reindex(series.index)


def _other_dates(series: pd.Series) -> pd.Series | None:
    """Dates with one possible reading, such as 2026-03-05 or 5 Mar 2026."""
    values = _written(series)
    if len(values) < 2:
        return None
    if values.str.match(_STARTS_WITH_DAY_AND_MONTH).mean() > 1 - MIN_SHARE:
        return None
    sample = values.head(200)
    # Bare numbers are not dates even though pandas would happily parse them as timestamps.
    if sample.str.fullmatch(r"[-+]?[\d.,]+").mean() > 0.2 or sample.str.len().median() < 6:
        return None
    # pandas gives a time of day the date of today.
    if sample.str.fullmatch(_TIME).mean() > 1 - MIN_SHARE:
        return None
    for notation in ("ISO8601", None, "mixed"):
        try:
            with warnings.catch_warnings():
                # pandas warns when it falls back to per-element parsing; that fallback is intended.
                warnings.simplefilter("ignore", UserWarning)
                if pd.to_datetime(sample, errors="coerce", format=notation).notna().mean() < MIN_SHARE:
                    continue
                parsed = pd.to_datetime(values, errors="coerce", format=notation)
            if notation != "ISO8601":
                # The year 1 is what pandas fills in for "January" or "5 March".
                parsed = parsed.where(parsed.dt.year != 1)
        except (ValueError, TypeError, OverflowError):
            continue
        if parsed.notna().mean() >= MIN_SHARE:
            return parsed.reindex(series.index)
    return None


# ---------------------------------------------------------------- the whole table


def _naive(dates: pd.Series) -> pd.Series:
    """Dates without a time zone; those that have one are converted to UTC first."""
    if getattr(dates.dt, "tz", None) is not None:
        dates = dates.dt.tz_convert("UTC").dt.tz_localize(None)
    return dates


def _lost(before: pd.Series, after: pd.Series) -> str:
    lost = int(before.notna().sum()) - int(after.notna().sum())
    if not lost:
        return ""
    return (
        f"; {lost} value{'s' if lost != 1 else ''} could not be parsed and {'were' if lost != 1 else 'was'} left empty"
    )


def infer_types(
    frame: pd.DataFrame,
    notes: list[str],
    *,
    delimiter: str = ",",
    written: Mapping[str, pd.Series] | None = None,
) -> pd.DataFrame:
    """Convert text columns that are really numbers or dates, and normalise everything else.

    `written` holds the original text of columns the CSV reader has already turned into decimals:
    it takes "1.250" for 1.25, which is wrong in a file with decimal commas.
    """
    written = written or {}
    number_columns: dict[str, _NumberColumn] = {}
    date_columns: dict[str, _DateColumn] = {}
    for name in frame.columns:
        text = written.get(name, frame[name])
        if not is_text(text):
            continue
        if numbers := _NumberColumn.read(text):
            number_columns[name] = numbers
        elif dates := _DateColumn.read(text):
            date_columns[name] = dates

    file_mark: DecimalMark | None = _only(_settle(column.votes)[0] for column in number_columns.values())
    # Spreadsheets separate cells with semicolons where the comma is the decimal mark.
    contradictory = file_mark is None and any(any(column.votes.values()) for column in number_columns.values())
    usual_mark: DecimalMark = file_mark or ("," if delimiter == ";" and not contradictory else ".")
    file_order: DateOrder | None = _only(_settle(column.votes)[0] for column in date_columns.values())
    usual_order: DateOrder = file_order or ("day" if usual_mark == "," else "month")

    for name in list(frame.columns):
        series = frame[name]
        if name in number_columns:
            converted = _convert_numbers(name, series, number_columns[name], file_mark, usual_mark, notes)
            if converted is not None:
                frame[name] = converted
                continue
        if name in date_columns:
            converted = _convert_dates(name, series, date_columns[name], file_order, usual_order, notes)
            if converted is not None:
                frame[name] = converted
                continue
        if pd.api.types.is_datetime64_any_dtype(series):
            frame[name] = _naive(series)
            continue
        if not is_text(series):
            continue
        if name not in number_columns and name not in date_columns:
            months = _months(series)
            if months is not None:
                frame[name] = months
                first = months.first_valid_index()
                shown = f"'{str(series[first]).strip()}' is {months[first]:%B %Y}"
                notes.append(f"Column '{name}' was read as months ({shown}){_lost(series, months)}.")
                continue
            others = _other_dates(series)
            if others is not None:
                frame[name] = _naive(others)
                notes.append(f"Column '{name}' was read as dates{_lost(series, others)}.")
                continue
        # Mixed-type object columns cannot be stored in Parquet; keep them as text.
        text = series.astype("string").str.strip()
        frame[name] = text.where(text != "")
    return frame


def _convert_numbers(
    name: str,
    series: pd.Series,
    column: _NumberColumn,
    file_mark: DecimalMark | None,
    usual_mark: DecimalMark,
    notes: list[str],
) -> pd.Series | None:
    own_mark, mixed = _settle(column.votes)
    if mixed:
        if is_text(series):
            notes.append(f"Column '{name}' mixes decimal commas and decimal points, so it was kept as text.")
        return None
    mark: DecimalMark = own_mark or usual_mark
    example, shown = column.example(mark), ""
    if example:
        value = _to_numbers(pd.Series([example], dtype="string"), mark).iloc[0]
        shown = f"'{example}' is {value:.15g}"
    # No cell of the column and no other column shows the notation, and it changes what the example is.
    assumed = ""
    if shown and not (own_mark or file_mark):
        assumed = f"; {shown}, because {_USUALLY[mark]}. Please check this, the file does not settle it"
    if not is_text(series) and mark == ".":
        if assumed:
            notes.append(f"Column '{name}' was read as numbers{assumed}.")
        return None  # the CSV reader was right
    parsed = column.convert(mark, series.index)
    if parsed is None:
        return None
    note = f"Column '{name}' was read as numbers{assumed}"
    if shown and mark == "," and not assumed:
        note += f" in the decimal comma notation ({shown})"
    notes.append(f"{note}{_lost(series, parsed)}.")
    return parsed


def _convert_dates(
    name: str,
    series: pd.Series,
    column: _DateColumn,
    file_order: DateOrder | None,
    usual_order: DateOrder,
    notes: list[str],
) -> pd.Series | None:
    own_order, mixed = _settle(column.votes)
    if mixed:
        notes.append(f"Column '{name}' mixes day-first and month-first dates, so it was kept as text.")
        return None
    order: DateOrder = own_order or usual_order
    parsed = column.convert(order, series.index)
    if parsed is None:
        return None
    key = column.texts.index[parsed.loc[column.texts.index].notna()][0]
    example, stamp = column.texts[key], parsed[key]
    note = f"Column '{name}' was read as dates, {order} first ('{example}' is {stamp.day} {stamp:%B} {stamp.year})"
    note += _lost(series, parsed)
    if not own_order and not file_order:
        note += ". Please check this, the file does not settle it; dates written like 2026-03-05 are never ambiguous"
    notes.append(f"{note}.")
    return parsed

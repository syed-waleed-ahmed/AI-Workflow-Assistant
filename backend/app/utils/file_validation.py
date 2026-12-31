"""Validation and parsing of uploaded spreadsheets.

Nothing about an upload is trusted: the file type is established from the bytes themselves, the
filename is only ever used as a display label, archives are inspected before being opened, and
parsing is bounded by row, column and cell limits. Spreadsheet formulas and macros are never
evaluated — only stored cell values are read.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import islice
from pathlib import PurePosixPath, PureWindowsPath
from typing import Any, Literal

import pandas as pd

from app.core.exceptions import PayloadTooLargeError, UnprocessableError
from app.utils.column_types import infer_types, shows_decimal_commas
from app.utils.text_encoding import decode_text

FileFormat = Literal["csv", "xlsx", "xls"]

ALLOWED_EXTENSIONS: dict[str, FileFormat] = {
    ".csv": "csv",
    ".tsv": "csv",
    ".txt": "csv",
    ".xlsx": "xlsx",
    ".xls": "xls",
}
_ZIP_MAGIC = b"PK\x03\x04"
_OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
# Limits for the decompressed contents of an .xlsx archive (zip-bomb protection).
MAX_ZIP_ENTRIES = 2000
MAX_ZIP_UNCOMPRESSED_BYTES = 300 * 1024 * 1024
MAX_ZIP_RATIO = 250
MAX_COLUMN_NAME_CHARS = 100
# Empty columns and rows are dropped after parsing and do not count towards the limits, so a file may
# hold a few times as many before it is refused unread.
EMPTY_COLUMNS_ALLOWANCE = 5
EMPTY_CELLS_ALLOWANCE = 2
MAX_LINE_CHARS = 2_000_000
_LINE = re.compile(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$")
# Markers treated as missing. pandas' default list also contains "NA" and "None", which are
# legitimate values in real data ("NA" = North America), so the list is spelled out instead.
NA_VALUES = ["", "NULL", "null", "NaN", "nan", "N/A", "n/a", "#N/A", "#NA", "<NA>"]
# pandas has no limit for the length of a cell; the size of an upload is limited elsewhere.
csv.field_size_limit(2**31 - 1)


@dataclass
class ParsedFile:
    frame: pd.DataFrame
    file_format: FileFormat
    sheet_name: str | None = None
    notes: list[str] = field(default_factory=list)


class SheetSelectionRequired(Exception):
    """The workbook has several sheets and the caller must choose one."""

    def __init__(self, sheets: list[str]):
        super().__init__("sheet selection required")
        self.sheets = sheets


def safe_display_name(filename: str | None) -> str:
    """Reduce a client-supplied filename to a harmless display label.

    Directory components (either separator style), control characters and leading dots are
    removed. The result is never used to build a storage path.
    """
    raw = unicodedata.normalize("NFKC", filename or "")
    raw = PureWindowsPath(PurePosixPath(raw.replace("\x00", "")).name).name
    cleaned = "".join(ch for ch in raw if unicodedata.category(ch)[0] != "C")
    cleaned = re.sub(r"[<>:\"/\\|?*]", "_", cleaned).strip().lstrip(".").strip()
    return cleaned[:200] or "dataset"


def dataset_label(name: str) -> str:
    """A dataset name typed by its owner. A slash belongs to the text ("Sales 2024/2025"), not to a path."""
    text = unicodedata.normalize("NFKC", name).strip().lstrip("./\\")
    return safe_display_name(re.sub(r"[/\\]", "_", text))


def detect_format(filename: str, content: bytes) -> FileFormat:
    """Decide the file format from the extension and confirm it against the file's bytes."""
    suffix = PurePosixPath(safe_display_name(filename).lower()).suffix
    declared = ALLOWED_EXTENSIONS.get(suffix)
    if declared is None:
        raise UnprocessableError(
            "Unsupported file type. Upload a .csv, .tsv, .xlsx or .xls file.", code="unsupported_file_type"
        )
    if not content:
        raise UnprocessableError("The file is empty.", code="empty_file")

    is_zip = content.startswith(_ZIP_MAGIC)
    is_ole = content.startswith(_OLE_MAGIC)
    if declared == "xlsx" and not is_zip:
        raise UnprocessableError("This file is not a valid .xlsx workbook.", code="invalid_file")
    if declared == "xls" and not is_ole:
        raise UnprocessableError("This file is not a valid .xls workbook.", code="invalid_file")
    if declared == "csv" and (is_zip or is_ole or b"\x00" in content[:8192]):
        raise UnprocessableError(
            "This file is not plain text. If it is an Excel workbook, upload it with an .xlsx or .xls extension.",
            code="invalid_file",
        )
    return declared


def _check_xlsx_archive(content: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            entries = archive.infolist()
            names = {entry.filename for entry in entries}
            if len(entries) > MAX_ZIP_ENTRIES:
                raise UnprocessableError("This workbook has too many internal parts.", code="invalid_file")
            total = sum(entry.file_size for entry in entries)
            compressed = sum(entry.compress_size for entry in entries) or 1
            if total > MAX_ZIP_UNCOMPRESSED_BYTES or total / compressed > MAX_ZIP_RATIO:
                raise PayloadTooLargeError(
                    "This workbook expands to more data than is supported.", code="file_too_large"
                )
            if "[Content_Types].xml" not in names or not any(name.startswith("xl/") for name in names):
                raise UnprocessableError("This file is not a valid .xlsx workbook.", code="invalid_file")
    except zipfile.BadZipFile as exc:
        raise UnprocessableError("This workbook is corrupted and cannot be read.", code="invalid_file") from exc


@dataclass(frozen=True)
class _Limits:
    rows: int
    columns: int
    cells: int

    def too_many_columns(self, found: int) -> PayloadTooLargeError:
        return PayloadTooLargeError(
            f"This dataset has {found} columns; the limit is {self.columns}.", code="too_many_columns"
        )

    def too_many_cells(self) -> PayloadTooLargeError:
        return PayloadTooLargeError(
            f"This dataset has more than {self.cells:,} cells, which is the current limit.", code="too_many_cells"
        )

    def rows_to_read(self, columns: int) -> int:
        """How many rows of this width may be parsed. pandas fills a short row up to the full width."""
        if columns > self.columns * EMPTY_COLUMNS_ALLOWANCE:
            raise self.too_many_columns(columns)
        return min(self.rows, self.cells * EMPTY_CELLS_ALLOWANCE // max(columns, 1))


def _lines(text: str) -> Iterator[str]:
    """The lines of a text one by one, without a second copy of the whole file in memory."""
    for match in _LINE.finditer(text):
        if match.end() - match.start() > MAX_LINE_CHARS:
            raise UnprocessableError(
                f"The file has a line of more than {MAX_LINE_CHARS:,} characters, which is too long for a table.",
                code="malformed_file",
            )
        yield match.group()


def _sniff_delimiter(text: str) -> str:
    header, *rows = [line.rstrip("\r\n") for line in islice(_lines(text), 50) if line.strip()] or [""]
    lines = [header]
    for row in rows:
        # Separators after the last column would make the rows look different from the header.
        last = row[-1]
        if last in ",;\t|":
            extra = min(row.count(last) - header.count(last), len(row) - len(row.rstrip(last)))
            row = row[: len(row) - max(extra, 0)]
        lines.append(row)
    try:
        return csv.Sniffer().sniff("\n".join(lines), delimiters=",;\t|").delimiter
    except csv.Error:
        return ","


def _count_columns(text: str, delimiter: str) -> tuple[int, int | None]:
    """The width of the table, and how many columns to read when a data row is longer than the header.

    pandas takes the first columns of such a table for row labels, so every value gets the wrong
    name. Values without a name are ignored where they are empty, and refused where they are not:
    "North,12,50" may be a decimal comma as well as a missing name.
    """
    lines = csv.reader(_lines(text), delimiter=delimiter)
    rows = (row for row in lines if len(row) > 1 or (row and row[0].strip()))
    named, first = len(next(rows, [])), next(rows, [])
    if len(first) <= named:
        return named, None
    if any(cell.strip() for row in (first, *rows) for cell in row[named:]):
        raise UnprocessableError(
            "The file has rows with more values than the first row has column names. Give every column a name, "
            "and put quotes around numbers that contain the separator.",
            code="malformed_file",
        )
    return named, named


def _read_csv(content: bytes, limits: _Limits, notes: list[str]) -> tuple[pd.DataFrame, str, pd.DataFrame]:
    """The table, its delimiter, and the original text of the columns read as decimals.

    pandas takes "1.250" for 1.25. In a file with decimal commas that is 1250, so the text is kept
    for the type inference to decide. A comma-separated file needs that only where it has decimal
    commas all the same, in quotes.
    """
    text, encoding = decode_text(content)
    if unreadable := text.count("\x00"):
        text = text.replace("\x00", "")
        notes.append(f"Removed {unreadable} unreadable character{'' if unreadable == 1 else 's'} (NUL).")
    delimiter = _sniff_delimiter(text)
    if encoding != "utf-8":
        notes.append(f"Text encoding detected as {encoding}.")
    if delimiter != ",":
        names = {";": "semicolon", "\t": "tab", "|": "pipe"}
        notes.append(f"Detected {names.get(delimiter, delimiter)}-separated values.")

    def read(rows: int, **options: Any) -> pd.DataFrame:
        # Bytes, because StringIO needs four of them for every character.
        table: pd.DataFrame = pd.read_csv(
            io.BytesIO(text.encode()),
            sep=delimiter,
            index_col=False,
            nrows=rows + 1,
            on_bad_lines="error",
            skip_blank_lines=True,
            keep_default_na=False,
            na_values=NA_VALUES,
            **options,
        )
        return table

    try:
        width, named = _count_columns(text, delimiter)
        rows = limits.rows_to_read(width)
        frame = read(rows) if named is None else read(rows, usecols=range(named))
        if rows < len(frame) <= limits.rows:
            raise limits.too_many_cells()
        decimals = [position for position, dtype in enumerate(frame.dtypes) if pd.api.types.is_float_dtype(dtype)]
        written = frame[[]]
        if decimals and (delimiter != "," or shows_decimal_commas(frame)):
            written = read(rows, dtype="string", usecols=decimals)
            written.columns = frame.columns[decimals]
        return frame, delimiter, written
    except pd.errors.EmptyDataError as exc:
        raise UnprocessableError("The file contains no data.", code="empty_file") from exc
    except (pd.errors.ParserError, csv.Error, ValueError) as exc:
        detail = str(exc).split("\n")[0][:200]
        raise UnprocessableError(f"The file could not be parsed as a table: {detail}", code="malformed_file") from exc


def _limit_sheet(sheet: Any, limits: _Limits) -> None:
    """Make a worksheet stop at the limits while pandas reads it.

    pandas fills every row up to the widest one. A single value in the last column would turn a
    sheet of 100,000 short rows into 1.6 billion cells.
    """
    read = sheet.iter_rows

    def limited(*args: Any, **kwargs: Any) -> Iterator[Any]:
        widest = 0
        for number, row in enumerate(read(*args, **kwargs), start=1):
            filled = len(row)
            while filled > widest and row[filled - 1].value is None:
                filled -= 1
            widest = max(widest, filled)
            if number > limits.rows_to_read(widest) + 1 and number <= limits.rows + 1:
                raise limits.too_many_cells()
            yield row[:widest]

    sheet.iter_rows = limited


def _read_excel(
    content: bytes, file_format: FileFormat, sheet: str | None, limits: _Limits
) -> tuple[pd.DataFrame, str]:
    engine: Literal["openpyxl", "xlrd"] = "openpyxl" if file_format == "xlsx" else "xlrd"
    if file_format == "xlsx":
        _check_xlsx_archive(content)
    try:
        # Both engines read stored cell values only; formulas and macros are never executed.
        with pd.ExcelFile(io.BytesIO(content), engine=engine) as workbook:
            sheets = [str(name) for name in workbook.sheet_names]
            if not sheets:
                raise UnprocessableError("The workbook has no sheets.", code="empty_file")
            if sheet is None:
                if len(sheets) > 1:
                    raise SheetSelectionRequired(sheets)
                sheet = sheets[0]
            elif sheet not in sheets:
                raise UnprocessableError(f"Sheet '{sheet[:80]}' does not exist in this workbook.", code="unknown_sheet")
            if file_format == "xlsx":
                _limit_sheet(workbook.book[sheet], limits)
            frame = pd.read_excel(
                workbook, sheet_name=sheet, nrows=limits.rows + 1, keep_default_na=False, na_values=NA_VALUES
            )
    except (SheetSelectionRequired, UnprocessableError, PayloadTooLargeError):
        raise
    except Exception as exc:  # the engines raise many unrelated exception types on bad input
        raise UnprocessableError(
            "The workbook is corrupted or uses an unsupported format.", code="malformed_file"
        ) from exc
    return frame, sheet


def _clean_column_names(frame: pd.DataFrame) -> pd.DataFrame:
    seen: dict[str, int] = {}
    names: list[str] = []
    for index, column in enumerate(frame.columns):
        name = re.sub(r"\s+", " ", str(column)).strip()
        name = "".join(ch for ch in name if unicodedata.category(ch)[0] != "C")
        if not name or name.lower().startswith("unnamed:"):
            name = f"column_{index + 1}"
        name = name[:MAX_COLUMN_NAME_CHARS]
        count = seen.get(name, 0)
        seen[name] = count + 1
        names.append(name if count == 0 else f"{name}_{count + 1}")
    frame.columns = pd.Index(names)
    return frame


def parse_upload(
    filename: str,
    content: bytes,
    *,
    sheet: str | None,
    max_rows: int,
    max_columns: int,
    max_cells: int,
) -> ParsedFile:
    """Validate and parse an uploaded file into a typed DataFrame.

    Raises `SheetSelectionRequired` for multi-sheet workbooks when no sheet is named, and
    `AppError` subclasses (safe to show to the user) for everything that is wrong with the file.
    """
    file_format = detect_format(filename, content)
    limits = _Limits(rows=max_rows, columns=max_columns, cells=max_cells)
    notes: list[str] = []
    sheet_name: str | None = None
    delimiter, written = ",", pd.DataFrame()
    if file_format == "csv":
        frame, delimiter, written = _read_csv(content, limits, notes)
    else:
        frame, sheet_name = _read_excel(content, file_format, sheet, limits)

    if len(frame) > max_rows:
        raise PayloadTooLargeError(
            f"This dataset has more than {max_rows:,} rows, which is the current limit. "
            "Upload a filtered or aggregated extract.",
            code="too_many_rows",
        )
    frame = frame.dropna(axis=0, how="all").dropna(axis=1, how="all")
    written = written.reindex(frame.index).reset_index(drop=True)
    frame = frame.reset_index(drop=True)
    if frame.empty or frame.shape[1] == 0:
        raise UnprocessableError("The file contains no data rows.", code="empty_file")
    if frame.shape[1] > max_columns:
        raise limits.too_many_columns(frame.shape[1])
    if frame.shape[0] * frame.shape[1] > max_cells:
        raise limits.too_many_cells()

    originals = list(frame.columns)
    frame = _clean_column_names(frame)
    texts = {new: written[old] for old, new in zip(originals, frame.columns, strict=True) if old in written}
    frame = infer_types(frame, notes, delimiter=delimiter, written=texts)
    return ParsedFile(frame=frame, file_format=file_format, sheet_name=sheet_name, notes=notes)

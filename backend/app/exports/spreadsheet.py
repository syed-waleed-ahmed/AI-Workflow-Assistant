"""A report as an Excel workbook, and one of its result tables as CSV."""

from __future__ import annotations

import csv
import io
from collections.abc import Sequence

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font
from openpyxl.worksheet.worksheet import Worksheet

from app.exports.wording import disagreements, figures_checked
from app.schemas.report import EvidenceRecord, ReportContent
from app.tools.types import Scalar, Table

# A cell beginning with one of these is interpreted as a formula by spreadsheet applications.
_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")
_BOM = "\ufeff"  # makes Excel open a CSV file as UTF-8
_BOLD = Font(bold=True)


def neutralise_formula(value: Scalar) -> Scalar:
    """Stop spreadsheet applications from executing a text cell as a formula.

    Dataset values are attacker-controlled: a cell such as `=HYPERLINK(...)` or `=cmd|...` would
    otherwise run when an exported file is opened. Text that starts with a trigger character is
    prefixed with an apostrophe, which spreadsheets treat as "literal text".
    """
    if isinstance(value, str) and value.startswith(_FORMULA_TRIGGERS):
        return "'" + value
    return value


def excel_cell(value: Scalar) -> Scalar:
    """A value that a workbook accepts: it refuses the control characters some exports contain."""
    if isinstance(value, str):
        value = ILLEGAL_CHARACTERS_RE.sub("", value)
    return neutralise_formula(value)


def table_to_csv(table: Table) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow([neutralise_formula(column) for column in table.columns])
    for row in table.rows:
        writer.writerow([neutralise_formula(value) for value in row])
    return _BOM + buffer.getvalue()


def report_to_xlsx(content: ReportContent) -> bytes:
    """A summary sheet, then one sheet per result table."""
    workbook = Workbook()
    summary = workbook.active
    assert isinstance(summary, Worksheet)
    _fill_summary(summary, content)
    for record in content.methodology:
        if record.table is not None:
            _fill_evidence(workbook.create_sheet(title=record.id), record, record.table)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _fill_summary(sheet: Worksheet, content: ReportContent) -> None:
    sheet.title = "Summary"
    rows: list[Sequence[Scalar]] = [
        ["Report", content.title],
        ["Question", content.question],
        ["Dataset", content.dataset_overview.name],
        ["Rows", content.dataset_overview.rows],
        ["Columns", content.dataset_overview.columns],
        ["Generated (UTC)", content.generated_at.strftime("%Y-%m-%d %H:%M")],
        ["Verification", figures_checked(content.verification)],
        *(["Does not agree", line] for line in disagreements(content.verification)),
        [],
        ["Executive summary", content.executive_summary],
        [],
        ["Key metric", "Value", "Context", "Sources", "Label"],
        *(
            [m.label, m.value, m.context, ", ".join(m.evidence_ids), "does not fit" if m.check == "mismatch" else ""]
            for m in content.key_metrics
        ),
        [],
        ["Finding", "Detail", "Significance", "Sources"],
        *([f.title, f.detail, f.significance, ", ".join(f.evidence_ids)] for f in content.findings),
        [],
        ["Recommendation", "Rationale", "Priority"],
        *([r.action, r.rationale, r.priority] for r in content.recommendations),
    ]
    for row in rows:
        sheet.append([excel_cell(value) for value in row])
    for cell in sheet["A"]:
        cell.font = _BOLD
    sheet.column_dimensions["A"].width = 28
    sheet.column_dimensions["B"].width = 70


def _fill_evidence(sheet: Worksheet, record: EvidenceRecord, table: Table) -> None:
    sheet.append([excel_cell(f"{record.id} — {record.label}")])
    sheet.append([excel_cell(record.summary)])
    sheet.append([])
    sheet.append([excel_cell(column) for column in table.columns])
    for cell in sheet[4]:
        cell.font = _BOLD
    for row in table.rows:
        sheet.append([excel_cell(value) for value in row])

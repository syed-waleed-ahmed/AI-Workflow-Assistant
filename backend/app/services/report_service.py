"""Report retrieval, deletion and export."""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import count_rows
from app.core.exceptions import NotFoundError, UnprocessableError
from app.exports.markdown import report_to_markdown
from app.exports.pdf import report_to_pdf
from app.exports.spreadsheet import report_to_xlsx, table_to_csv
from app.models import Report
from app.schemas.report import ReportContent, ReportOut, ReportSummary

ExportFormat = Literal["md", "pdf", "xlsx", "csv"]
_XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@dataclass
class ExportFile:
    content: bytes
    media_type: str
    filename: str


def get_report(db: Session, user_id: uuid.UUID, report_id: uuid.UUID) -> Report:
    """Fetch a report the user owns. Someone else's report is reported as not found."""
    report = db.scalar(select(Report).where(Report.id == report_id, Report.user_id == user_id))
    if report is None:
        raise NotFoundError("Report not found.")
    return report


def list_reports(db: Session, user_id: uuid.UUID, *, limit: int, offset: int) -> tuple[list[ReportSummary], int]:
    """A page of reports, newest first. Of the content, which can be large, only the summary is read."""
    total = count_rows(db, Report, Report.user_id == user_id)
    rows = db.execute(
        select(
            Report.id,
            Report.analysis_id,
            Report.turn,
            Report.title,
            Report.dataset_name,
            Report.question,
            Report.created_at,
            Report.content["executive_summary"].as_string().label("executive_summary"),
        )
        .where(Report.user_id == user_id)
        .order_by(Report.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return [
        ReportSummary(
            id=str(row.id),
            analysis_id=str(row.analysis_id),
            turn=row.turn,
            title=row.title,
            dataset_name=row.dataset_name,
            question=row.question,
            executive_summary=row.executive_summary or "",
            created_at=row.created_at,
        )
        for row in rows
    ], total


def delete_report(db: Session, report: Report) -> None:
    db.delete(report)
    db.commit()


def to_summary(report: Report) -> ReportSummary:
    return ReportSummary(
        id=str(report.id),
        analysis_id=str(report.analysis_id),
        turn=report.turn,
        title=report.title,
        dataset_name=report.dataset_name,
        question=report.question,
        executive_summary=str(report.content.get("executive_summary", "")),
        created_at=report.created_at,
    )


def to_out(report: Report) -> ReportOut:
    return ReportOut(**to_summary(report).model_dump(), content=ReportContent.model_validate(report.content))


def _slug(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60]
    return slug or "report"


def _export_table(content: ReportContent, evidence_id: str | None, name: str) -> ExportFile:
    if not evidence_id:
        raise UnprocessableError("Choose which result table to export.", code="evidence_id_required")
    record = next((item for item in content.methodology if item.id == evidence_id), None)
    if record is None or record.table is None:
        raise NotFoundError("That result has no table to export.")
    csv = table_to_csv(record.table).encode("utf-8")
    return ExportFile(csv, "text/csv; charset=utf-8", f"{name}-{record.id.lower()}.csv")


def export(report: Report, export_format: ExportFormat, evidence_id: str | None = None) -> ExportFile:
    """The report as a file. A CSV file holds one of its result tables, named by `evidence_id`."""
    content = ReportContent.model_validate(report.content)
    name = _slug(report.title)
    match export_format:
        case "md":
            markdown = report_to_markdown(content).encode("utf-8")
            return ExportFile(markdown, "text/markdown; charset=utf-8", f"{name}.md")
        case "pdf":
            return ExportFile(report_to_pdf(content), "application/pdf", f"{name}.pdf")
        case "xlsx":
            return ExportFile(report_to_xlsx(content), _XLSX_TYPE, f"{name}.xlsx")
        case "csv":
            return _export_table(content, evidence_id, name)

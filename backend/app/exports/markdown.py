"""Render a structured report as Markdown."""

from __future__ import annotations

from app.exports.wording import disagreements, figures_checked, setup_limits
from app.schemas.report import KeyMetric, ReportContent
from app.tools.types import Scalar, Table
from app.utils.dataframe_utils import plain_number


def _escape_cell(value: Scalar) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and 0 < abs(value) < 1e-3:
        text = plain_number(value)
    elif isinstance(value, float):
        text = f"{value:,.4f}".rstrip("0").rstrip(".")
    elif isinstance(value, int) and not isinstance(value, bool):
        text = f"{value:,}"
    else:
        text = str(value)
    return text.replace("|", "\\|").replace("\n", " ")


def table_to_markdown(table: Table, max_rows: int = 25) -> str:
    header = "| " + " | ".join(_escape_cell(column) for column in table.columns) + " |"
    divider = "| " + " | ".join("---" for _ in table.columns) + " |"
    rows = ["| " + " | ".join(_escape_cell(value) for value in row) + " |" for row in table.rows[:max_rows]]
    lines = [header, divider, *rows]
    if table.total_rows > min(len(table.rows), max_rows):
        lines.append(f"\n_Showing {min(len(table.rows), max_rows)} of {table.total_rows} rows._")
    return "\n".join(lines)


def _refs(evidence_ids: list[str]) -> str:
    return f" _[{', '.join(evidence_ids)}]_" if evidence_ids else ""


def _doubt(metric: KeyMetric) -> str:
    return " (label does not fit)" if metric.check == "mismatch" else ""


def report_to_markdown(report: ReportContent) -> str:
    overview = report.dataset_overview
    lines: list[str] = [
        f"# {report.title}",
        "",
        f"**Question:** {report.question}",
        "",
        f"**Dataset:** {overview.name} — {overview.rows:,} rows × {overview.columns} columns · "
        f"data quality score {overview.quality_score}/100",
        "",
        "## Executive summary",
        "",
        report.executive_summary,
        "",
    ]
    if report.key_metrics:
        lines += ["## Key metrics", "", "| Metric | Value | Context | Source |", "| --- | --- | --- | --- |"]
        for metric in report.key_metrics:
            lines.append(
                f"| {_escape_cell(metric.label)} | {_escape_cell(metric.value)}{_doubt(metric)} | "
                f"{_escape_cell(metric.context)} | {', '.join(metric.evidence_ids)} |"
            )
        lines.append("")
    if report.findings:
        lines += ["## Findings", ""]
        for index, finding in enumerate(report.findings, 1):
            lines += [
                f"### {index}. {finding.title}",
                "",
                f"{finding.detail}{_refs(finding.evidence_ids)}",
                "",
                f"_Significance: {finding.significance}_",
                "",
            ]
    if report.anomalies:
        lines += ["## Anomalies", ""]
        lines += [f"- **{item.title}** — {item.detail}{_refs(item.evidence_ids)}" for item in report.anomalies]
        lines.append("")
    if report.data_quality:
        lines += ["## Data quality", ""] + [f"- {note}" for note in report.data_quality] + [""]
    if report.recommendations:
        lines += ["## Recommendations", ""]
        for index, item in enumerate(report.recommendations, 1):
            lines.append(f"{index}. **{item.action}** ({item.priority} priority) — {item.rationale}")
        lines.append("")
    if report.limitations:
        lines += ["## Limitations", ""] + [f"- {note}" for note in report.limitations] + [""]

    lines += ["## Methodology", ""]
    if report.plan:
        lines += ["**Plan**", ""] + [f"{index}. {step}" for index, step in enumerate(report.plan, 1)] + [""]
    lines += [
        "These computations are the source of the figures above. Their ids are the references used in this report.",
        "",
    ]
    for record in report.methodology:
        lines += [f"### {record.id} — {record.label}", "", record.summary, ""]
        if record.table:
            lines += [table_to_markdown(record.table), ""]
        lines += [f"> {note}" for note in record.notes]
        if record.notes:
            lines.append("")

    verification = report.verification
    lines += [
        "## Verification",
        "",
        figures_checked(verification),
    ]
    if wrong := disagreements(verification):
        lines += ["", *(f"- {line}" for line in wrong)]
    if setup := report.setup:
        lines += ["", "## Set-up", "", f'This analysis ran with the set-up "{setup.name}".']
        if setup.instructions:
            quoted = [f"> {line}" if line else ">" for line in setup.instructions.splitlines()]
            lines += ["", "Its instructions to the analyst:", "", *quoted]
        if limits := setup_limits(setup):
            lines += ["", limits]
    lines += ["", f"_Generated {report.generated_at:%Y-%m-%d %H:%M} UTC with {report.model}._", ""]
    return "\n".join(lines)

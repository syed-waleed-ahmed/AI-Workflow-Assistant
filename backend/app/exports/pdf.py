"""A report as a PDF document. Charts are drawn with lines and rectangles, without a plotting library."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from fpdf import FPDF
from fpdf.enums import XPos, YPos
from fpdf.fonts import FontFace

from app.exports.wording import disagreements, figures_checked, setup_limits
from app.schemas.report import ReportContent
from app.tools.types import Chart, ChartSeries, Scalar, Table
from app.utils.dataframe_utils import plain_number

Colour = tuple[int, int, int]
Points = list[dict[str, Scalar]]

MAX_BARS = 40
_MAX_SERIES = 6
_CHART_HEIGHT = 58.0
_MARGIN = 18
_FONT = "DejaVu"
_FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
# The colours of the website's light theme (frontend/src/app/globals.css).
_INK: Colour = (31, 22, 37)
_MUTED: Colour = (91, 81, 97)
_ACCENT: Colour = (110, 30, 98)
_GRID: Colour = (219, 213, 222)
_SERIES_COLOURS: list[Colour] = [
    (133, 45, 120),
    (184, 136, 42),
    (35, 136, 215),
    (97, 120, 2),
    (103, 86, 185),
    (189, 87, 17),
]


def axis_label(value: float) -> str:
    magnitude = abs(value)
    if 0 < magnitude < 0.01:
        return plain_number(float(f"{value:.2g}"))
    if magnitude >= 1e9:
        return f"{value / 1e9:.1f}B"
    if magnitude >= 1e6:
        return f"{value / 1e6:.1f}M"
    if magnitude >= 1e3:
        return f"{value / 1e3:.1f}k"
    return f"{value:.0f}" if magnitude >= 10 or float(value).is_integer() else f"{value:.2f}"


def format_cell(value: Scalar) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, int):
        return f"{value:,}"
    if isinstance(value, float) and 0 < abs(value) < 0.01:
        return plain_number(float(f"{value:.3g}"))
    if isinstance(value, float):
        return f"{value:,.2f}"
    return str(value)[:60]


def _number(value: Scalar) -> float | None:
    """The value as a height in a chart, or None where there is nothing to draw."""
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


@dataclass(frozen=True)
class _PlotArea:
    """The rectangle a chart is drawn in, and the range of values it shows."""

    left: float
    top: float
    width: float
    slot: float  # the width of one point
    low: float
    high: float

    def y(self, value: float) -> float:
        span = (self.high - self.low) or 1.0
        return self.top + _CHART_HEIGHT - (value - self.low) / span * _CHART_HEIGHT


class ReportPDF(FPDF):
    def __init__(self) -> None:
        super().__init__(format="A4")
        self.set_auto_page_break(auto=True, margin=_MARGIN)
        self.set_margins(_MARGIN, _MARGIN, _MARGIN)
        self.add_font(_FONT, "", str(_FONT_DIR / "DejaVuSans.ttf"))
        self.add_font(_FONT, "B", str(_FONT_DIR / "DejaVuSans-Bold.ttf"))
        self.add_font(_FONT, "I", str(_FONT_DIR / "DejaVuSans-Oblique.ttf"))

    def footer(self) -> None:
        self.set_y(-12)
        self.set_font(_FONT, "", 8)
        self.set_text_color(*_MUTED)
        self.cell(0, 6, f"AI Workflow Assistant · page {self.page_no()}", align="C")

    # ------------------------------------------------------------------ text
    def paragraph(
        self, text: str, *, style: str = "", size: float = 10, colour: Colour = _INK, line_height: float = 5.2
    ) -> None:
        self.set_font(_FONT, style, size)
        self.set_text_color(*colour)
        self.multi_cell(0, line_height, text, align="L", new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    def heading(self, text: str) -> None:
        self.ln(3)
        self.paragraph(text, style="B", size=13, line_height=7)
        self.ln(1)

    def note(self, text: str) -> None:
        self.paragraph(text, style="I", size=8, colour=_MUTED)

    def bullets(self, heading: str, items: Iterable[str]) -> None:
        """A section with a list, or nothing when the list is empty."""
        for index, item in enumerate(items):
            if index == 0:
                self.heading(heading)
            self.set_font(_FONT, "", 10)
            self.set_text_color(*_INK)
            self.cell(5, 5.2, "•")
            self.multi_cell(0, 5.2, item, align="L", new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    # ------------------------------------------------------------------ tables
    def data_table(self, table: Table, max_rows: int = 20, max_columns: int = 7) -> None:
        columns = table.columns[:max_columns]
        rows = [row[:max_columns] for row in table.rows[:max_rows]]
        self.set_font(_FONT, "", 8)
        self.set_text_color(*_INK)
        self.set_fill_color(0)  # the default: cells take over any other colour, such as that of a chart
        with self.table(
            first_row_as_headings=True,
            line_height=5,
            text_align="LEFT",
            borders_layout="HORIZONTAL_LINES",
            headings_style=FontFace(emphasis="BOLD"),
        ) as pdf_table:
            pdf_table.row([str(column) for column in columns])
            for row in rows:
                pdf_table.row([format_cell(value) for value in row])
        shown = []
        if table.total_rows > len(rows):
            shown.append(f"{len(rows)} of {table.total_rows} rows")
        if len(table.columns) > len(columns):
            shown.append(f"{len(columns)} of {len(table.columns)} columns")
        if shown:
            self.note("Showing " + " and ".join(shown) + ".")

    # ------------------------------------------------------------------ charts
    def chart(self, chart: Chart) -> None:
        """Draw a bar or line chart. Other types, and charts without numbers, are left out."""
        series = chart.series[:_MAX_SERIES]
        # A line may have hundreds of points; bars become too thin to read.
        points = chart.data if chart.type == "line" else chart.data[:MAX_BARS]
        cells = (_number(point.get(item.key)) for point in points for item in series)
        values = [value for value in cells if value is not None]
        if chart.type not in ("bar", "line", "histogram", "pie") or not values:
            return
        if self.get_y() + _CHART_HEIGHT + 22 > self.h - _MARGIN:
            self.add_page()
        self.paragraph(chart.title, style="B", size=9, line_height=5)
        width = self.epw - 16
        area = _PlotArea(
            left=self.l_margin + 14,
            top=self.get_y() + 2,
            width=width,
            slot=width / len(points),
            low=min(0.0, *values),
            high=max(0.0, *values),
        )
        self._draw_grid(area)
        if chart.type == "line":
            self._draw_lines(area, points, series)
        else:
            self._draw_bars(area, points, series)
        self._draw_point_labels(area, points, chart.x_key)
        self.set_y(area.top + _CHART_HEIGHT + 7)
        if len(series) > 1:
            self._draw_legend(series)
        if len(points) < len(chart.data):
            self.note(f"Showing the first {len(points)} of {len(chart.data)} bars.")
        self.ln(2)

    def _draw_grid(self, area: _PlotArea) -> None:
        self.set_draw_color(*_GRID)
        self.set_line_width(0.2)
        self.set_font(_FONT, "", 6.5)
        self.set_text_color(*_MUTED)
        for step in range(5):
            level = area.low + ((area.high - area.low) or 1.0) * step / 4
            self.line(area.left, area.y(level), area.left + area.width, area.y(level))
            self.text(self.l_margin, area.y(level) + 1, axis_label(level))

    def _draw_lines(self, area: _PlotArea, points: Points, series: list[ChartSeries]) -> None:
        self.set_line_width(0.5)
        for item, colour in zip(series, _SERIES_COLOURS, strict=False):
            self.set_draw_color(*colour)
            previous: tuple[float, float] | None = None
            for position, point in enumerate(points):
                value = _number(point.get(item.key))
                # A gap in the data is a gap in the line.
                current = None if value is None else (area.left + area.slot * (position + 0.5), area.y(value))
                if previous and current:
                    self.line(*previous, *current)
                previous = current

    def _draw_bars(self, area: _PlotArea, points: Points, series: list[ChartSeries]) -> None:
        width = area.slot * 0.8 / len(series)
        for position, point in enumerate(points):
            for index, (item, colour) in enumerate(zip(series, _SERIES_COLOURS, strict=False)):
                value = _number(point.get(item.key))
                if value is None:
                    continue
                self.set_fill_color(*colour)
                left = area.left + area.slot * position + area.slot * 0.1 + width * index
                self.rect(left, area.y(max(value, 0.0)), width, abs(area.y(value) - area.y(0.0)), style="F")

    def _draw_point_labels(self, area: _PlotArea, points: Points, x_key: str) -> None:
        self.set_text_color(*_MUTED)
        every = max(1, len(points) // 8)
        for position in range(0, len(points), every):
            label = str(points[position].get(x_key, ""))[:14]
            self.text(area.left + area.slot * position + 0.5, area.top + _CHART_HEIGHT + 4, label)

    def _draw_legend(self, series: list[ChartSeries]) -> None:
        self.set_font(_FONT, "", 7)
        for item, colour in zip(series, _SERIES_COLOURS, strict=False):
            label = item.label[:28]
            self.set_fill_color(*colour)
            self.rect(self.get_x(), self.get_y() + 1.2, 2.5, 2.5, style="F")
            self.set_x(self.get_x() + 3.5)
            self.cell(self.get_string_width(label) + 5, 5, label)
        self.ln(6)


def report_to_pdf(content: ReportContent) -> bytes:
    pdf = ReportPDF()
    pdf.set_title(content.title)
    pdf.set_creator("AI Workflow Assistant")
    pdf.add_page()
    _write_opening(pdf, content)
    _write_key_metrics(pdf, content)
    _write_findings(pdf, content)
    if content.visualizations:
        pdf.heading("Charts")
        for visual in content.visualizations:
            pdf.chart(visual.chart)
    pdf.bullets("Anomalies", [f"{anomaly.title}: {anomaly.detail}" for anomaly in content.anomalies])
    pdf.bullets("Data quality", content.data_quality)
    _write_recommendations(pdf, content)
    pdf.bullets("Limitations", content.limitations)
    _write_methodology(pdf, content)
    _write_verification(pdf, content)
    return bytes(pdf.output())


def _write_opening(pdf: ReportPDF, content: ReportContent) -> None:
    overview = content.dataset_overview
    pdf.paragraph(content.title, style="B", size=19, line_height=9)
    pdf.ln(1)
    pdf.paragraph(
        f"{overview.name} · {overview.rows:,} rows × {overview.columns} columns · "
        f"generated {content.generated_at:%Y-%m-%d %H:%M} UTC",
        size=9,
        colour=_MUTED,
    )
    pdf.ln(2)
    pdf.paragraph(f"Question: {content.question}", style="I", size=10, colour=_MUTED)
    pdf.heading("Executive summary")
    pdf.paragraph(content.executive_summary)


def _write_key_metrics(pdf: ReportPDF, content: ReportContent) -> None:
    if not content.key_metrics:
        return
    pdf.heading("Key metrics")
    for metric in content.key_metrics:
        pdf.paragraph(metric.value, style="B", size=11, colour=_ACCENT, line_height=6)
        detail = metric.label + (f" — {metric.context}" if metric.context else "")
        if metric.check == "mismatch":
            detail += " (label does not fit)"
        pdf.paragraph(detail + _references(metric.evidence_ids), size=9, colour=_MUTED)
        pdf.ln(1)


def _write_findings(pdf: ReportPDF, content: ReportContent) -> None:
    if not content.findings:
        return
    pdf.heading("Findings")
    for index, finding in enumerate(content.findings, 1):
        pdf.paragraph(f"{index}. {finding.title}", style="B")
        pdf.paragraph(finding.detail + _references(finding.evidence_ids))
        pdf.note(f"Significance: {finding.significance}")
        pdf.ln(2)


def _write_recommendations(pdf: ReportPDF, content: ReportContent) -> None:
    if not content.recommendations:
        return
    pdf.heading("Recommendations")
    for index, item in enumerate(content.recommendations, 1):
        pdf.paragraph(f"{index}. {item.action} ({item.priority} priority)", style="B")
        pdf.paragraph(item.rationale)
        pdf.ln(1)


def _write_methodology(pdf: ReportPDF, content: ReportContent) -> None:
    pdf.heading("Methodology")
    pdf.paragraph(
        "The computations behind this report, run on the dataset by deterministic analysis tools. "
        "Metrics and findings refer to them by these ids.",
        size=9,
        colour=_MUTED,
    )
    for record in content.methodology:
        pdf.ln(2)
        pdf.paragraph(f"{record.id} — {record.label}", style="B", size=9.5)
        pdf.paragraph(record.summary, size=9)
        if record.table and record.table.rows:
            pdf.ln(1)
            pdf.data_table(record.table)
        for note in record.notes:
            pdf.note(note)


def _write_verification(pdf: ReportPDF, content: ReportContent) -> None:
    verification = content.verification
    pdf.heading("Verification")
    pdf.paragraph(figures_checked(verification))
    for line in disagreements(verification):
        pdf.note(line)
    if setup := content.setup:
        pdf.heading("Set-up")
        pdf.paragraph(f'This analysis ran with the set-up "{setup.name}".')
        if setup.instructions:
            pdf.paragraph("Its instructions to the analyst:")
            pdf.note(setup.instructions)
        if limits := setup_limits(setup):
            pdf.paragraph(limits)
    pdf.paragraph(f"Model: {content.model}", size=8, colour=_MUTED)


def _references(evidence_ids: list[str]) -> str:
    return f"  [{', '.join(evidence_ids)}]" if evidence_ids else ""

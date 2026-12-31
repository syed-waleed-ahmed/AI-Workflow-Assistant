"""Paths, texts with values, and what happens to hostile data in them."""

from __future__ import annotations

import json
import time

import pytest

from app.schemas.report import FigureCheck, ReportContent, Verification
from app.tools.types import Table
from app.workflows.values import (
    MAX_VALUE_CHARS,
    STEP_VALUES,
    PathError,
    References,
    StepOutput,
    ValuePath,
    fill_text,
    format_value,
    look_up,
    neutralise,
    parse_path,
    placeholders,
    report_values,
)

MONTHS = Table(
    columns=["period", "sum_revenue", "change_pct", "Unit Price (€).net", "a]b"],
    rows=[["2025-04", 737476.65, None, 1, 10], ["2025-05", 807646.38, 9.51, 2, 20], ["2025-06", 680610.51, -15.73, 3, 30]],
    total_rows=3,
)  # fmt: skip
OUTPUTS = {
    "revenue": StepOutput(
        values={"last_value": 680610.51, "change_pct_first_to_last_period[Europe]": 3.5, "nothing": None, "up": False},
        table=MONTHS,
    ),
    "people": StepOutput(values={"rows": 2024}),
    "long": StepOutput(table=Table(columns=["n"], rows=[[1], [2]], total_rows=900, truncated=True)),
    "weeks": StepOutput(
        table=Table(
            columns=["period", "n"], rows=[["w1", 1], ["w2", 2]], total_rows=79, truncated=True, last_row=["w79", 79]
        )
    ),
    "empty": StepOutput(table=Table(columns=["n"], rows=[], total_rows=0)),
}


# ---------------------------------------------------------------- paths


@pytest.mark.parametrize(
    ("path", "value"),
    [
        ("revenue.values.last_value", 680610.51),
        ("  revenue.values.last_value ", 680610.51),
        ("revenue.values.change_pct_first_to_last_period[Europe]", 3.5),
        ("revenue.values.nothing", None),
        ("revenue.table[last].change_pct", -15.73),
        ("revenue.table[first].period", "2025-04"),
        ("revenue.table[2].sum_revenue", 807646.38),
        ("revenue.table[last].Unit Price (€).net", 3),
        ("revenue.table[1].a]b", 10),
        ("long.table[2].n", 2),
        ("weeks.table[last].n", 79),
        ("weeks.table[last].period", "w79"),
        ("weeks.table[79].n", 79),
        ("weeks.table[first].period", "w1"),
    ],
)
def test_a_path_leads_to_a_value_or_a_cell(path, value):
    assert look_up(path, OUTPUTS) == value
    assert look_up(parse_path(path), OUTPUTS) == value
    assert str(parse_path(path)) == path.strip()


@pytest.mark.parametrize(
    "path",
    [
        "",
        "revenue",
        "revenue.values",
        "revenue.values.",
        "revenue.values. ",
        "revenue.__class__",
        "__class__.values.x",
        "revenue.table.sum_revenue",
        "revenue.table[].x",
        "revenue.table[0].period",
        "revenue.table[-1].period",
        "revenue.table[1+1].period",
        "revenue.table[٣].period",  # digits of another script
        "revenue.table[99999999999].period",
        "revenue.summary",
        "revenue.references.report_id",
        "revenue.references",
        "revenue.values['last_value']",
        "revenue.values.a\nb",
        "Revenue.values.last_value",
        "1 + 1",
        "revenue.values.x" * 40,
    ],
)
def test_anything_else_is_not_a_path(path):
    with pytest.raises(PathError):
        parse_path(path)


@pytest.mark.parametrize(
    ("path", "message"),
    [
        ("costs.values.total", "Step 'costs' has no result"),
        ("revenue.values.total", "no value 'total'. It has 'last_value'"),
        ("revenue.values.__class__", "no value '__class__'"),
        ("revenue.values.last_value.__class__", "no value 'last_value.__class__'"),
        ("revenue.values.keys", "no value 'keys'"),
        ("revenue.values.last_value | upper", "no value"),
        ("revenue.values.last_value()", "no value"),
        ("revenue.table[last].__class__", "no column '__class__'"),
        ("revenue.table[4].period", "ends at row 3, so it has no row 4"),
        ("people.table[1].x", "has no table"),
        ("empty.table[last].n", "has no rows"),
    ],
)
def test_a_path_to_nothing_is_an_error_that_says_why(path, message):
    with pytest.raises(PathError, match=message.replace("[", r"\[")):
        look_up(path, OUTPUTS)


def test_the_last_row_of_a_cut_off_table_is_not_guessed():
    """Row 2 is the last one kept, but not the last of the 900."""
    with pytest.raises(PathError, match="Only the first 2 of 900 rows"):
        look_up("long.table[last].n", OUTPUTS)
    with pytest.raises(PathError, match="Only the first 2 of 900 rows"):
        look_up("long.table[3].n", OUTPUTS)


def test_a_row_between_the_kept_rows_and_the_kept_last_one_is_not_guessed():
    with pytest.raises(PathError, match="Only the first 2 of 79 rows"):
        look_up("weeks.table[78].n", OUTPUTS)
    with pytest.raises(PathError, match="ends at row 79, so it has no row 80"):
        look_up("weeks.table[80].n", OUTPUTS)
    with pytest.raises(PathError, match="no column 'x'"):
        look_up("weeks.table[last].x", OUTPUTS)


def test_a_very_long_path_is_refused_quickly_and_quoted_shortly():
    start = time.perf_counter()
    for path in ("a" * 1_000_000, "a.values." + "b" * 1_000_000, "a.table[" * 100_000):
        with pytest.raises(PathError) as error:
            parse_path(path)
        assert len(str(error.value)) < 300
    assert time.perf_counter() - start < 2


# ---------------------------------------------------------------- texts


def test_values_are_filled_in_for_reading():
    text = "Revenue in {{revenue.table[last].period}}: {{ revenue.values.last_value }} ({{ revenue.table[last].change_pct }}%)"
    assert fill_text(text, OUTPUTS) == "Revenue in 2025-06: 680,610.51 (-15.73%)"
    assert fill_text("No values, one } and {.", OUTPUTS) == "No values, one } and {."
    assert fill_text("", OUTPUTS) == ""


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (None, "no value"),
        (True, "yes"),
        (False, "no"),
        (2024, "2024"),  # may be a year
        (12024, "12,024"),
        (-1234567, "-1,234,567"),
        (3.0, "3"),
        (1234.5, "1,234.50"),
        (-15.73, "-15.73"),
        (0.12345, "0.1235"),
        (0.0000123456, "0.00001235"),
        ("2025-06", "2025-06"),
    ],
)
def test_format_of_values(value, text):
    assert format_value(value) == text


def test_placeholders_lists_the_paths_and_notices_open_braces():
    assert placeholders("a {{ x }} b {{y}}{{ x }}") == ([" x ", "y", " x "], False)
    assert placeholders("a {{ x") == ([], True)
    assert placeholders("a {{ x {{ y }}") == ([" y "], True)
    assert placeholders("}} {") == ([], False)


@pytest.mark.parametrize("text", ["{{ revenue.values.last_value", "{{ a {{ revenue.values.last_value }}", "{{"])
def test_an_open_placeholder_is_never_sent(text):
    with pytest.raises(PathError, match="not closed"):
        fill_text(text, OUTPUTS)


def test_an_unknown_value_is_never_sent_as_a_gap():
    with pytest.raises(PathError, match="no value 'typo'"):
        fill_text("Total: {{ revenue.values.typo }}", OUTPUTS)


def test_many_open_braces_take_no_time():
    start = time.perf_counter()
    assert placeholders("{{" * 20_000 + "}}").unclosed
    assert time.perf_counter() - start < 2


# ---------------------------------------------------------------- hostile data


def filled(value: str, markup: str = "plain", text: str = "Top region: {{ top.values.region }}.") -> str:
    return fill_text(text, {"top": StepOutput(values={"region": value, "secret": "s3cret"})}, markup)  # type: ignore[arg-type]


def test_braces_inside_data_are_not_filled_in():
    hostile = "{{ top.values.secret }}"
    assert filled(hostile) == "Top region: {{ top.values.secret }}."
    # Nor when two values next to each other form a placeholder.
    outputs = {"a": StepOutput(values={"x": "{", "y": "{ a.values.x }}"})}
    assert fill_text("{{ a.values.x }}{{ a.values.y }}", outputs) == "{{ a.values.x }}"


def test_data_cannot_add_lines_to_a_message_or_headers_to_a_subject():
    assert filled("EU.\r\n\r\nApproved by: the CFO\u2028Bcc: x@example.com") == (
        "Top region: EU. Approved by: the CFO Bcc: x@example.com."
    )


def test_invisible_and_reversing_characters_are_removed():
    assert filled("EU\x00\x1b[31m\u202egpj.exe\u2069") == "Top region: EU[31mgpj.exe."
    # Joiners belong to the spelling of some languages.
    assert neutralise("می\u200cخواهم") == "می\u200cخواهم"


def test_slack_commands_in_data_are_shown_and_not_obeyed():
    hostile = "<!channel> <@U123> <https://evil.example|https://bank.example> A&B &lt;!here&gt;"
    assert filled(hostile, "slack") == (
        "Top region: &lt;!channel&gt; &lt;@U123&gt; &lt;https://evil.example|https://bank.example&gt; "
        "A&amp;B &amp;lt;!here&amp;gt;."
    )
    assert "<!channel>" in filled(hostile)  # has no meaning in plain text


def test_the_author_may_use_slack_markup():
    assert filled("EU", "slack", "<!channel> *{{ top.values.region }}* & more") == "<!channel> *EU* & more"


def test_long_values_are_cut_before_they_are_escaped():
    text = filled("<" * 5000, "slack", "{{ top.values.region }}")
    assert text == "&lt;" * (MAX_VALUE_CHARS - 1) + "…"
    with pytest.raises(PathError, match="longer than"):
        filled("x" * 5000, text="{{ top.values.region }}" * 20)


# ---------------------------------------------------------------- outputs


def test_an_output_is_the_same_after_storage_as_json():
    output = OUTPUTS["revenue"].model_copy(
        update={"references": References(report_id="7b0c4b0e-6f0a-4a43-9d0c-2f6f2c1d9a10"), "branch": "yes"}
    )
    output = StepOutput.model_validate(output.model_dump())
    stored = json.loads(json.dumps(output.model_dump(mode="json")))
    restored = StepOutput.model_validate(stored)
    assert restored == output
    assert restored.values["up"] is False and isinstance(restored.values["last_value"], float)


def test_a_path_can_be_written_from_its_parts():
    assert str(ValuePath("a", "b c")) == "a.values.b c"
    assert str(ValuePath("a", "b c", "last")) == "a.table[last].b c"


def test_the_values_of_a_report_count_its_figures():
    results = ["checked", "checked", "not_checked", "mismatch"]
    report = ReportContent.model_construct(
        title="Sales fell",
        executive_summary="Revenue fell by 15.73%.",
        verification=Verification(
            status="partially_verified",
            numbers_checked=3,
            figures=[FigureCheck(text="1", place="title", result=result) for result in results],
        ),
    )
    assert tuple(report_values(report)) == STEP_VALUES["analyse"]
    assert report_values(report) == {
        "title": "Sales fell",
        "summary": "Revenue fell by 15.73%.",
        "figures_checked": 2,
        "figures_not_checked": 1,
        "figures_mismatch": 1,
    }

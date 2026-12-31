"""Numbers and dates in the notations of different countries.

The report's number check compares what the model states with what the tools computed. It cannot
notice that a file was misread, so a wrong separator or day order has to be caught here.
"""

from __future__ import annotations

import pandas as pd
import pytest

from app.utils.file_validation import ParsedFile, parse_upload
from tests.conftest import make_xlsx


def parse(content: str | bytes, name: str = "t.csv") -> ParsedFile:
    raw = content.encode() if isinstance(content, str) else content
    return parse_upload(name, raw, sheet=None, max_rows=5000, max_columns=20, max_cells=50_000)


def column(values: list[str], *, delimiter: str = ";", name: str = "value") -> ParsedFile:
    quote = '"' if delimiter == "," else ""
    lines = [f"id{delimiter}{name}"]
    lines += [f"r{index}{delimiter}{quote}{value}{quote}" for index, value in enumerate(values)]
    return parse("\n".join(lines) + "\n")


def notes_about(parsed: ParsedFile, name: str = "value") -> str:
    return " ".join(note for note in parsed.notes if f"'{name}'" in note)


# ---------------------------------------------------------------- numbers


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        (["12,50", "8,90", "100,00"], [12.5, 8.9, 100.0]),
        (["1.234,56", "2.500,00", "12.000,10"], [1234.56, 2500.0, 12000.1]),
        (["1.250.000", "980.000", "2.100.500"], [1250000, 980000, 2100500]),
        (["€ 12,50", "€ 1.008,90", "€ 100"], [12.5, 1008.9, 100.0]),
        (["1 234,56", "2\u00a0500,00", "12\u202f000,10"], [1234.56, 2500.0, 12000.1]),
        (["45,5%", "8%", "12,25%"], [45.5, 8.0, 12.25]),
        (["(300,25)", "25,00", "-1,5"], [-300.25, 25.0, -1.5]),
        (["0,125", "0,250", "0,500"], [0.125, 0.25, 0.5]),
    ],
)
def test_decimal_commas(values, expected):
    parsed = column(values)
    assert parsed.frame["value"].tolist() == expected
    assert "decimal comma" in notes_about(parsed)


def test_decimal_commas_in_a_comma_separated_file():
    parsed = column(["12,50", "1.008,90", "100,00"], delimiter=",")
    assert parsed.frame["value"].tolist() == [12.5, 1008.9, 100.0]


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        (["$1,234.56", "$2,500.00", "$80.00"], [1234.56, 2500.0, 80.0]),
        (["1,250", "3,400", "12,000"], [1250, 3400, 12000]),
        (["1,250,000", "980,000", "15"], [1250000, 980000, 15]),
        (["₹1,00,000.50", "₹12,50,000.00", "₹900.00"], [100000.5, 1250000.0, 900.0]),
    ],
)
def test_decimal_points(values, expected):
    parsed = column(values, delimiter=",")
    assert parsed.frame["value"].tolist() == expected
    assert "decimal comma" not in notes_about(parsed)


def test_thousands_points_are_recognised_from_another_column():
    """ "1.250" alone could be either; a second column with "12,50" settles it."""
    parsed = parse("sku;stock;price\na;1.250;12,50\nb;3.400;8,90\nc;12.000;100,00\n")
    assert parsed.frame["stock"].tolist() == [1250, 3400, 12000]
    assert parsed.frame["price"].tolist() == [12.5, 8.9, 100.0]


def test_thousands_points_next_to_small_numbers():
    parsed = parse("sku;stock;price\na;950;12,50\nb;3.400;8,90\nc;12;100,00\n")
    assert parsed.frame["stock"].tolist() == [950, 3400, 12]


def test_an_undecidable_column_is_read_like_the_delimiter_suggests_and_says_so():
    """Spreadsheets write semicolons where the comma is the decimal separator."""
    parsed = column(["1.250", "3.400", "12.000"])
    assert parsed.frame["value"].tolist() == [1250, 3400, 12000]
    assert "thousands" in notes_about(parsed)


def test_decimal_points_in_a_semicolon_file_stay_decimal_points():
    parsed = parse("sku;weight;length\na;1.250;12.5\nb;3.400;8.75\nc;2.125;100.0\n")
    assert parsed.frame["weight"].tolist() == [1.25, 3.4, 2.125]
    assert parsed.frame["length"].tolist() == [12.5, 8.75, 100.0]


def test_three_decimals_in_a_comma_separated_file_stay_decimals():
    frame = parse("sku,weight\na,1.250\nb,3.400\n").frame
    assert frame["weight"].tolist() == [1.25, 3.4]


def test_thousands_points_beside_quoted_decimal_commas_in_a_comma_separated_file():
    """The stock was read as 1.25, 3.4 and 12: nothing kept its text, because the cells are split by commas."""
    parsed = parse('sku,stock,price\na,1.250,"12,50"\nb,3.400,"8,90"\nc,12.000,"100,00"\n')
    assert parsed.frame["stock"].tolist() == [1250, 3400, 12000]
    assert parsed.frame["price"].tolist() == [12.5, 8.9, 100.0]
    assert "'1.250' is 1250" in notes_about(parsed, "stock")


def test_decimal_points_beside_quoted_decimal_commas_stay_decimal_points():
    parsed = parse('sku,weight,price\na,1.25,"12,50"\nb,0.4,"8,90"\n')
    assert parsed.frame["weight"].tolist() == [1.25, 0.4] and parsed.frame["price"].tolist() == [12.5, 8.9]


@pytest.mark.parametrize(
    ("content", "shown"),
    [
        ("sku\tweight\na\t1.250\nb\t3.400\n", "'1.250' is 1.25"),
        ('sku,stock\na,"1,250"\nb,"3,400"\n', "'1,250' is 1250"),
    ],
)
def test_an_undecidable_column_read_with_a_decimal_point_says_so_too(content, shown):
    """Only the reading with a decimal comma was explained; this one came without a word or with "read as numbers"."""
    note = notes_about(parse(content), content.split("\n")[0][4:])
    assert shown in note and note.endswith(
        "because a point is read as the decimal mark and a comma as a thousands separator where a file shows "
        "nothing else. Please check this, the file does not settle it."
    )


@pytest.mark.parametrize(
    "content",
    [
        "sku\tweight\na\t1.250\nb\t3.4\n",  # "3.4" is no thousand
        "sku\tweight\na\t1.250\nb\t0.400\n",  # and neither is "0.400"
        "sku\tweight\tlength\na\t1.250\t12.5\nb\t3.400\t8.75\n",  # the other column shows the notation
        "sku\tstock\na\t1250\nb\t3400\n",  # nothing to assume
        "sku,weight\na,1.250\nb,3.400\n",  # a point between commas is a decimal point
    ],
)
def test_a_column_whose_notation_is_shown_carries_no_such_note(content):
    assert "does not settle it" not in " ".join(parse(content).notes)


def test_a_column_that_mixes_both_notations_is_not_guessed():
    parsed = column(["12,50", "8.90", "100,00", "7.25"])
    assert not pd.api.types.is_numeric_dtype(parsed.frame["value"])
    assert "mixes" in notes_about(parsed)


def test_missing_cells_stay_missing():
    parsed = column(["12,50", "", "NULL", "100,00"])
    values = parsed.frame["value"]
    assert values.isna().tolist() == [False, True, True, False] and values.sum() == 112.5


def test_text_numbers_in_a_workbook():
    frame = pd.DataFrame({"sku": ["a", "b"], "price": ["12,50", "1.008,90"], "stock": [5, 7]})
    parsed = parse(make_xlsx({"Sheet1": frame}), "t.xlsx")
    assert parsed.frame["price"].tolist() == [12.5, 1008.9] and parsed.frame["stock"].tolist() == [5, 7]


def test_numbers_beyond_64_bits_do_not_change_sign():
    parsed = column(["123,456,789,012,345,678,901", "1,000"], delimiter=",")
    assert parsed.frame["value"].tolist() == pytest.approx([1.2345678901234568e20, 1000])


@pytest.mark.parametrize("values", [["1.2.3", "2.0.1", "3.1.4"], ["10.0.0.1", "10.0.0.2", "192.168.1.1"]])
def test_versions_and_addresses_stay_text(values):
    frame = column(values).frame
    assert not pd.api.types.is_numeric_dtype(frame["value"])
    assert not pd.api.types.is_datetime64_any_dtype(frame["value"])


# ---------------------------------------------------------------- dates

DAYS = pd.date_range("2026-01-01", periods=90, freq="D")


@pytest.mark.parametrize(
    "written",
    ["%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%d/%m/%y", "%d.%m.%y", "%d/%m/%Y %H:%M", "%d.%m.%Y %H:%M:%S"],
)
@pytest.mark.parametrize("start", [0, 14])
def test_day_first_dates(written, start):
    """Three months of days. Before, 33 of 90 landed in another month."""
    days = DAYS[start:]
    parsed = column([day.strftime(written) for day in days])
    assert parsed.frame["value"].tolist() == days.tolist()
    assert "day first" in notes_about(parsed)


@pytest.mark.parametrize("written", ["%m/%d/%Y", "%m-%d-%Y", "%m/%d/%y", "%m/%d/%Y %I:%M %p"])
def test_month_first_dates(written):
    parsed = column([day.strftime(written) for day in DAYS], delimiter=",")
    assert parsed.frame["value"].tolist() == DAYS.tolist()
    assert "month first" in notes_about(parsed)


@pytest.mark.parametrize("written", ["%Y-%m-%d", "%Y/%m/%d", "%d %b %Y", "%B %d, %Y", "%Y-%m-%dT%H:%M:%S"])
def test_dates_that_need_no_guess_carry_no_order_note(written):
    parsed = column([day.strftime(written) for day in DAYS], delimiter=",")
    assert parsed.frame["value"].tolist() == DAYS.tolist()
    assert "first" not in notes_about(parsed)


MONTHS = pd.date_range("2023-01-01", periods=24, freq="MS")


@pytest.mark.parametrize("written", ["%b-%y", "%B-%y", "%b '%y", "%b'%y"])
@pytest.mark.parametrize("name", ["t.csv", "t.xlsx"])
def test_months_with_a_short_year_keep_their_year(written, name):
    """Excel writes a month as "Jan-23". Read as a day, January 2023 and January 2024 became one month."""
    labels = [month.strftime(written) for month in MONTHS]
    if name == "t.xlsx":
        parsed = parse(make_xlsx({"S": pd.DataFrame({"value": labels})}), name)
    else:
        parsed = column(labels, delimiter=",")
    assert parsed.frame["value"].tolist() == MONTHS.tolist()
    assert f"('{labels[0]}' is January 2023)" in notes_about(parsed)


def test_months_with_a_short_year_from_the_last_century():
    parsed = column(["Dec-98", "Dec-99", "Jan-00", "Jan-01"], delimiter=",")
    assert parsed.frame["value"].dt.year.tolist() == [1998, 1999, 2000, 2001]


def test_a_total_under_the_months_is_left_empty_and_counted():
    labels = [month.strftime("%b-%y") for month in MONTHS]
    parsed = column([*labels, "Total"], delimiter=",")
    assert parsed.frame["value"].tolist()[:-1] == MONTHS.tolist() and pd.isna(parsed.frame["value"].iloc[-1])
    assert "1 value could not be parsed" in notes_about(parsed)


@pytest.mark.parametrize(
    "values",
    [
        ["January", "February", "March", "April"],
        ["23-Jan", "24-Jan", "25-Jan", "26-Jan"],
        ["January 5", "January 6", "March 7", "March 8"],
        ["Mon 5 Jan", "Tue 6 Jan", "Wed 7 Jan"],
        ["10:30:00", "11:45:00", "12:15:30"],
        ["10:30 AM", "11:45 AM", "12:15 PM"],
    ],
)
def test_labels_without_a_year_stay_text(values):
    """pandas fills in the year 1, or today's date for a time of day."""
    parsed = column(values, delimiter=",")
    assert parsed.frame["value"].tolist() == values
    assert not notes_about(parsed)


def test_the_first_year_of_the_calendar_is_kept_when_it_is_written():
    """Some systems export it for "no date"."""
    parsed = column(["0001-01-01", "2026-03-05", "2026-03-06"], delimiter=",")
    assert parsed.frame["value"].dt.year.tolist() == [1, 2026, 2026]


def test_one_late_day_decides_the_whole_column():
    parsed = column(["05/03/2026", "06/03/2026", "07/03/2026", "13/03/2026"], delimiter=",")
    assert parsed.frame["value"].dt.month.tolist() == [3, 3, 3, 3]


def test_undecidable_dates_are_read_month_first_and_say_so():
    parsed = column(["05/03/2026", "06/03/2026", "07/03/2026"], delimiter=",")
    assert parsed.frame["value"].dt.month.tolist() == [5, 6, 7]
    assert "2026-03-05" in notes_about(parsed)


def test_undecidable_dates_follow_the_decimal_comma():
    parsed = parse("date;price\n05/03/2026;12,50\n06/03/2026;8,90\n")
    assert parsed.frame["date"].dt.month.tolist() == [3, 3]


def test_undecidable_dates_follow_another_date_column():
    parsed = parse("ordered,shipped\n05/03/2026,13/03/2026\n06/03/2026,14/03/2026\n")
    assert parsed.frame["ordered"].dt.month.tolist() == [3, 3]


def test_a_column_that_mixes_both_orders_is_not_guessed():
    parsed = column(["25/03/2026", "03/25/2026", "26/03/2026", "03/26/2026"], delimiter=",")
    assert not pd.api.types.is_datetime64_any_dtype(parsed.frame["value"])
    assert "mixes" in notes_about(parsed)


def test_impossible_dates_are_left_empty_and_counted():
    days = [day.strftime("%d/%m/%Y") for day in DAYS]
    days[10] = "31/02/2026"
    parsed = column(days)
    expected = [pd.NaT if index == 10 else day for index, day in enumerate(DAYS)]
    pd.testing.assert_series_equal(parsed.frame["value"], pd.Series(expected, name="value"), check_dtype=False)
    assert "1 value could not be parsed" in notes_about(parsed)


def test_an_impossible_time_is_left_empty_instead_of_becoming_midnight():
    days = [day.strftime("%d/%m/%Y 10:30") for day in DAYS]
    days[10] = "11/01/2026 25:99"
    parsed = column(days)
    values = parsed.frame["value"]
    assert values.isna().sum() == 1 and pd.isna(values[10])
    assert values[11] == pd.Timestamp("2026-01-12 10:30")

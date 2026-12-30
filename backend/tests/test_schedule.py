"""Due times of schedules, against a calendar and the clock changes of real zones, worked out by hand.

In 2027 the clocks of Europe/Rome go forward on 28 March at 01:00 UTC (02:00 becomes 03:00) and back
on 31 October at 01:00 UTC (03:00 becomes 02:00). Those of America/New_York go forward on 14 March
at 07:00 UTC and back on 7 November at 06:00 UTC. 1 January 2027 is a Friday.
"""

from __future__ import annotations

import calendar
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from zoneinfo import ZoneInfo, available_timezones

import pytest
from pydantic import ValidationError

from app.workflows.schedule import Schedule, describe, last_run, next_run

HOUR = timedelta(hours=1)
LONGEST_GAP = {
    "hourly": timedelta(hours=2),
    "daily": timedelta(hours=49),
    "weekly": timedelta(days=8, hours=1),
    "monthly": timedelta(days=32),
}


def utc(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=UTC)


def hourly(minute: int, zone: str = "UTC") -> Schedule:
    return Schedule(frequency="hourly", minute=minute, timezone=zone)


def daily(hour: int, minute: int, zone: str = "UTC") -> Schedule:
    return Schedule(frequency="daily", hour=hour, minute=minute, timezone=zone)


def weekly(weekday: int, hour: int, minute: int, zone: str = "UTC") -> Schedule:
    return Schedule(frequency="weekly", weekday=weekday, hour=hour, minute=minute, timezone=zone)


def monthly(day: int, hour: int, minute: int, zone: str = "UTC") -> Schedule:
    return Schedule(frequency="monthly", day=day, hour=hour, minute=minute, timezone=zone)


def runs(schedule: Schedule, after: datetime, count: int) -> list[datetime]:
    found = []
    for _ in range(count):
        after = next_run(schedule, after)
        found.append(after)
    return found


def shown(schedule: Schedule, instants: list[datetime]) -> list[str]:
    """What the clocks of the schedule's zone show at these instants."""
    zone = ZoneInfo(schedule.timezone)
    return [f"{instant.astimezone(zone):%d %H:%M}" for instant in instants]


# ---------------------------------------------------------------- the calendar


def test_hourly_in_utc_and_in_rome():
    assert runs(hourly(15), utc(2026, 1, 1), 2) == [utc(2026, 1, 1, 0, 15), utc(2026, 1, 1, 1, 15)]
    assert next_run(hourly(15), utc(2026, 12, 31, 23, 15)) == utc(2027, 1, 1, 0, 15)
    assert next_run(hourly(15), utc(2028, 2, 28, 23, 59)) == utc(2028, 2, 29, 0, 15)
    # Rome is a whole number of hours from UTC, so the minute is the same there.
    assert next_run(hourly(15, "Europe/Rome"), utc(2026, 12, 31, 23, 15)) == utc(2027, 1, 1, 0, 15)
    assert next_run(hourly(0, "Europe/Rome"), utc(2027, 6, 30, 21, 30)) == utc(2027, 6, 30, 22, 0)


def test_daily_across_a_month_end_a_year_end_and_29_february():
    nine = daily(9, 0)
    assert next_run(nine, utc(2026, 1, 31, 8, 59)) == utc(2026, 1, 31, 9)
    assert next_run(nine, utc(2026, 1, 31, 9)) == utc(2026, 2, 1, 9)
    assert next_run(nine, utc(2026, 12, 31, 9)) == utc(2027, 1, 1, 9)
    assert next_run(nine, utc(2027, 2, 28, 9)) == utc(2027, 3, 1, 9)
    assert next_run(nine, utc(2028, 2, 28, 9)) == utc(2028, 2, 29, 9)
    # 09:00 in Rome is 08:00 UTC in winter and 07:00 UTC in summer.
    rome = daily(9, 0, "Europe/Rome")
    assert next_run(rome, utc(2026, 12, 31, 8)) == utc(2027, 1, 1, 8)
    assert next_run(rome, utc(2028, 2, 28, 8)) == utc(2028, 2, 29, 8)
    assert next_run(rome, utc(2027, 6, 30, 7)) == utc(2027, 7, 1, 7)
    assert next_run(rome, utc(2027, 3, 27, 8)) == utc(2027, 3, 28, 7)  # 23 hours later: the clocks went forward


def test_weekly_across_a_month_end_a_year_end_and_29_february():
    monday = weekly(0, 9, 0)
    # 30 December 2026 is a Wednesday, so the next Monday is 4 January 2027.
    assert runs(monday, utc(2026, 12, 30, 12), 2) == [utc(2027, 1, 4, 9), utc(2027, 1, 11, 9)]
    # 29 February 2028 is a Tuesday.
    assert runs(weekly(1, 9, 0), utc(2028, 2, 22, 9), 2) == [utc(2028, 2, 29, 9), utc(2028, 3, 7, 9)]
    rome = weekly(0, 9, 0, "Europe/Rome")
    assert next_run(rome, utc(2026, 12, 28, 8)) == utc(2027, 1, 4, 8)
    assert next_run(rome, utc(2027, 6, 28, 7)) == utc(2027, 7, 5, 7)  # Monday 28 June to Monday 5 July
    assert next_run(weekly(6, 23, 59), utc(2027, 1, 1)) == utc(2027, 1, 3, 23, 59)  # the first Sunday of 2027


def test_monthly_across_a_year_end_and_on_days_that_a_month_does_not_have():
    assert runs(monthly(31, 9, 0), utc(2026, 1, 1), 5) == [
        utc(2026, 1, 31, 9),
        utc(2026, 2, 28, 9),
        utc(2026, 3, 31, 9),
        utc(2026, 4, 30, 9),
        utc(2026, 5, 31, 9),
    ]
    assert next_run(monthly(31, 9, 0), utc(2028, 1, 31, 9)) == utc(2028, 2, 29, 9)
    assert runs(monthly(30, 9, 0), utc(2027, 1, 30, 9), 2) == [utc(2027, 2, 28, 9), utc(2027, 3, 30, 9)]
    assert next_run(monthly(30, 9, 0), utc(2028, 1, 30, 9)) == utc(2028, 2, 29, 9)
    assert runs(monthly(29, 9, 0), utc(2027, 1, 29, 9), 2) == [utc(2027, 2, 28, 9), utc(2027, 3, 29, 9)]
    assert next_run(monthly(29, 9, 0), utc(2028, 1, 29, 9)) == utc(2028, 2, 29, 9)
    assert next_run(monthly(1, 0, 0), utc(2026, 12, 1)) == utc(2027, 1, 1)
    # 06:30 in Rome is 05:30 UTC in winter. On 1 April the clocks are an hour further on.
    assert next_run(monthly(15, 6, 30, "Europe/Rome"), utc(2026, 12, 15, 5, 30)) == utc(2027, 1, 15, 5, 30)
    assert next_run(monthly(1, 9, 0, "Europe/Rome"), utc(2027, 3, 1, 8)) == utc(2027, 4, 1, 7)


# ---------------------------------------------------------------- clock changes


def test_a_time_that_the_clocks_skip_runs_when_they_change():
    rome = daily(2, 30, "Europe/Rome")
    assert runs(rome, utc(2027, 3, 26, 12), 4) == [
        utc(2027, 3, 27, 1, 30),  # 02:30 CET
        utc(2027, 3, 28, 1, 0),  # 02:30 does not exist: 03:00 CEST, the instant of the change
        utc(2027, 3, 29, 0, 30),  # 02:30 CEST
        utc(2027, 3, 30, 0, 30),
    ]
    new_york = daily(2, 30, "America/New_York")
    assert runs(new_york, utc(2027, 3, 12, 12), 3) == [
        utc(2027, 3, 13, 7, 30),  # 02:30 EST
        utc(2027, 3, 14, 7, 0),  # 03:00 EDT
        utc(2027, 3, 15, 6, 30),  # 02:30 EDT
    ]
    # The first and the last minute that are skipped, and the first one that exists again.
    for minute_of_day in ((2, 0), (2, 59), (3, 0)):
        assert next_run(daily(*minute_of_day, "Europe/Rome"), utc(2027, 3, 27, 12)) == utc(2027, 3, 28, 1, 0)
    assert next_run(daily(1, 59, "Europe/Rome"), utc(2027, 3, 27, 12)) == utc(2027, 3, 28, 0, 59)


def test_a_time_that_comes_twice_runs_the_first_time_only():
    rome = daily(2, 30, "Europe/Rome")
    assert runs(rome, utc(2027, 10, 29, 12), 3) == [
        utc(2027, 10, 30, 0, 30),  # 02:30 CEST
        utc(2027, 10, 31, 0, 30),  # the first 02:30, still CEST
        utc(2027, 11, 1, 1, 30),  # 02:30 CET, 25 hours later
    ]
    # At 02:10 for the second time, the 02:30 of that day is over.
    assert next_run(rome, utc(2027, 10, 31, 1, 10)) == utc(2027, 11, 1, 1, 30)
    assert next_run(daily(2, 0, "Europe/Rome"), utc(2027, 10, 30, 12)) == utc(2027, 10, 31, 0, 0)
    assert next_run(daily(2, 59, "Europe/Rome"), utc(2027, 10, 30, 12)) == utc(2027, 10, 31, 0, 59)
    assert next_run(daily(3, 0, "Europe/Rome"), utc(2027, 10, 30, 12)) == utc(2027, 10, 31, 2, 0)
    # In New York the hour from 01:00 comes twice, and 02:30 only once, in winter time.
    assert runs(daily(1, 30, "America/New_York"), utc(2027, 11, 5, 12), 3) == [
        utc(2027, 11, 6, 5, 30),  # 01:30 EDT
        utc(2027, 11, 7, 5, 30),  # the first 01:30
        utc(2027, 11, 8, 6, 30),  # 01:30 EST
    ]
    assert runs(daily(2, 30, "America/New_York"), utc(2027, 11, 5, 12), 3) == [
        utc(2027, 11, 6, 6, 30),
        utc(2027, 11, 7, 7, 30),
        utc(2027, 11, 8, 7, 30),
    ]


def test_weekly_and_monthly_on_the_day_of_a_change():
    sunday = weekly(6, 2, 30, "Europe/Rome")
    assert runs(sunday, utc(2027, 3, 21, 1, 30), 2) == [utc(2027, 3, 28, 1, 0), utc(2027, 4, 4, 0, 30)]
    # 31 October 2027 is the day on which the clocks of Rome go back. November has 30 days.
    last_day = monthly(31, 2, 30, "Europe/Rome")
    assert runs(last_day, utc(2027, 10, 1), 2) == [utc(2027, 10, 31, 0, 30), utc(2027, 11, 30, 1, 30)]
    assert next_run(monthly(28, 2, 30, "Europe/Rome"), utc(2027, 3, 1)) == utc(2027, 3, 28, 1, 0)


def test_hourly_runs_every_real_hour_through_a_change():
    rome = hourly(30, "Europe/Rome")
    forward = runs(rome, utc(2027, 3, 27, 23), 4)
    assert forward == [
        utc(2027, 3, 27, 23, 30),
        utc(2027, 3, 28, 0, 30),
        utc(2027, 3, 28, 1, 30),
        utc(2027, 3, 28, 2, 30),
    ]
    assert shown(rome, forward) == ["28 00:30", "28 01:30", "28 03:30", "28 04:30"]
    back = runs(rome, utc(2027, 10, 30, 23), 4)
    assert back == [
        utc(2027, 10, 30, 23, 30),
        utc(2027, 10, 31, 0, 30),
        utc(2027, 10, 31, 1, 30),
        utc(2027, 10, 31, 2, 30),
    ]
    assert shown(rome, back) == ["31 01:30", "31 02:30", "31 02:30", "31 03:30"]
    new_york = hourly(30, "America/New_York")
    forward = runs(new_york, utc(2027, 3, 14, 5), 3)
    assert forward == [utc(2027, 3, 14, 5, 30), utc(2027, 3, 14, 6, 30), utc(2027, 3, 14, 7, 30)]
    assert shown(new_york, forward) == ["14 00:30", "14 01:30", "14 03:30"]
    back = runs(new_york, utc(2027, 11, 7, 4), 4)
    assert back == [utc(2027, 11, 7, 4, 30), utc(2027, 11, 7, 5, 30), utc(2027, 11, 7, 6, 30), utc(2027, 11, 7, 7, 30)]
    assert shown(new_york, back) == ["07 00:30", "07 01:30", "07 01:30", "07 02:30"]


def test_hourly_where_the_zone_is_not_a_whole_number_of_hours_from_utc():
    # Kathmandu is 5 hours 45 minutes ahead, all year.
    assert runs(hourly(0, "Asia/Kathmandu"), utc(2027, 1, 1), 2) == [utc(2027, 1, 1, 0, 15), utc(2027, 1, 1, 1, 15)]
    assert next_run(hourly(30, "Asia/Kathmandu"), utc(2027, 7, 1, 12)) == utc(2027, 7, 1, 12, 45)


@pytest.mark.parametrize(
    ("minute", "forward", "back"),
    [
        # Forward, 02:00 to 02:29 are skipped. Back, 01:30 to 01:59 come twice.
        (0, ["01:00", "03:00"], ["01:00", "02:00"]),
        (15, ["01:15", "03:15"], ["01:15", "02:15"]),
        # 02:30 and 02:45 come half an hour after 01:30 and 01:45, and so does the second 01:30 and 01:45.
        (30, ["01:30", "03:30"], ["01:30", "02:30"]),
        (45, ["01:45", "03:45"], ["01:45", "02:45"]),
    ],
)
def test_hourly_through_a_change_of_half_an_hour(minute, forward, back):
    """Lord Howe is 10:30 ahead of UTC in winter and 11:00 in summer.

    On 3 October 2027 at 02:00 the clocks go to 02:30, and on 4 April at 02:00 back to 01:30. Whatever
    the minute, one run is an hour and a half after the one before it, and all others an hour.
    """
    lord_howe = hourly(minute, "Australia/Lord_Howe")
    zone = ZoneInfo("Australia/Lord_Howe")
    for month, day, expected in ((10, 3, forward), (4, 4, back)):
        found = runs(lord_howe, datetime(2027, month, day, 0, 50, tzinfo=zone), 3)
        assert shown(lord_howe, found[:2]) == [f"{day:02d} {clock}" for clock in expected]
        assert [later - earlier for earlier, later in pairwise(found)] == [1.5 * HOUR, HOUR]


@pytest.mark.parametrize(
    ("zone", "around"),
    [
        ("Australia/Lord_Howe", utc(2027, 10, 2, 15, 30)),
        ("Australia/Lord_Howe", utc(2027, 4, 3, 15, 0)),
        ("America/Caracas", utc(2016, 5, 1, 7, 0)),  # 30 minutes forward
        ("America/Caracas", utc(2007, 12, 9, 7, 0)),  # 30 minutes back
        ("Asia/Pyongyang", utc(2015, 8, 14, 15, 0)),  # 30 minutes back
        ("Asia/Pyongyang", utc(2018, 5, 4, 15, 0)),  # 30 minutes forward
        ("Asia/Kathmandu", utc(1985, 12, 31, 18, 30)),  # 15 minutes forward
        ("Pacific/Apia", utc(2011, 12, 30, 10, 0)),  # a whole day forward
        ("Europe/Rome", utc(2027, 3, 28, 1, 0)),
        ("Europe/Rome", utc(2027, 10, 31, 1, 0)),
    ],
)
def test_hourly_runs_are_never_less_than_one_hour_and_never_two_hours_apart(zone, around):
    for minute in range(0, 60, 5):
        schedule = hourly(minute, zone)
        found = runs(schedule, around - timedelta(hours=6), 12)
        local = [instant.astimezone(ZoneInfo(zone)) for instant in found]
        assert all((instant.minute, instant.second) == (minute, 0) for instant in local), (minute, local)
        gaps = [later - earlier for earlier, later in pairwise(found)]
        assert all(HOUR <= gap < 2 * HOUR for gap in gaps), (minute, gaps)


def test_a_day_that_a_zone_does_not_have():
    """Samoa went from 10 hours behind UTC to 14 hours ahead: 29 December 2011 was followed by the 31st."""
    change = utc(2011, 12, 30, 10)  # midnight between the two
    assert runs(daily(9, 0, "Pacific/Apia"), utc(2011, 12, 28, 20), 3) == [
        utc(2011, 12, 29, 19),  # the 29th at 09:00
        change,  # the 30th at 09:00 does not exist
        utc(2011, 12, 30, 19),  # the 31st at 09:00
    ]
    # 30 December 2011 would have been a Friday.
    assert runs(weekly(4, 9, 0, "Pacific/Apia"), utc(2011, 12, 20), 3) == [
        utc(2011, 12, 23, 19),
        change,
        utc(2012, 1, 5, 19),
    ]
    assert runs(monthly(30, 9, 0, "Pacific/Apia"), utc(2011, 11, 1), 3) == [
        utc(2011, 11, 30, 19),
        change,
        utc(2012, 1, 29, 19),
    ]
    assert runs(hourly(15, "Pacific/Apia"), utc(2011, 12, 30, 9), 2) == [
        utc(2011, 12, 30, 9, 15),
        utc(2011, 12, 30, 10, 15),
    ]


# ---------------------------------------------------------------- strictness and the way back


SOME = [
    hourly(15, "Europe/Rome"),
    daily(2, 30, "Europe/Rome"),
    weekly(6, 2, 30, "America/New_York"),
    monthly(31, 9, 0, "Australia/Lord_Howe"),
]


@pytest.mark.parametrize("schedule", SOME, ids=lambda schedule: schedule.frequency)
def test_the_next_run_is_strictly_later_also_when_the_time_given_is_due(schedule):
    due = next_run(schedule, utc(2027, 3, 1))
    assert due > utc(2027, 3, 1)
    assert next_run(schedule, due) > due
    assert next_run(schedule, due - timedelta(microseconds=1)) == due
    # The answer is in UTC whatever zone the question came in.
    asked_in_rome = next_run(schedule, due.astimezone(ZoneInfo("Europe/Rome")))
    assert asked_in_rome == next_run(schedule, due) and asked_in_rome.tzinfo is UTC


@pytest.mark.parametrize("schedule", SOME, ids=lambda schedule: schedule.frequency)
def test_the_last_run_is_the_one_before_the_next(schedule):
    found = runs(schedule, utc(2027, 3, 1), 30)
    for earlier, later in pairwise(found):
        assert last_run(schedule, later) == later
        assert last_run(schedule, later - timedelta(microseconds=1)) == earlier
        assert last_run(schedule, earlier + (later - earlier) / 2) == earlier
    assert last_run(daily(9, 0, "Europe/Rome"), utc(2031, 7, 1, 12)) == utc(2031, 7, 1, 7)
    assert last_run(hourly(15, "Europe/Rome"), utc(2031, 7, 1, 12)) == utc(2031, 7, 1, 11, 15)
    assert last_run(monthly(31, 9, 0), utc(2027, 3, 1)) == utc(2027, 2, 28, 9)


def test_a_time_without_a_zone_is_refused():
    with pytest.raises(ValueError, match="aware"):
        next_run(daily(9, 0), datetime(2027, 1, 1))


# ---------------------------------------------------------------- every kind of zone


def exists(zone: ZoneInfo, wall: datetime) -> bool:
    readings = (wall.replace(tzinfo=zone, fold=fold).astimezone(UTC) for fold in (0, 1))
    return any(reading.astimezone(zone).replace(tzinfo=None) == wall for reading in readings)


def is_its_day(schedule: Schedule, day: date) -> bool:
    if schedule.weekday is not None:
        return day.weekday() == schedule.weekday
    if schedule.day is not None:
        return day.day == min(schedule.day, calendar.monthrange(day.year, day.month)[1])
    return True


def check_the_clock(schedule: Schedule, zone: ZoneInfo, due: datetime) -> None:
    """A run shows the time of the schedule, unless that time does not exist on its day."""
    local = due.astimezone(zone)
    if schedule.frequency == "hourly":
        assert (local.minute, local.second) == (schedule.minute, 0), (schedule, due)
        return
    if (local.hour, local.minute, local.second) == (schedule.hour, schedule.minute, 0) and is_its_day(
        schedule, local.date()
    ):
        return
    # Then the clocks jumped over it. They may have jumped over midnight too.
    days = [day for day in (local.date(), local.date() - timedelta(days=1)) if is_its_day(schedule, day)]
    assert schedule.hour is not None
    skipped = [
        day for day in days if not exists(zone, datetime(day.year, day.month, day.day, schedule.hour, schedule.minute))
    ]
    assert skipped, (schedule, due, local)


def test_four_hundred_runs_in_forty_zones():
    names = sorted(available_timezones())
    names = names[:: len(names) // 40]
    assert len(names) >= 40
    for name in names:
        zone = ZoneInfo(name)
        for schedule in (hourly(30, name), daily(2, 30, name), weekly(6, 2, 30, name), monthly(31, 2, 30, name)):
            before = utc(2026, 1, 1)
            for number in range(400):
                due = next_run(schedule, before)
                assert due > before, (schedule, before, due)
                check_the_clock(schedule, zone, due)
                if number:
                    assert due - before <= LONGEST_GAP[schedule.frequency], (schedule, before, due)
                before = due


# ---------------------------------------------------------------- the model


@pytest.mark.parametrize(
    "fields",
    [
        {"frequency": "hourly", "minute": 15, "hour": 9},
        {"frequency": "hourly", "minute": 15, "weekday": 0},
        {"frequency": "hourly", "minute": 15, "day": 1},
        {"frequency": "daily", "minute": 0},
        {"frequency": "daily", "minute": 0, "hour": 9, "weekday": 0},
        {"frequency": "daily", "minute": 0, "hour": 9, "day": 1},
        {"frequency": "weekly", "minute": 0, "hour": 9},
        {"frequency": "weekly", "minute": 0, "weekday": 0},
        {"frequency": "weekly", "minute": 0, "hour": 9, "weekday": 0, "day": 1},
        {"frequency": "monthly", "minute": 0, "hour": 9},
        {"frequency": "monthly", "minute": 0, "day": 1},
        {"frequency": "monthly", "minute": 0, "hour": 9, "day": 1, "weekday": 0},
        {"frequency": "yearly", "minute": 0, "hour": 9},
        {"frequency": "daily", "hour": 9},
        {"frequency": "daily", "minute": 60, "hour": 9},
        {"frequency": "daily", "minute": -1, "hour": 9},
        {"frequency": "daily", "minute": 0, "hour": 24},
        {"frequency": "weekly", "minute": 0, "hour": 9, "weekday": 7},
        {"frequency": "monthly", "minute": 0, "hour": 9, "day": 0},
        {"frequency": "monthly", "minute": 0, "hour": 9, "day": 32},
        {"frequency": "daily", "minute": 0, "hour": 9, "cron": "0 9 * * *"},
    ],
)
def test_fields_that_do_not_fit_are_refused(fields):
    with pytest.raises(ValidationError):
        Schedule(**{"timezone": "UTC", **fields})


@pytest.mark.parametrize(
    "zone", ["", "Mars/Olympus_Mons", "europe/rome", "Europe/Rome ", "Europe", "../UTC", "/etc/localtime", "UTC\0", 1]
)
def test_a_zone_that_is_not_known_is_refused(zone):
    with pytest.raises(ValidationError):
        Schedule(frequency="daily", minute=0, hour=9, timezone=zone)


def test_a_schedule_without_a_zone_is_refused_and_one_cannot_be_changed():
    with pytest.raises(ValidationError):
        Schedule(frequency="daily", minute=0, hour=9)
    schedule = daily(9, 0)
    with pytest.raises(ValidationError):
        schedule.hour = 10
    assert Schedule.model_validate(schedule.model_dump(mode="json")) == schedule


def test_what_a_schedule_is_called():
    assert describe(hourly(15, "Europe/Rome")) == "every hour at :15 (Europe/Rome)"
    assert describe(hourly(5)) == "every hour at :05 (UTC)"
    assert describe(daily(9, 0, "Europe/Rome")) == "every day at 09:00 (Europe/Rome)"
    assert describe(weekly(0, 9, 0, "Europe/Rome")) == "every Monday at 09:00 (Europe/Rome)"
    assert describe(weekly(6, 23, 5, "Asia/Kathmandu")) == "every Sunday at 23:05 (Asia/Kathmandu)"
    assert describe(monthly(31, 9, 0, "Europe/Rome")) == "on day 31 of every month at 09:00 (Europe/Rome)"

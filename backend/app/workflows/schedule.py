"""When a schedule is due.

A schedule names a wall-clock time in a time zone, so the clock changes of that zone decide what
"every day at 02:30" means on the day on which 02:30 is missing and on the day on which it comes
twice. The rules are in `next_run`. Nothing here reads a clock or a setting: the caller passes the
time, and the same question always has the same answer.
"""

from __future__ import annotations

import calendar
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from typing import Literal, Self
from zoneinfo import ZoneInfo, available_timezones

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Frequency = Literal["hourly", "daily", "weekly", "monthly"]

_HOUR = timedelta(hours=1)
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
# What each frequency needs besides the minute. A field that it does not need must be left out.
_NEEDED: dict[Frequency, tuple[str, ...]] = {
    "hourly": (),
    "daily": ("hour",),
    "weekly": ("hour", "weekday"),
    "monthly": ("hour", "day"),
}
# No two due times are further apart than this, whatever the clocks of a zone do: the usual wait,
# a day that comes twice where a zone moved across the date line, and an hour of summer time.
_LONGEST_GAP: dict[Frequency, timedelta] = {
    "hourly": timedelta(hours=2),
    "daily": timedelta(hours=49),
    "weekly": timedelta(days=8, hours=1),
    "monthly": timedelta(days=32),
}


@lru_cache(maxsize=1)
def _known_zones() -> frozenset[str]:
    return frozenset(available_timezones())


class Schedule(BaseModel):
    """A time that comes round every hour, day, week or month, on the clocks of one time zone."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    frequency: Frequency
    minute: int = Field(ge=0, le=59)
    hour: int | None = Field(default=None, ge=0, le=23, description="Not for a schedule that runs hourly.")
    weekday: int | None = Field(default=None, ge=0, le=6, description="Only weekly: 0 is Monday, 6 is Sunday.")
    day: int | None = Field(
        default=None, ge=1, le=31, description="Only monthly. A month without this day runs on its last day."
    )
    timezone: str = Field(max_length=64, description="An IANA name, such as Europe/Rome or UTC.")

    @field_validator("timezone")
    @classmethod
    def _known_zone(cls, value: str) -> str:
        # Asked of the list and not of ZoneInfo, which looks for a file of this name: on Windows it
        # finds "europe/rome" and "Europe/Rome " too, and the same schedule would fail on Linux.
        if value not in _known_zones():
            raise ValueError("unknown time zone; use an IANA name such as Europe/Rome")
        return value

    @model_validator(mode="after")
    def _fields_fit_the_frequency(self) -> Self:
        needed = _NEEDED[self.frequency]
        for name in ("hour", "weekday", "day"):
            if name in needed and getattr(self, name) is None:
                raise ValueError(f"a schedule that runs {self.frequency} needs '{name}'")
            if name not in needed and getattr(self, name) is not None:
                raise ValueError(f"'{name}' does not belong to a schedule that runs {self.frequency}")
        return self


def next_run(schedule: Schedule, after: datetime) -> datetime:
    """The first due time strictly after `after`. Takes and returns aware datetimes in UTC.

    Times are wall-clock times in the zone of the schedule:

    - A time that the clocks skip when they go forward is due at the instant of the change: 02:30
      in Europe/Rome runs at 03:00 on that day. A zone can skip a whole day in the same way.
    - A time that comes twice when the clocks go back is due once, the first time.
    - Monthly on a day that a month does not have is due on the last day of that month.
    - Hourly is due whenever the clocks show the minute, which is once in every real hour, also
      through a clock change. Where a change is not a whole number of hours (Australia/Lord_Howe
      moves by 30 minutes), the minute can be missing from one hour, or show twice within one.
      Nothing makes up for the one that is missing, and a showing that comes less than an hour
      after another one is left out. So two runs are never less than an hour apart and never as
      much as two.
    """
    if after.utcoffset() is None:
        raise ValueError("next_run needs an aware datetime")
    after = after.astimezone(UTC)
    zone = ZoneInfo(schedule.timezone)
    if schedule.frequency == "hourly":
        return _next_hourly(zone, schedule.minute, after)
    assert schedule.hour is not None
    # An earlier day cannot be due after `after`: the clocks there already show a later time.
    for day in _days(schedule, after.astimezone(zone).date()):
        due = _first_instant(zone, datetime(day.year, day.month, day.day, schedule.hour, schedule.minute))
        if due > after:
            return due
    raise AssertionError("the days of a schedule never end")  # pragma: no cover


def last_run(schedule: Schedule, until: datetime) -> datetime:
    """The last due time that is not after `until`: the one that a run which starts late stands for."""
    span = _LONGEST_GAP[schedule.frequency]
    due = next_run(schedule, until - span)
    while due > until:  # pragma: no cover - a gap that is longer than any the zones have
        span *= 2
        due = next_run(schedule, until - span)
    while (following := next_run(schedule, due)) <= until:
        due = following
    return due


def describe(schedule: Schedule) -> str:
    """For people: "every hour at :15 (Europe/Rome)", "every day at 09:00 (Europe/Rome)",
    "every Monday at 09:00 (Europe/Rome)", "on day 31 of every month at 09:00 (Europe/Rome)"."""
    zone = f"({schedule.timezone})"
    if schedule.frequency == "hourly":
        return f"every hour at :{schedule.minute:02d} {zone}"
    time = f"{schedule.hour:02d}:{schedule.minute:02d}"
    if schedule.weekday is not None:
        return f"every {_WEEKDAYS[schedule.weekday]} at {time} {zone}"
    if schedule.day is not None:
        return f"on day {schedule.day} of every month at {time} {zone}"
    return f"every day at {time} {zone}"


def _days(schedule: Schedule, start: date) -> Iterator[date]:
    """The days on which a schedule that does not run hourly is due, from `start` or its month on."""
    if schedule.day is not None:
        year, month = start.year, start.month
        while True:
            yield date(year, month, min(schedule.day, calendar.monthrange(year, month)[1]))
            year, month = (year, month + 1) if month < 12 else (year + 1, 1)
    step = timedelta(days=1 if schedule.weekday is None else 7)
    day = start if schedule.weekday is None else start + timedelta(days=(schedule.weekday - start.weekday()) % 7)
    while True:
        yield day
        day += step


def _wall(zone: ZoneInfo, instant: datetime) -> datetime:
    """What the clocks of the zone show at an instant."""
    return instant.astimezone(zone).replace(tzinfo=None)


def _first_instant(zone: ZoneInfo, wall: datetime) -> datetime:
    """The first instant at which the clocks of the zone show `wall`, or have jumped over it."""
    early = wall.replace(tzinfo=zone).astimezone(UTC)  # read with the offset from before a change
    if _wall(zone, early) == wall:
        return early  # the time exists, and when it comes twice this is the first of the two
    # The clocks skip it. Read with the offset from after the change, it lies before the change,
    # so the change is between the two readings: the second from which the clocks show more.
    low, high = sorted((wall.replace(tzinfo=zone, fold=1).astimezone(UTC), early))
    less, more = 0, int((high - low).total_seconds())
    while more - less > 1:
        middle = (less + more) // 2
        if _wall(zone, low + timedelta(seconds=middle)) < wall:
            less = middle
        else:
            more = middle
    return low + timedelta(seconds=more)


def _next_hourly(zone: ZoneInfo, minute: int, after: datetime) -> datetime:
    due = _next_showing(zone, minute, after)
    # Left out while the minute already showed less than an hour before: see `next_run`.
    while _next_showing(zone, minute, due - _HOUR) != due:
        due = _next_showing(zone, minute, due)
    return due


def _next_showing(zone: ZoneInfo, minute: int, after: datetime) -> datetime:
    """The first instant after `after` at which the clocks of the zone show this minute and no seconds."""
    start = after
    while True:
        offset = start.astimezone(zone).utcoffset()
        assert offset is not None
        shown = start.replace(tzinfo=None) + offset
        wanted = shown.replace(minute=minute, second=0, microsecond=0)
        if wanted <= shown:
            wanted += _HOUR
        candidate = start + (wanted - shown)
        if candidate.astimezone(zone).utcoffset() == offset:
            return candidate
        # The clocks change before that. Go on from the change, at which they may show the minute.
        start = _change(zone, start, candidate, offset)
        shown = _wall(zone, start)
        if (shown.minute, shown.second) == (minute, 0):
            return start


def _change(zone: ZoneInfo, start: datetime, end: datetime, offset: timedelta) -> datetime:
    """The first second after `start` and up to `end` at which the zone has another offset than `offset`."""
    low = start.replace(microsecond=0)
    same, other = 0, int((end - low).total_seconds())
    while other - same > 1:
        middle = (same + other) // 2
        if (low + timedelta(seconds=middle)).astimezone(zone).utcoffset() == offset:
            same = middle
        else:
            other = middle
    return low + timedelta(seconds=other)

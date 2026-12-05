"""Five-field cron expressions of the scheduled rules: the desktop's grammar.

``minute hour day-of-month month day-of-week``, in the server's local time.
Each field takes ``*``, a number, a range ``a-b``, a step ``*/n``, ``a-b/n``
or ``a/n``, and comma lists of those; day of week runs 0-7, Sunday being 0
or 7. No names and no ``@daily``. When both the day of month and the day of
week are restricted, a day matching either one is a match (Vixie cron).

``apps/frontend/src/shared/utils/cron.ts`` is the desktop's copy; both test
suites run ``cron-cases.json`` next to it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta

CRON_MAX_LENGTH = 100
_FIELDS = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 7))
_NUMBER = re.compile(r"^\d{1,2}$")
#: Days a search looks ahead before deciding the schedule never fires.
_SEARCH_DAYS = 366 * 5


@dataclass(frozen=True)
class Cron:
    minutes: frozenset[int]
    hours: frozenset[int]
    days_of_month: frozenset[int]
    months: frozenset[int]
    #: 0 = Sunday … 6 = Saturday (a 7 is folded into 0).
    days_of_week: frozenset[int]
    any_day_of_month: bool
    any_day_of_week: bool


def _number(text: str, low: int, high: int) -> int | None:
    if not _NUMBER.match(text):
        return None
    value = int(text)
    return value if low <= value <= high else None


def _field(text: str, low: int, high: int) -> set[int] | None:
    values: set[int] = set()
    for part in text.split(","):
        pieces = part.split("/")
        if len(pieces) > 2:
            return None
        span, step_text = pieces[0], (pieces[1] if len(pieces) == 2 else None)
        step = 1
        if step_text is not None:
            if not _NUMBER.match(step_text) or int(step_text) < 1:
                return None
            step = int(step_text)
        if span == "*":
            start, end = low, high
        elif "-" in span:
            bounds = span.split("-")
            if len(bounds) != 2:
                return None
            first, last = _number(bounds[0], low, high), _number(bounds[1], low, high)
            if first is None or last is None or first > last:
                return None
            start, end = first, last
        else:
            first = _number(span, low, high)
            if first is None:
                return None
            # ``5/15`` is "from 5, every 15"; a bare ``5`` is 5 alone.
            start, end = first, (first if step_text is None else high)
        values.update(range(start, end + 1, step))
    return values


def parse_cron(expression: object) -> Cron | None:
    """The parsed expression, or None when this grammar does not accept it."""
    if not isinstance(expression, str):
        return None
    text = expression.strip()
    if not text or len(text) > CRON_MAX_LENGTH:
        return None
    parts = text.split()
    if len(parts) != len(_FIELDS):
        return None
    sets: list[set[int]] = []
    for part, (low, high) in zip(parts, _FIELDS, strict=True):
        values = _field(part, low, high)
        if values is None:
            return None
        sets.append(values)
    minutes, hours, days_of_month, months, raw_days = sets
    return Cron(
        minutes=frozenset(minutes),
        hours=frozenset(hours),
        days_of_month=frozenset(days_of_month),
        months=frozenset(months),
        days_of_week=frozenset(day % 7 for day in raw_days),
        any_day_of_month=parts[2] in ("*", "*/1"),
        any_day_of_week=parts[4] in ("*", "*/1"),
    )


def normalize_cron(expression: str) -> str:
    """The expression in its normal spelling: trimmed, single spaces."""
    return " ".join(expression.split())


def _js_day(moment: datetime) -> int:
    """JavaScript's getDay(): 0 is Sunday."""
    return moment.isoweekday() % 7


def matches_day(cron: Cron, moment: datetime) -> bool:
    if moment.month not in cron.months:
        return False
    dom = moment.day in cron.days_of_month
    dow = _js_day(moment) in cron.days_of_week
    if cron.any_day_of_month and cron.any_day_of_week:
        return True
    if cron.any_day_of_month:
        return dow
    if cron.any_day_of_week:
        return dom
    return dom or dow


def matches(cron: Cron, moment: datetime) -> bool:
    return (
        moment.minute in cron.minutes
        and moment.hour in cron.hours
        and matches_day(cron, moment)
    )


def last_slot_today(cron: Cron, now: datetime) -> datetime | None:
    """The latest slot at or before ``now`` on the same local day; None if none yet."""
    if not matches_day(cron, now):
        return None
    for hour in sorted(cron.hours, reverse=True):
        if hour > now.hour:
            continue
        for minute in sorted(cron.minutes, reverse=True):
            if hour == now.hour and minute > now.minute:
                continue
            return now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    return None


def next_slot(cron: Cron, after: datetime) -> datetime | None:
    """The first slot strictly after ``after``; None when none in five years."""
    hours, minutes = sorted(cron.hours), sorted(cron.minutes)
    day = after.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in range(_SEARCH_DAYS):
        current = day + timedelta(days=offset)
        if not matches_day(cron, current):
            continue
        for hour in hours:
            for minute in minutes:
                slot = current.replace(hour=hour, minute=minute)
                if slot > after:
                    return slot
    return None

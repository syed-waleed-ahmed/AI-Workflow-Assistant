"""What a sentence says about a figure: its unit and precision, the group, period and direction."""

from __future__ import annotations

import itertools
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal, NamedTuple

from app.agents.facts import RATE_WORDS, Fact, Pair, Span, parse_period

# ---------------------------------------------------------------- figures

# 1,234.5 | 12.3% | $4.2M | 1.5k | 3 percentage points
_NUMBER = re.compile(
    r"(?<![\w.])(?P<sign>[-+−]?)[$€£¥]?(?P<digits>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"(?:\s?(?P<scale>[kKmMbB](?!\w)|thousand\b|million\b|billion\b))?"
    r"(?P<percent>\s?%|[\s-]?(?:percent|per cent|percentage points?|pct|pp)\b)?"
)
_SCALES = {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "b": 1e9, "billion": 1e9}
_EVIDENCE_REF = re.compile(r"\bE\d+\b")
_SHORT_DATE = re.compile(r"\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b")
_ORDINAL = re.compile(r"\b\d+(?:st|nd|rd|th)\b")
# "significant at the 5% level", "95% confidence": conventions, not results.
_CONVENTION = re.compile(r"\b\d+(?:\.\d+)?\s?%[\s-](?:significance\s|confidence\s)?(?:level|confidence)\b")
_ABOUT = re.compile(r"\b(?:about|around|roughly|approximately|approx\.?|circa|some)\s+[$€£¥]?$|[~≈]\s?$", re.I)
_AT_LEAST = re.compile(r"\b(?:over|above|more than|exceed(?:s|ed|ing)?|at least|just over)\s+[$€£¥]?$", re.I)
_AT_MOST = re.compile(r"\b(?:under|below|less than|fewer than|nearly|almost|just under|close to)\s+[$€£¥]?$", re.I)


@dataclass(frozen=True)
class Figure:
    text: str
    value: float
    low: float  # the sizes that the wording and the digits shown allow
    high: float
    percent: bool
    signed: bool
    start: int
    end: int

    @property
    def digits(self) -> int:
        return len(re.sub(r"\D", "", self.text).strip("0")) if self.value else 1

    @property
    def is_small_count(self) -> bool:
        """ "Top 3", "two of the 4 regions": rarely a result, and too common to compare."""
        return not self.percent and self.value.is_integer() and abs(self.value) <= 12 and not self.signed


def normalise(text: str) -> str:
    """The same text, of the same length, with ordinary spaces and hyphens."""
    text = re.sub(r"[\u00a0\u2007\u2009\u200a\u202f]", " ", text)
    text = re.sub(r"[\u2010\u2011]", "-", text)
    return re.sub(r"(?<=\d) (?=\d{3}(?!\d))", ",", text)


def _blank(pattern: re.Pattern[str], text: str) -> str:
    return pattern.sub(lambda match: " " * len(match.group(0)), text)


def find_figures(text: str) -> list[Figure]:
    """The numbers of a text that may be results. Dates, years and references are not."""
    text = normalise(text)
    cleaned = text
    for period in find_periods(text):
        cleaned = cleaned[: period.start] + " " * (period.end - period.start) + cleaned[period.end :]
    for pattern in (_EVIDENCE_REF, _SHORT_DATE, _ORDINAL, _CONVENTION):
        cleaned = _blank(pattern, cleaned)
    found = []
    for match in _NUMBER.finditer(cleaned):
        raw = match.group("digits").replace(",", "")
        scale = _SCALES.get((match.group("scale") or "").lower(), 1.0)
        size = float(raw) * scale
        decimals = len(raw.partition(".")[2])
        unit = scale * 10.0**-decimals
        before = text[: match.start()]
        low, high = size - unit / 2, size + unit / 2
        if len(raw.replace(".", "").strip("0")) >= 4:
            high = size + unit  # cut off instead of rounded
        rounded_to = unit
        if not decimals and scale == 1.0:
            rounded_to = 10.0 ** min(len(raw) - len(raw.rstrip("0")), len(raw) - 1)
        if _ABOUT.search(before):
            low, high = size - rounded_to / 2, size + rounded_to / 2
        elif _AT_LEAST.search(before):
            high = size + rounded_to
        elif _AT_MOST.search(before):
            low = size - rounded_to
        # A stated figure that is off by more than this is wrong, however it is introduced.
        widest = max(0.05 * size, unit / 2)
        margin = 1e-9 * max(size, 1.0)
        found.append(
            Figure(
                text=text[match.start() : match.end()].strip(),
                value=-size if match.group("sign") in ("-", "−") else size,
                low=max(low, size - widest) - margin,
                high=min(high, size + max(widest, unit)) + margin,
                percent=bool(match.group("percent")),
                signed=bool(match.group("sign")),
                start=match.start(),
                end=match.end(),
            )
        )
    return found


# ---------------------------------------------------------------- periods

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?"
    r"|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b\.?"
)
_YEAR = r"(?:19|20)\d{2}(?![\d%]|,\d|\.\d)"
_ORDER = {"first": 1, "second": 2, "third": 3, "fourth": 4, "last": 4}
_PERIOD = re.compile(
    rf"(?<![\w$€£.,/])(?<!\d-)(?:(?P<iso>\d{{4}}-\d{{2}}(?:-\d{{2}})?)(?!\w)"
    rf"|(?P<yq>{_YEAR})[\s-]?(?P<yqt>[QH])(?P<yqn>[1-4])\b"
    rf"|(?P<qt>[QH])(?P<qn>[1-4])(?:(?:\s|-|,\s|'|\sof\s)(?P<qy>{_YEAR}))?"
    rf"|(?P<on>first|second|third|fourth|last)\s(?P<ot>quarter|half)(?:\s(?:of\s)?(?P<oy>{_YEAR}))?"
    rf"|(?:(?P<d1>\d{{1,2}})(?:st|nd|rd|th)?\s)?(?P<month>{_MONTH})"
    rf"(?:\s(?P<d2>\d{{1,2}})(?:st|nd|rd|th)?(?![\d.,]\d|%|\d)(?=,?\s{_YEAR}|\W|$))?(?:,?\s(?:of\s)?(?P<my>{_YEAR}))?"
    rf"|(?P<year>{_YEAR})\b)"
)
_JOINED = re.compile(r"^\s?(?:to|through|until|till|versus|vs\.?|and|-|–|—)\s?$")


@dataclass(frozen=True)
class Period:
    """A period named in a text. Without a year it is known only by its place in the year."""

    start: int
    end: int
    span: Span | None
    part: tuple[str, int] | None = None  # ("month", 3), when no year is given
    ends: tuple[Period, ...] = ()

    def matches(self, span: Span) -> bool:
        """Whether this names the given days, of which the data may lack a few at either end."""
        named = self.span or self._in_year(span.start.year)
        if named is None:
            return False
        if named == span or (named.start == named.end == span.start and span.days == 7):  # "the week of 17 June"
            return True
        return named.covers(span) and span.days >= 0.6 * named.days

    def _in_year(self, year: int) -> Span | None:
        if self.part:
            return _part_of_year(*self.part, year)
        if len(self.ends) == 2 and self.ends[0].part and self.ends[1].part:
            first, last = (_part_of_year(*end.part, year) for end in self.ends if end.part)
            return Span(first.start, last.end) if first.start <= last.end else None
        return None


def _month_end(year: int, month: int) -> date:
    return date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)


def _part_of_year(unit: str, number: int, year: int) -> Span:
    months = {"month": 1, "quarter": 3, "half": 6}[unit]
    first = (number - 1) * months + 1
    return Span(date(year, first, 1), _month_end(year, first + months - 1))


def _read_period(match: re.Match[str]) -> tuple[Span | None, tuple[str, int] | None] | None:
    parts = match.groupdict()
    if parts["iso"] or parts["year"]:
        span = parse_period(parts["iso"] or parts["year"])
        return (span, None) if span else None
    unit: str
    if parts["month"]:
        unit, number, year = "month", _MONTHS.index(parts["month"][:3].lower()) + 1, parts["my"]
        if parts["month"].startswith("May") and not year:
            before = match.string[: match.start()]
            if not re.search(r"\b(?:in|of|to|from|by|since|during|until|and|for)\s$", before):
                return None  # more likely the verb
        if (day := parts["d1"] or parts["d2"]) and year:
            try:
                exact = date(int(year), number, int(day))
            except ValueError:
                return None
            return Span(exact, exact), None
    else:
        letter = parts["yqt"] or parts["qt"] or ("H" if parts["ot"] == "half" else "Q")
        unit = "half" if letter == "H" else "quarter"
        number = int(parts["yqn"] or parts["qn"] or _ORDER[parts["on"]])
        year = parts["yq"] or parts["qy"] or parts["oy"]
        if unit == "half":
            number = min(number, 2)
    return (_part_of_year(unit, number, int(year)), None) if year else (None, (unit, number))


def find_periods(text: str) -> list[Period]:
    """The periods a text names, with "January to June 2024" as one."""
    found: list[Period] = []
    for match in _PERIOD.finditer(text):
        read = _read_period(match)
        if read is None:
            continue
        period = Period(match.start(), match.end(), *read)
        joined = _JOINED.match(text[found[-1].end : period.start]) if found and not found[-1].ends else None
        if joined and (joined.group(0).strip() not in ("and", "versus", "vs", "vs.")):
            first = found[-1]
            if period.span and first.part:  # the year at the end belongs to both
                span = _part_of_year(*first.part, period.span.start.year)
                first = Period(first.start, first.end, span)
            hull = Span(first.span.start, period.span.end) if first.span and period.span else None
            if hull is None or hull.start <= hull.end:
                found[-1] = Period(first.start, period.end, hull, None, (first, period))
                continue
        found.append(period)
    return found


# ---------------------------------------------------------------- names of groups and columns

# Words that are values in many files and also ordinary words.
_COMMON = {
    "other", "others", "total", "overall", "average", "none", "unknown", "all", "any", "yes", "no", "high",
    "low", "medium", "new", "open", "first", "last", "active", "top", "group", "normal", "standard", "true",
    "false", "large", "small", "main", "data", "rows", "report", "month", "week", "year", "region", "regions",
}  # fmt: skip
_UNIT = re.compile(
    r"\s(?:pct|percent|percentage|kg|g|lb|km|cm|mm|c|f|usd|eur|gbp|kwh|ms|s|sec|seconds|min|mins|minutes|hours|days)$",
    re.I,
)
_VAGUE_COLUMNS = {
    "value", "values", "total", "amount", "count", "number", "rate", "score", "change", "average", "id",
    "rows", "result", "level", "index", "percent", "share", "period", "size", "n", "x", "y", "order", "orders",
}  # fmt: skip


@dataclass(frozen=True)
class Mention:
    start: int
    end: int
    pairs: tuple[Pair, ...]


def _words(name: str) -> str:
    return re.sub(r"[\s_\u2010-\u2015-]+", " ", name).strip()


def _as_pattern(words: str) -> str:
    return r"[\s_-]+".join(re.escape(word) for word in words.split(" "))


def _singular(word: str) -> str:
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


@dataclass
class Names:
    """The groups and measured columns that a report can speak of."""

    pairs: Iterable[Pair]
    all_columns: Iterable[str]
    _groups: dict[str, list[Pair]] = field(default_factory=dict)
    _columns: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._flags = _yes_or_no(self.pairs)
        for column, value in self.pairs:
            words = normalise(_words(value))
            if re.search(r"[^\W\d_]", words) and len(words) <= 80:
                self._groups.setdefault(words, []).append((column, value))
        for column in self.all_columns:
            words = _words(column)
            for name in (words, _UNIT.sub("", words)):
                if len(name) > 2 and name.lower() not in _VAGUE_COLUMNS:
                    self._columns.setdefault(name.lower(), column)
        self._group_pattern = self._compile(self._groups)
        columns = {_words(column).lower() for column, _ in self.pairs}
        common = r"|".join(re.escape(name) + "s?" for name in sorted(columns, key=len, reverse=True) if name)
        self.group_columns = re.compile(rf"^(?:{common or '(?!)'})$", re.I)
        self._measured = {
            _singular(word)
            for column in self.all_columns
            if _words(column).lower() not in columns
            for word in _words(column).lower().split(" ")
            if len(word) > 2
        } | {f"{name}al" for name in columns if " " not in name}
        self._column_pattern = self._compile(self._columns, plural=True)
        self._lowered: dict[str, list[Pair]] = {}
        for words, pairs in self._groups.items():
            self._lowered.setdefault(words.lower(), []).extend(pairs)

    @staticmethod
    def _compile(names: Iterable[str], plural: bool = False) -> re.Pattern[str] | None:
        longest_first = sorted(names, key=len, reverse=True)
        joined = "|".join(_as_pattern(words) for words in longest_first)
        return re.compile(rf"(?<![\w-])({joined}){'s?' if plural else ''}(?!\w)", re.I) if joined else None

    def groups(self, text: str) -> list[Mention]:
        found = []
        for match in self._group_pattern.finditer(text) if self._group_pattern else ():
            words = _words(match.group(0))
            pairs = self._groups.get(words)
            if pairs is None and match.start() == 0:  # "Won orders…" for the value "won"
                pairs = self._groups.get(words[0].lower() + words[1:])
            if pairs is None and len(words) >= 4 and words.lower() not in _COMMON:
                pairs = self._lowered[words.lower()]
            if pairs and not (words.lower() in _COMMON and match.start() == 0):
                found.append(Mention(match.start(), match.end(), tuple(pairs)))
        for stem, (column, yes, no) in self._flags.items():
            for match in re.finditer(
                rf"(?P<not>\b(?:not|non|no|never|without|didn.t|don.t)\b[\s-](?:\w+\s)?)?\b{stem}\w*", text, re.I
            ):
                found.append(Mention(match.start(), match.end(), ((column, no if match.group("not") else yes),)))
        return sorted(found, key=lambda mention: mention.start)

    def columns(self, text: str) -> set[str]:
        matches = self._column_pattern.finditer(text) if self._column_pattern else ()
        return {self._columns[_words(match.group(1)).lower()] for match in matches}

    def measures(self, text: str) -> set[str]:
        """The columns that a text names, without those of groups: "the highest total of any region" names none."""
        return {column for column in self.columns(text) if not self.group_columns.search(_words(column).lower())}

    def is_group_column(self, word: str) -> bool:
        """Whether a word is the name of a column of groups: "regions" for `region`, "countries" for `country`."""
        forms = (word, re.sub(r"ies$", "y", word), re.sub(r"(?<=[sxz])es$|(?<=ch)es$|(?<=sh)es$", "", word))
        return any(self.group_columns.search(form) for form in forms)

    def says_what_was_measured(self, word: str) -> bool:
        """Whether a word names a measured column and no group: "session" for `sessions`, also "regional"."""
        word = word.lower()
        return _singular(word) in self._measured or (word.endswith("es") and word[:-2] in self._measured)


def _yes_or_no(pairs: Iterable[Pair]) -> dict[str, tuple[str, str, str]]:
    """Columns such as `cancelled` with True and False, which a text names as "cancelled" and "not cancelled"."""
    values: dict[str, dict[bool, str]] = {}
    for column, value in pairs:
        known = {"true": True, "yes": True, "y": True, "1": True, "false": False, "no": False, "n": False, "0": False}
        values.setdefault(column, {})[known.get(value.lower(), True)] = value
        if value.lower() not in known:
            values[column] = {}
    found = {}
    for column, answers in values.items():
        words = _words(column).lower().removeprefix("is ").removeprefix("has ")
        if len(answers) == 2 and len(words) >= 4:
            stem = re.escape(re.sub(r"(?:l?led|ned|ed|d|s)$", "", words)) if " " not in words else _as_pattern(words)
            found[stem] = (column, answers[True], answers[False])
    return found


def shares_a_word(text: str, column: str) -> bool:
    """Whether a text names a column loosely: "logins" for `logins_last_month`."""
    words = (word for word in _words(column).lower().split(" ") if len(word) >= 4)
    return any(
        word not in _VAGUE_COLUMNS | _COMMON and re.search(rf"\b{re.escape(word)}", text, re.I) for word in words
    )


def names_in(facts: Iterable[Fact], profile: dict[str, Any]) -> Names:
    pairs: dict[Pair, None] = {}
    for fact in facts:
        pairs.update(dict.fromkeys((*fact.groups, *fact.scope)))
    for column in profile.get("columns", []):
        for item in column.get("top_values") or []:
            if isinstance(item["value"], str):
                pairs[column["name"], item["value"]] = None
    return Names(pairs, [column["name"] for column in profile.get("columns", [])])


# ---------------------------------------------------------------- directions

# "Up" is no rise in "the runner-up at 3,305", "start-up costs of 500" or "a follow-up of 12 orders".
_NOT_UP = "".join(rf"(?<!{word}-)" for word in ("runner", "start", "follow", "set", "back", "line", "sign"))
_NOT_UP += r"(?<!runner\s)"
_UP = (
    r"grew|grow(?:s|n|ing|th)?|increas(?:e|es|ed|ing)|rose|ris(?:e|es|en|ing)|gain(?:s|ed|ing)?|climb(?:s|ed|ing)?"
    r"|jump(?:s|ed|ing)?|surg(?:e|es|ed|ing)|expan(?:d|ds|ded|sion)|improv(?:e|ed|es|ing|ement)"
    rf"|{_NOT_UP}up|higher|uplift"
    r"|accelerat(?:ed|ion)|above|more|greater"
)
_DOWN = (
    r"fell|fall(?:s|en|ing)?|declin(?:e|es|ed|ing)|decreas(?:e|es|ed|ing)|drop(?:s|ped|ping)?|(?<!mark-)down|lower"
    r"|los(?:s|t|es|ing)|shr(?:ank|ink|inks|unk|inking)|contract(?:ed|ion)|reduc(?:ed|tion)|sl(?:id|ipped|umped)"
    r"|plunged|downturn|dip(?:s|ped|ping)?|slump(?:s|ing)?|below|less|fewer"
)
_DIRECTION = re.compile(rf"\b(?:(?P<up>{_UP})|(?P<down>{_DOWN}))\b", re.I)
_ADVERB = r"(?:\s(?:by|only|merely|just|a|an|about|around|roughly|approximately|nearly|almost|over|some|another|modest(?:ly)?|slight(?:ly)?|sharp(?:ly)?|strong(?:ly)?|of|at|was|is|:|up to))*"
_PLAIN_COMPARISON = r"above|below|more|less|fewer|greater|higher|lower"
_SAID_BEFORE = re.compile(rf"\b(?!(?:{_PLAIN_COMPARISON})\b)(?:{_UP}|{_DOWN}){_ADVERB}\s?\(?\s?[$€£¥]?$", re.I)
# The nouns for a change of which `_DIRECTION` knows the direction.
_CHANGE_NOUNS = (
    r"increase|growth|rise|gain|jump|surge|improvement|uplift|expansion|decline|decrease|drop|fall|loss|reduction"
    r"|contraction|dip|slump"
)
_SAID_AFTER = re.compile(
    r"^\s(?:(?!(?:of|in|for|and|to|from|with|while|the|by|on|at|is|was|are|were|has|had|remain\w*)\b)[a-z]+[\s-]){0,3}?"
    rf"(?:{_CHANGE_NOUNS}|higher|lower|more|less|fewer|greater)\b",
    re.I,
)
# "The highest total, 12% above South": how far the ranked value stands from another one.
_HOW_FAR_AFTER = re.compile(r"^\s(?:(?:points?|percent)\s)?(?:above|below|ahead\sof|behind|clear\sof)\b", re.I)
_COUNT_WORDS = ("two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")
_COUNT = "|".join(_COUNT_WORDS) + r"|\d+"
_MOST = rf"highest|largest|biggest|greatest|longest|most|top(?!\s(?:{_COUNT})\b)"
_LEAST = r"lowest|smallest|shortest|least|fewest"
# "The second-highest", "the two largest", "one of the highest", "among the highest" and "at least" do not call it
# the highest. "The joint-highest" does: a group that shares the first place has nobody ahead of it.
_PLACES = ("second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "next")
_RANKED = (
    "".join(
        rf"(?<!{place}[ -])" for place in (*_PLACES, "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th")
    )
    + "".join(rf"(?<!the {count} )" for count in _COUNT_WORDS)
    + r"(?<!of the )(?<!among the )(?<!amongst the )(?<!at )"
)
_EXTREME = re.compile(rf"\b{_RANKED}(?:(?P<most>{_MOST})|(?P<least>{_LEAST}))\b", re.I)
_WHICH_IS = r"(?:(?:which|that)\s)?(?:(?:is|was|were|are|remains|remained)\s)?"
_EXTREME_AFTER = re.compile(
    r"^(?:\s(?:days|hours|minutes|weeks|months|years|units|points))?"  # "0.7853 days is the highest"
    rf"\)?,?\s{_WHICH_IS}the\s(?:(?P<most>{_MOST})|(?P<least>{_LEAST}))\b",
    re.I,
)
# "Did not post the highest growth" denies the rank. "Not only the highest" does not, and neither does a "not" that
# belongs to something else: "did not grow but has the highest total".
_DENIED = re.compile(
    r"(?:\b(?:not|never|no\slonger|neither|nor|cannot|fail(?:s|ed)?\sto)\b|n['’]t\b)(?!\s(?:only|just|merely|simply)\b)"
    r"(?:,\s(?:however|though|in\sfact|of\scourse|admittedly),)?"
    r"(?:\s(?!(?:but|and|yet|or|while|although|though)\b)[\w'’-]+){0,4}\s$",
    re.I,
)
# "Nearly the highest", "far from the highest" and "once the highest" do not call it the highest. "Possibly the
# highest" and "tied for the highest" do: they are wrong when another group is clearly ahead.
_HEDGED = re.compile(
    r"\b(?:nearly|almost|close\sto|near|virtually|practically|far\sfrom"
    r"|by\sno\smeans|anything\sbut|hardly|scarcely|barely|once|formerly|previously|runner-up\sfor|second\sfor"
    r"|(?:lost|loses|losing)\s(?:its|their)\s(?:place|position|lead|title|spot|status)\sas)\s(?:the\s)?$",
    re.I,
)
# "Compared with the highest growth, East's 3.05% is modest", "East missed out on the highest growth (3.05%)", "East
# trailed the region with the highest growth, at 3.05%": the rank is what the figure is set against.
_SET_AGAINST = re.compile(
    r"\b(?:compared\s(?:with|to)|relative\sto|against|versus|vs\.?|behind|below|beneath|short\sof|shy\sof"
    r"|miss(?:es|ed|ing)?\sout\son|trail(?:s|ed|ing)?|lag(?:s|ged|ging)?(?:\sbehind)?)"
    r"(?:\s(?:the|a)\s[\w-]+\s(?:with|that\s(?:has|had|posted|recorded|saw)))?\s(?:the\s)?$",
    re.I,
)

# A comparison within a part of the groups, where another group may well stand higher. Only wording that is
# known to name a part counts: everything else is read as a comparison of all groups.
_AMONG = re.compile(r"(?:\b(?:among|amongst)|^of|(?<=est)\sof)\s", re.I)  # "of the three stores, …"
_WITHIN = re.compile(r"\b(?:of|within|in|for|across)\s", re.I)  # only in front of "the smaller regions"
_STRETCH = re.compile(r"(?:[\w'’&/-]+\s?){0,6}")  # the next words, up to a comma or a bracket
_DETERMINERS = frozenset(("all", "any", "the", "these", "those", "our", "its", "their", "of", "both"))
_SOME = re.compile(  # words for a part of the groups
    r"others?|remaining|rest|remainder|latter|former|top|bottom|leading|lagging|selected|smaller|larger|bigger"
    r"|lesser|greater|lower|higher|weaker|stronger|newer|older|younger|poorer|richer|slower|faster|cheaper|shorter"
    r"|longer|lighter|heavier|minor|major|main|key|core|smallest|largest|biggest",
    re.I,
)
_A_PART = re.compile(r"|ones|half|part|group|tier|bracket|band|end|third|quartile", re.I)  # "the lower half"
_WHICH_ONES = re.compile(r"that|which|who|whose|where|with|without|below|above|under|over|having|outside|beyond", re.I)
# Words in front of the column of groups that leave all of its groups in: "the three sales regions".
_ALL_THE_SAME = re.compile(
    r"sales|business|geographic|geographical|individual|different|various|respective|available|analysed|analyzed"
    r"|reported|observed|existing|recorded|tracked|listed|included|given",
    re.I,
)
_EXCEPT = re.compile(
    r"\b(?:excluding|except(?:\sfor)?|apart\sfrom|aside\sfrom|besides|other\sthan(?!\sthat\b)|not\scounting"
    r"|not\sincluding|leaving\saside|leaving\sout|setting\saside|ignoring|with\sthe\sexception\sof|save\sfor|barring"
    r"|without(?!\s(?:a\s|any\s)?(?:doubt|question|exception|fail)\b))\s",
    re.I,
)
_EXCEPTED = re.compile(  # behind a group: "with North excluded", "North aside"
    r"\s(?:(?:is|are|was|were)\s)?(?:excluded|excepted|aside|left\sout|removed|set\saside)\b", re.I
)
_BEHIND = re.compile(  # in front of a group
    r"\b(?:after|behind|following|outside(?:\sof)?|next\sto|second\sto|below|trailing)\s(?:the\s)?", re.I
)
_BETWEEN_TWO = re.compile(r"\bbetween\s(?:the\s)?$", re.I)  # "between East and South, …"
# What follows a group that a rank is counted from.
_GROUP_ENDS = re.compile(r"$|[,.;:)]|\s\(|\s(?:with|at)\b|['’]s?(?=$|[,.;:)])")
# A rank within some of the time, which the results cannot tell from a rank in all of it.
_UNITS_OF_TIME = r"years|months|quarters|weeks|days"
_SOME_TIME = re.compile(
    r"\b(?:on\srecord|ever\srecorded|in\s(?:its|their|recent|living)\s(?:history|memory)"
    r"|(?:in|of|over|during)\s(?:(?:the|over\sthe)\s)?"
    rf"(?:last|past|first|opening|closing|final|recent)\s(?:(?:{_COUNT}|several|many)\s)?(?:{_UNITS_OF_TIME})"
    rf"|(?:in|for)\s(?:(?:the|over\sthe)\s)?(?:{_COUNT}|several|many)\s(?:{_UNITS_OF_TIME})"
    r"|of\sthe\s(?:(?:first|second|third|fourth|last|opening|closing|final|current|past|previous)\s"
    r"(?:year|quarter|half|month|week|decade)|quarter|half|month|week|decade))\b",
    re.I,
)
# "The highest total so far": all of the time that the results cover. Of what a result has for each group once, a
# total or a mean, it is a rank among the groups. Of the value of one period or of a change it is a rank in time.
_UP_TO_NOW = re.compile(r"\b(?:so\sfar|to\sdate|of\sthe\syear)\b", re.I)
_ITS_OWN = re.compile(r"\b(?:its|their|his|her|our)\b", re.I)  # "its highest total so far" is one of its own
# "The highest growth in years" is such a rank too. "The highest lateness in days" and "tenure in years" name the
# unit of what was measured: "in days" alone always does, and the others where the file has a column of that unit.
_FOR_YEARS = re.compile(
    r"(?<!measured\s)(?<!expressed\s)(?<!counted\s)(?<!given\s)(?<!stated\s)"
    r"\bin\s(?P<unit>years|months|quarters|weeks)\b"
    r"(?!\s(?:of|late|old|early|long)\b)",
    re.I,
)
_TIME_LIMIT = re.compile(  # "before May, the largest increase was…", "between February and May, the largest…"
    r"(?:\b(?:before|until|till|prior\sto|up\sto|through|since|after|as\sof)|(?:^|[;:]\s)between)\s(?:the\s)?"
    rf"(?:{_MONTH}|{_YEAR}|[QH][1-4]\b|\d{{4}}-\d{{2}}|(?:first|second|third|fourth|last)\s(?:quarter|half))",
    re.I,
)
# "The highest growth since January", and not "modest growth since January".
_RANK_SINCE = re.compile(
    r"\b(?!(?:modest|honest|latest|interest|west|rest|test)\b)\w+est(?:\s[\w-]+){0,3}\ssince\b", re.I
)

# The rank of a change: "the highest growth (68.61%)", "the steepest decline in revenue, 12%". Some words
# rank nothing else: "the fastest team" took the shortest time, but "the fastest growth" is the largest.
_MOST_CHANGE = (
    rf"highest|largest|biggest|greatest|most|top(?!\s(?:{_COUNT})\b)|strongest|fastest|steepest|sharpest|quickest"
)
_LEAST_CHANGE = r"lowest|smallest|least|weakest|slowest"
_CHANGE_RANK = re.compile(
    rf"\b{_RANKED}(?:(?P<most>{_MOST_CHANGE})|(?P<least>{_LEAST_CHANGE})|(?P<best>best)|(?P<worst>worst))\b", re.I
)
_OWN = re.compile(r"(?:\b(?:its|their|his|her|our|own)|['’]s)\s$", re.I)  # "its highest growth" is one of its own
_WORD = re.compile(r"[\w/&-]+")
# How a change was counted, which says nothing about whose change it is.
_HOW_COUNTED = re.compile(
    r"(?<![\w-])(?:(?:year|quarter|month|week|period)[\s-](?:over|on|to)[\s-](?:year|quarter|month|week|period)"
    r"|single[\s-](?:year|quarter|month|week|day|period)|yoy|qoq"
    r"|mom|y/y|annual|yearly|quarterly|monthly|weekly|daily|percentage|percent|relative|absolute|overall|net|total"
    r"|average|mean|median|rate)(?![\w-])",
    re.I,
)
# "The largest absolute increase" ranks the amounts, and a percentage beside it has no rank.
_AS_AMOUNT = re.compile(r"\babsolute\b", re.I)
_AS_PERCENT = re.compile(r"\b(?:percentage|percent|relative|proportional)\b|%", re.I)
# Words for what was measured that a report uses whatever the columns of the file are called.
_MEASURE_WORDS = re.compile(
    r"sales|revenue|income|profit|volume|traffic|demand|price|cost|spend|spending|turnover|earnings|output|usage", re.I
)
_GROWING = r"growing|rising|increasing|improving|declining|falling|shrinking|decreasing|dropping"
_VERBS = r"grew|rose|increased|climbed|gained|jumped|surged|improved|fell|declined|decreased|dropped|shrank|lost"
_VERBS_NOW = r"grows|rises|increases|climbs|gains|falls|declines|decreases|drops|shrinks"
_SIZEABLE = r"pronounced|rapid|significant|substantial|marked|dramatic|severe|sizeable|sizable|considerable|striking"
_ROUGHLY = r"about|around|roughly|approximately|nearly|almost|just|only|some|over|under"
# "The highest growth, coming in at 3.05%", "…, which came to 3.05%": the size of what is ranked.
_COMES_TO = (
    r"(?:coming|came|comes)\sin\sat|(?:standing|stood|stands)\sat|(?:amounting|amounted|amounts|coming|came|comes)\sto"
    r"|(?:working|worked|works)\sout\s(?:at|to)|totalling|totaling|equal\sto|namely"
)
# Words of the patterns below, which stay as they are even where a column of the file has that name.
_KEPT = frozenset(
    f"{_CHANGE_NOUNS}|{_GROWING}|{_VERBS}|{_VERBS_NOW}|{_SIZEABLE}|{_ROUGHLY}|in|of|for|among"
    "|across|the|all|any|was|is|were|are|came|comes|from|by|belongs|to|recorded|reported|seen|observed|posted"
    "|achieved|registered|found|occurred|during|over|between|since|and|through|until|same|whole|entire|full"
    "|period|at|with|where|being|reaching|up|down|a|an|far|figure|number|value|pace|dataset|data|file|which|that"
    "|making|it|marking|representing|had|saw|showed|remains|remained|has|been|gaining|climbing|losing|whose"
    "|two|three|four|five|six|seven|eight|nine|ten|coming|comes|standing|stood|stands|amounting|amounted|amounts"
    "|working|worked|works|out|totalling|totaling|equal|namely".split("|")
)
# What may stand between the rank word and the figure, after `_outline`: "~" is a word for what was measured,
# "#" a column of groups, "¤" a group and "§" a period.
_RANKED_NOUN = (
    rf"(?:(?:\s(?:{_SIZEABLE}))?(?:\s~){{0,4}}(?:\s(?:of\s)?|-)(?P<noun>{_CHANGE_NOUNS})|[\s-](?P<growing>{_GROWING}))"
    r"(?:\sby\sfar)?(?:\s(?:[~#]|figure|number|value|pace))?"
    r"(?:\s(?:in|of|for)\s(?:the\s)?~(?:\s~){0,3}(?:\sterms)?)?"  # "in revenue", "in percentage terms"
)
_RANKED_REST = (
    rf"(?:\s(?:among|across|of|in|for)\s(?:(?:the|(?P<all>all|any))\s)*(?:(?:{_COUNT})\s)?#"  # "among all regions"
    rf"|\s(?:of|among)\s(?:(?P<every>all)|the)(?:\s(?:{_COUNT}))?)?"  # "of all", "of the three"
    r"(?:\s(?:(?:was|is|were|came|comes|occurred)\s)?(?:(?:recorded|reported|seen|observed|posted|achieved|registered"
    r"|found)\s)?(?:in|for|by|from|at)\s¤|\sbelongs\sto\s¤|\s(?:was|is)\s(?:that\sof\s)?¤(?:['’]s)?|\s?\(¤\)"
    r"|,\s(?:in\s|for\s)?¤(?:['’]s)?,?"
    r"|:\s¤)?"  # whose it is
    r"(?:(?:\s(?:came|occurred|was|is))?\s(?:in|during|for|over|from|between)\s(?:the\s)?§"
    r"(?:\s(?:to|and|through|until)\s(?:the\s)?§)?"
    rf"|\s(?:in|during|for|over|across|of)\sthe\s(?:(?:same|whole|entire|full|{_COUNT})\s)?(?:period|{_UNITS_OF_TIME})"
    r"|\sin\sthe\s(?:dataset|data|file))?"  # when
    rf"(?:,?\s(?:of|at|with|was|is|were|are|being|reaching|up|down|{_VERBS})(?:\sby)?"
    rf"|,?\s(?:with|where|whose)(?:\s~){{1,4}}\s(?:up|down|{_VERBS})(?:\sby)?"  # ", with revenue up"
    rf"|,?\swith\s(?:{_CHANGE_NOUNS})\sof"  # ", with growth of"
    rf"|,?\s(?:which\s)?(?:{_COMES_TO})"  # ", coming in at", ", which came to"
    rf"|,\s(?:{_GROWING}|gaining|climbing|losing)(?:\sby)?|:|,)?"
    rf"\s?\(?\s?(?:(?:up|down)\s)?(?:(?:an?|of|at|by|{_ROUGHLY})\s)*[$€£¥]?"
)
_RANKED_CHANGE = re.compile(_RANKED_NOUN + _RANKED_REST, re.I)
_RANKED_AS_SAID = re.compile(r"(?:\s~){0,3}" + _RANKED_REST, re.I)
# What says in front of the rank word that a change is ranked: "growth was strongest in …", "grew the most".
_CHANGE_SAID = re.compile(
    rf"\b(?:(?P<noun>{_CHANGE_NOUNS})(?:\s(?:in|of)\s(?:[\w/&-]+\s){{1,4}}?|\s)(?:was|is|were|are|has\sbeen|remained|remains)"
    rf"|(?P<verb>{_VERBS}|{_VERBS_NOW}))\s(?:the\s)?$",
    re.I,
)
# "A 74.21% increase, the largest of any region", after `_outline`.
_CHANGE_RANK_AFTER = re.compile(
    rf"^(?:\s~)?(?:\s(?P<noun>{_CHANGE_NOUNS}))?(?:\s(?:in|of)\s~(?:\s~){{0,3}})?"
    r"(?:\s(?:in|during|for|on|over)\s§)?\)?,?\s"  # "13.64% in April 2025, the largest…"
    rf"(?:(?:which|that|making\sit|marking|representing|(?P<theirs>¤)(?:['’]s(?:\s~){{0,3}}\s(?P<own>{_CHANGE_NOUNS}))?)\s)?"
    r"(?:(?:is|was|were|are|has|have|posted|recorded|had|saw|showed|registered)\s)?the\s"
    rf"(?:(?P<most>{_MOST_CHANGE})|(?P<least>{_LEAST_CHANGE})|(?P<best>best)|(?P<worst>worst))"
    rf"(?:(?:\s~){{0,3}}\s(?P<then>{_CHANGE_NOUNS})(?:\s(?:~|figure|number|value|pace))?|[\s-](?P<growing>{_GROWING}))?"
    r"(?=[.,;)]|\s*$|\s#|\s(?:of|among|across|in|for|overall|by\sfar)\b)",
    re.I,
)
# What stands between the rank word and the change that it ranks: "the largest absolute rise".
_HOW_RANKED = re.compile(
    rf"\b(?:{_MOST_CHANGE}|{_LEAST_CHANGE}|best|worst)\b(?P<how>[^,;()]*?)\b(?:{_CHANGE_NOUNS})\b", re.I
)
_IN_TERMS = re.compile(r"\bin\s(?:(?P<amount>absolute)|percentage|percent|relative|proportional)\sterms\b", re.I)
_APPOSITION = re.compile(  # between a figure and the rank that describes it: "40%, the largest…"
    rf"(?:\s(?:{_CHANGE_NOUNS}))?\)?,?\s{_WHICH_IS}the\s", re.I
)
# "The largest region by revenue (1,650)", after `_outline`: the figure is what the regions are ranked by.
_BY_ITS_VALUE = re.compile(
    r"\s#\sby\s(?:the\s)?~(?:\s~){0,3}(?:\s(?:is|was)\s¤|\s\(¤\)|,\s¤,?)?"
    rf"(?:,?\s(?:with|at|of|namely|totalling|totaling|reaching)|:|,)?\s?\(?\s?(?:(?:of|at|{_ROUGHLY})\s)*[$€£¥]?",
    re.I,
)
_SIGNED = re.compile(r"^\s(?:negative|positive)\b|\b(?:negative|positive)\sdirection\b", re.I)
# "The highest total is not East's 3,305 but North's 4,600": the figure is said not to be it.
_NOT_THIS = re.compile(r"\b(?:is|was|are|were)\snot\b|\b(?:is|was|are|were)n['’]t\b", re.I)
# A figure in front of the group that it belongs to: "At 3.05%, East…", "…; with growth of 3.05%, East…".
_FRONTED = re.compile(
    r"(?:^|[,;:]\s+|\s[–—-]\s)(?:(?:and|but|while|yet)\s)?(?:at|with|on|by|after|following|up|down)\s[^,;:]*$", re.I
)
# What ends the statement of a rank, so that a group behind it begins another one.
_NEW_STATEMENT = re.compile(r"[,;:(]|\s[–—-]\s|\s(?:and|while|whereas|but|although|though|or|versus|vs\.?)\s", re.I)
# Words that may stand between a rank in one part of a sentence and its figure in the next: "…, at 4,600".
_LEAD = rf"at|with|of|to|by|namely|totalling|totaling|reaching|was|is|were|are|a|an|the|up|down|{_ROUGHLY}"
_LEADS_TO_FIGURE = re.compile(rf"(?:(?:{_LEAD})\s?|[(:=$€£¥\s])*", re.I)
# Behind a comma, a colon, a dash or "with", a sentence goes on about what is ranked: "…, with revenue of 1,650",
# "…, standing at 1,650", "…, which came to 1,650". "And a win rate of 73.25%" is the next thing, and so is what
# these words begin, after `_outline`: another group, another time, a comparison, a part, or what comes second.
_GOES_ON = re.compile(r",\s+|\swith\s|\s[–—-]\s|:\s", re.I)
# "…and it totals 3,305", "…; it stands at 3,305": the same, with a word for what is ranked.
_IT_IS = re.compile(
    rf"(?:it|this|that|which)\s(?:is|was|totals|totalled|totaled|reaches|reached|{_COMES_TO})\s?"
    rf"(?:(?:{_LEAD})\s?|[(:=$€£¥\s])*",
    re.I,
)
_NEXT_THING = re.compile(
    r"[¤]|(?<![\w-])(?:from|than|not|no|never|without|excluding|except|including|beating|trailing|exceeding"
    r"|surpassing|topping|outpacing|overtaking|leading|ahead|behind|above|below|second|third|fourth|fifth|next"
    r"|others?|another|rest|remaining|remainder|runner-up|former|latter|previous|previously|prior|earlier|last"
    r"|each|every|both|despite|although|though|if|when|because|since|before|after|until)(?![\w-])"
    r"|(?<![\w-])(?:second|third|fourth|fifth|next)-",
    re.I,
)
_IN_A_TIME = re.compile(r"(?:\s[\w-]+){0,2}\s(?:in|of|for|during|over|since)\s(?:the\s)?", re.I)
_STRETCH_OF_TIME = re.compile(r"(?<=~\s)from\s§(?:\s(?:to|through|until)\s§)?|\bfrom\s§\s(?:to|through|until)\s§")
# The words behind a figure that say what it is: "…, generated 2,384,029.35 in revenue", "4,990.78 on average",
# "a 20.72% share of revenue". Not what begins the next thing: "1,650 with a mean of 412.5", "3,305 for the
# region", "0.7853 per parcel".
_TAIL = re.compile(
    r"(?:\s?%)?"
    r"(?:\s(?!(?:and|but|while|whereas|or|with|for|across|per|from|by|at|to|than|versus|vs|against|among|between"
    r"|during|over|since|after|before|until|as|in|on|of)\b)[\w'’-]+)?"
    r"(?:\s(?:in|on|of)(?:\s(?!(?:and|but|while|whereas|or)\b)[\w'’-]+){1,2})?",
    re.I,
)
# A figure that names its group behind it: "3.05% for East", "a 3.05% rise in East", "1.1074 days for Nordpost",
# "3.05% recorded for second-placed East".
_ITS_GROUP = re.compile(
    r"(?:\s?%)?(?:\s(?!(?:and|but|while|whereas|or|than|versus|vs|against)\b)[\w'’-]+){0,3}?"
    r"\s(?:for|in|at|from|by|of)\s(?:the\s)?(?:[\w'’-]+\s)?",
    re.I,
)
# Where the statement of a rank begins. A group in front of these words is not the one that is ranked: "North leads
# on revenue, but the highest growth…", "while North has the largest total, the highest growth…".
_TURNS = re.compile(r",?\s(?:but|while|whereas|although|though|yet)\s", re.I)
_CONCEDES = re.compile(r"\s*(?:while|whereas|although|though|despite|unlike)\b", re.I)
# "Not North but East", "unlike North": a group that the sentence rules out as the one that is ranked.
_RULED_OUT = re.compile(r"\b(?:not|rather\sthan|instead\sof|unlike)\s(?:the\s)?$", re.I)
_AS_A_RATE = re.compile(r"\b(?:rates?|ratios?)\b", re.I)
# A share of the total has the order of the totals.
_AS_A_SHARE = re.compile(r"\b(?:shares?|percentages?|percent|proportions?)\b", re.I)
_LEVEL = re.compile(r"\b(?<!up )(?:to|from)\s[$€£¥]?$", re.I)
_FROM = re.compile(r"\bfrom\s[$€£¥]?$", re.I)
_NO_LEVEL = re.compile(  # "growth of 5% to 8%", "compared to 8%", "growth came to 8%"
    r"\b(?:(?:of|by|between|rang(?:e|ed|es|ing)\sfrom|var(?:y|ied|ies|ying)\sfrom)\s[-+−$€£¥]*[\d.,]+\s?%?|compared"
    r"|relative|close|equal|similar|due|up|opposed"
    rf"|(?:{_CHANGE_NOUNS}),?(?:\s(?:which|that))?\s(?:came|comes|coming|amount(?:s|ed|ing)?|work(?:s|ed|ing)?\sout))"
    r"\sto\s[$€£¥]?$",
    re.I,
)
_SHARE = re.compile(
    r"\b(?:shares?|account(?:s|ed|ing)? for|hold(?:s|ing)?|held|contribut(?:es|ed|ing|ion)|represent(?:s|ed|ing)?"
    r"|makes? up|made up|compris(?:es|ed)|of (?:the |all )?(?:total|overall|rows|orders|revenue|sales|records|values))\b",
    re.I,
)

# ---------------------------------------------------------------- one figure in its sentence

_SENTENCE_END = re.compile(r"(?<=[.!?])(?<!\bvs\.)\s+(?=[\"'(\[]?[A-Z0-9])|\n+")  # "4,600 vs. 3,305" goes on
_BREAK = re.compile(
    r",\s+|;\s*|\s(?:and|while|whereas|but|versus|vs\.?|(?<!other\s)than|compared (?:to|with)|against|followed by|plus|or"
    r"|with)\s"
    r"|\s[–—-]\s|:\s",
    re.I,
)
_LISTED = re.compile(r"\s?(?:,|,?\sand|,?\sor|/)\s?")
_AGAINST = re.compile(r"\s(?:against|versus|vs\.?|compared\s(?:to|with))\s", re.I)  # between two figures in brackets
_TO = re.compile(r"\sto\s", re.I)
_TOGETHER = re.compile(r"\b(?:both|each|all|combined|together|respectively|every)\b", re.I)
_OVERALL = re.compile(
    r"\b(?:overall|across|all|entire|whole|company|dataset|combined|grand total|in total|global)\b", re.I
)
# What kind of number a sentence speaks of. The first three are ways to sum up many rows.
_ASPECTS = {
    "mean": r"mean|average|averag(?:es|ed|ing)|avg",
    "median": r"median",
    "sum": r"total|sum|totall?(?:ed|ing|s)",
    "max": r"maximum|max",
    "min": r"minimum|min",
    "std": r"standard deviation|std|variance",
    "percentile": r"percentiles?|quartiles?|p\d\d?",
    "skew": r"skew\w*|kurtosis",
    "z": r"z|z-scores?",
    "p": r"p|p-values?|significan\w+",
    "slope": r"slope|intercept",
    "fit": r"r²|r2|r-squared|r squared|fit|explain\w*",
    "correlation": r"r|correlat\w+|association|relationship",
    "test": r"t|t-statistic|cohen'?s d|effect size|degrees of freedom",
    "typical": r"typical\w*|usual|normal|baseline|expected",
    "bound": r"bounds?|limits?|thresholds?|fences?",
    "missing": r"missing|empty|blank|incomplete|null|gaps?",
    "duplicate": r"duplicat\w+",
    "unique": r"unique|distinct|different",
    "outlier": r"outliers?|unusual\w*|extreme\w*",
}
_ASPECT = re.compile(
    r"(?<![\w-])(?:" + "|".join(f"(?P<{name}>{words})" for name, words in _ASPECTS.items()) + r")(?![\w-]|²)", re.I
)
_COMPARED_TO_AVERAGE = re.compile(
    r"\b(?:above|below|than|over|under|to|the)[\s-](?:the\s)?(?:average|mean)\b(?! of)", re.I
)
# "17 employees earn more than the upper bound" speaks of outliers without the word.
_BEYOND_BOUND = re.compile(
    r"\b(?:above|over|below|under|beyond|outside|exceed\w*|than) (?:the )?(?:(?:upper|lower|outlier|iqr) )?"
    r"(?:bounds?|limits?|thresholds?|fences?)\b",
    re.I,
)
PERCENT_WORDS = re.compile(rf"(?<![a-z])(?:percent|percentage|pct|points?|{RATE_WORDS})(?![a-z])|%", re.I)


@dataclass
class Near:
    """What of one kind the sentence names, by its distance to the figure."""

    own: list[Any] = field(default_factory=list)  # in the same part of the sentence
    before: list[Any] = field(default_factory=list)  # in the closest earlier part that names one
    after: list[Any] = field(default_factory=list)
    around: list[Any] = field(default_factory=list)  # in the title, the label or the sentence before


@dataclass
class Claim:
    """A figure with everything its sentence says about it."""

    figure: Figure
    sentence: str
    part: str
    before: str  # the part up to the figure
    parts: list[tuple[int, int]]
    index: int
    mentions: list[Mention]
    around_mentions: list[Mention]
    own_mentions: list[Mention] | None  # set when the wording settles whose figure it is
    figures: list[Figure]  # all of the sentence
    periods: Near
    direction: Literal[-1, 0, 1]
    extreme: Literal[-1, 0, 1]  # "the lowest", nothing, "the highest"
    ranked_change: Literal[-1, 0, 1]  # what is ranked: decreases, something that is no change, increases
    ranked_as: Literal["amount", "percent"] | None  # "the largest absolute increase" ranks the amounts
    rank_in_time: bool  # "before May, the largest…": a rank among some of the periods only
    rank_up_to_now: bool  # "the highest total so far": a rank among the groups, of what each has once
    rank_of_all: bool  # "the lowest growth of all regions": those that fell count as well
    rank_or_total: bool  # "the highest revenue, with a mean of 4,990.78": right also where the total is the highest
    is_change: bool  # "grew 8%", "an 8% increase"
    is_level: bool  # "fell to 8%"
    is_start: bool  # "fell from 12%"
    is_share: bool
    is_overall: bool
    aspects: set[str]  # kinds of number named in this part of the sentence
    nearest_aspect: str | None  # the one right beside the figure
    sentence_aspects: set[str]
    around_aspects: set[str]
    part_columns: set[str]
    sentence_columns: set[str]
    around_columns: set[str]

    def groups(self, column: str | None = None) -> Near:
        """The groups named near the figure, of one column or of all."""

        def of_column(mentions: list[Mention]) -> list[Mention]:
            return [item for item in mentions if column is None or any(pair[0] == column for pair in item.pairs)]

        if self.own_mentions is not None and (own := of_column(self.own_mentions)):
            return Near(own=own)
        near = _near(of_column(self.mentions), self.parts, self.index, of_column(self.around_mentions))
        near.own = _beside(near.own, self.figure, self.figures)
        if near.after and any(self.figure.end <= other.start < near.after[0].start for other in self.figures):
            near.after = []  # "17 logins, against 5 for those who cancel"
        return near


def _parts(sentence: str, protected: list[tuple[int, int]], figures: list[Figure]) -> list[tuple[int, int]]:
    """Split a sentence where it moves on to the next thing."""
    cuts = [match.span() for match in _BREAK.finditer(sentence)]
    for match in _TO.finditer(sentence):
        # "from 10 in January to 20 in June"
        if any(f.end <= match.start() for f in figures) and any(f.start >= match.end() for f in figures):
            cuts.append(match.span())
    parts, begin = [], 0
    for start, end in sorted(cuts):
        if start < begin or any(first < end and start < last for first, last in protected):
            continue
        parts.append((begin, start))
        begin = end
    return [*parts, (begin, len(sentence))]


def _near(items: list[Any], parts: list[tuple[int, int]], index: int, around: list[Any]) -> Near:
    def inside(position: int) -> list[Any]:
        start, end = parts[position]
        return [item for item in items if start <= item.start < end]

    earlier = (found for position in range(index - 1, -1, -1) if (found := inside(position)))
    later = (found for position in range(index + 1, len(parts)) if (found := inside(position)))
    return Near(inside(index), next(earlier, []), next(later, []), around)


def _direction(part: str, start: int, end: int, before: str) -> Literal[-1, 0, 1]:
    """The closest direction word: in the same part, or else in the sentence before it."""
    found = [(start - m.end() if m.end() <= start else m.start() - end + 1, m) for m in _DIRECTION.finditer(part)]
    match = min(found, key=lambda item: item[0])[1] if found else None
    if match is None:
        match = next(reversed(list(_DIRECTION.finditer(before))), None)
    return 0 if match is None else (1 if match.group("up") else -1)


def _beside(names: list[Any], figure: Figure, figures: list[Figure]) -> list[Any]:
    """Of several names in one part, those between this figure and its neighbours."""
    if len(names) < 2:
        return names
    begin = max((other.end for other in figures if other.end <= figure.start), default=0)
    finish = min((other.start for other in figures if other.start >= figure.end), default=10**9)
    before = [name for name in names if begin <= name.start < figure.start]
    return before or [name for name in names if figure.end <= name.start < finish] or names


def _aspects(text: str) -> set[str]:
    found = {str(match.lastgroup) for match in _ASPECT.finditer(_COMPARED_TO_AVERAGE.sub(" ", text))}
    return found | {"outlier"} if _BEYOND_BOUND.search(text) else found


def _nearest_aspect(before: str, after: str) -> str | None:
    """ "a median of 14.5", "skewness = 1.7", "1.5% duplicated"."""
    found = list(_ASPECT.finditer(before))
    if found and len(before[found[-1].end() :].split()) <= 2:
        return found[-1].lastgroup
    following = _ASPECT.match(after.lstrip(" %"))
    return following.lastgroup if following else None


class Rank(NamedTuple):
    """What a sentence says of the place of a figure among the others."""

    extreme: Literal[-1, 0, 1] = 0  # "the lowest", nothing, "the highest"
    of_change: Literal[-1, 0, 1] = 0  # among decreases, of something that is no change, among increases
    counted: Literal["amount", "percent"] | None = None  # "the largest absolute increase"
    of_all: bool = False  # "the lowest growth of all regions" counts those that fell as well
    or_total: bool = False  # the figure is a mean or a median, and what is ranked may be the total


_NO_RANK = Rank()


def _is_a_part(words: list[str], names: Names, any_modifier: bool) -> bool:
    """Whether the words after "among" name some of the groups: "the smaller regions", "the other two"."""
    rest = [word.lower() for word in words]
    while rest and (rest[0] in _DETERMINERS or re.fullmatch(_COUNT, rest[0])):
        rest.pop(0)
    if not rest:
        return False
    first, second = rest[0], rest[1] if len(rest) > 1 else ""
    if _SOME.fullmatch(first):
        return bool(_A_PART.fullmatch(second) or re.fullmatch(_COUNT, second)) or names.is_group_column(second)
    if names.is_group_column(first):
        return bool(_WHICH_ONES.fullmatch(second))  # "the regions that did not double"
    if not any_modifier or not names.is_group_column(second):
        return False
    return not (_ALL_THE_SAME.fullmatch(first) or names.says_what_was_measured(first))


def _end_of_list(sentence: str, first: Mention, mentions: list[Mention]) -> int:
    """Where "North, South and East" ends, given its first group."""
    ends, joined = [first.end], []
    for item in mentions:
        if item.start > ends[-1] and _LISTED.fullmatch(sentence, ends[-1], item.start):
            joined.append(sentence[ends[-1] : item.start])
            ends.append(item.end)
    while joined and not re.search(r"and|or|/", joined.pop()):
        ends.pop()
    return ends[-1]


def _narrowed(sentence: str, mentions: list[Mention], names: Names) -> bool:
    """Whether a sentence compares only some of the groups, or looks at some of the time only: "among the smaller
    regions", "excluding North", "after APAC", "the highest in four months"."""
    starts = {item.start: item for item in mentions}
    for match in _EXCEPT.finditer(sentence):
        words = _STRETCH.match(sentence, match.end())
        assert words is not None
        stretch = " ".join(words.group(0).split()[:4])  # "the two largest regions"
        if any(match.end() <= item.start <= match.end() + len(stretch) for item in mentions):
            return True
        if any(names.is_group_column(word) for word in stretch.split()):
            return True
    if any(_EXCEPTED.match(sentence, item.end) for item in mentions):
        return True
    for match in _BEHIND.finditer(sentence):
        group = starts.get(match.end())
        if group is None:
            continue
        end = _end_of_list(sentence, group, mentions)
        column = re.match(r"\s([\w-]+)", sentence[end:])  # "after the North region"
        if column and names.is_group_column(column.group(1)):
            end += column.end()
        if _GROUP_ENDS.match(sentence, end):
            return True
    for item in mentions:
        if _BETWEEN_TWO.search(sentence, 0, item.start) and any(
            re.fullmatch(r"\sand\s(?:the\s)?", sentence[item.end : other.start]) for other in mentions
        ):
            return True
    for match in re.finditer(r"\b(?:among|amongst)\s(?:the\s)?", sentence, re.I):
        if match.end() in starts:
            return True  # "among Europe, APAC and LATAM": the part is named
    for pattern, any_modifier in ((_AMONG, True), (_WITHIN, False)):
        for match in pattern.finditer(sentence):
            words = _STRETCH.match(sentence, match.end())
            assert words is not None
            if _is_a_part(words.group(0).split(), names, any_modifier):
                return True
    if any(not names.says_what_was_measured(found.group("unit")) for found in _FOR_YEARS.finditer(sentence)):
        return True
    if _SOME_TIME.search(sentence) or _RANK_SINCE.search(sentence):
        return True
    return bool(_UP_TO_NOW.search(sentence) and _ITS_OWN.search(sentence))


def _outline(sentence: str, begin: int, end: int, marked: list[tuple[int, int, str]], names: Names) -> str:
    """A stretch of a sentence in which only the words that carry its grammar are left as they are."""
    text, position = "", begin
    for first, last, mark in sorted(marked):
        if position <= first and last <= end:
            text += sentence[position:first] + mark
            position = last

    def kind(match: re.Match[str]) -> str:
        word = match.group(0)
        if word.lower() in _KEPT:
            return word
        if names.is_group_column(word):
            return "#"
        return "~" if names.says_what_was_measured(word) or _MEASURE_WORDS.fullmatch(word) else word

    return _WORD.sub(kind, _HOW_COUNTED.sub("~", text + sentence[position:end]))


def _statement_start(sentence: str, rank_start: int) -> int:
    """Where the statement that holds a rank begins: behind a ";", a "but" or a "while", or a clause that concedes."""
    start = sentence.rfind(";", 0, rank_start) + 1
    for turn in _TURNS.finditer(sentence, start, rank_start):
        start = turn.end()
    if _CONCEDES.match(sentence, start):
        comma = sentence.find(",", start, rank_start)
        start = comma + 1 if comma >= 0 else start
    return start


def _of_another_group(sentence: str, rank_start: int, rank_end: int, figure: Figure, mentions: list[Mention]) -> bool:
    """Whether a figure behind a rank is that of another group: "North posted the highest growth, East grew 3.05%".

    The rank has its group, and the figure has one of its own: in a statement that the rank is no part of, or
    behind it ("with 3.05% for East", "with a 3.05% rise in East"), where it is another group of the same kind.
    "The highest revenue, 1,002,437.59 from Online" names a channel and no other region. Not where the group
    behind the rank belongs to it: "the highest growth came from East, at 50%", "the highest total among North and
    East (4,600)", "the highest growth (East) was 50%". And not where no group stands in front, so that the one
    behind is all there is: "the highest growth, East, was 50%".
    """
    start = _statement_start(sentence, rank_start)
    front = [item for item in mentions if start <= item.start and item.end <= rank_start]
    own = [item for item in mentions if rank_end <= item.start and item.end <= figure.start]
    behind = next((item for item in mentions if item.start >= figure.end), None)
    if behind is not None and _ITS_GROUP.fullmatch(sentence, figure.end, behind.start):
        ranked = front + own
        columns = {column for item in ranked for column, _ in item.pairs}
        of_that_kind = any(column in columns for column, _ in behind.pairs)
        if of_that_kind and not any(set(behind.pairs) & set(item.pairs) for item in ranked):
            return True
    if not front or not own:
        return False
    gap = sentence[rank_end : own[0].start]
    if gap.endswith("(") and sentence[own[0].end : own[0].end + 1] == ")":
        gap = gap[:-1]
    return bool(_NEW_STATEMENT.search(gap))


def _set_against(sentence: str, rank_start: int, rank_end: int, figure: Figure, mentions: list[Mention]) -> bool:
    """Whether a rank is what a figure is compared with, and so that of another figure: "East missed out on the
    highest growth (3.05%)".

    Not where the rank has its own figure with it, which a group right there says: "well below the highest growth
    of 50% in North".
    """
    if not _SET_AGAINST.search(sentence, 0, rank_start):
        return False
    if "," in sentence[rank_end : figure.start]:
        return True
    behind = next((item for item in mentions if item.start >= figure.end), None)
    named_behind = behind is not None and bool(_ITS_GROUP.fullmatch(sentence, figure.end, behind.start))
    return not named_behind and not any(rank_end <= item.start < figure.start for item in mentions)


def _is_the_others(sentence: str, rank: Rank, figure: Figure, other: Figure, groups: dict[Figure, Mention]) -> bool:
    """Whether, of two figures set against each other, the other one is what the rank word names.

    Of "the highest growth (3.05% against 50%)" the 50%, and of "the steepest decline (10% against 40%)" the 40%.
    Never the figure of a group that the sentence rules out: "it is not North but East that posted the highest
    growth (50% against 3.05%)" gives the rank to the 3.05% of East.
    """
    ruled_out = [bool(_RULED_OUT.search(sentence, 0, groups[item].start)) for item in (figure, other)]
    if any(ruled_out):
        return ruled_out[0] and not ruled_out[1]
    mine, theirs = (abs(figure.value), abs(other.value)) if rank.of_change < 0 else (figure.value, other.value)
    return theirs > mine if rank.extreme > 0 else theirs < mine


def _how_summed_up(text: str) -> set[str]:
    """ "mean", "median", "sum" or "rate": the ways of summing up many rows that a text names."""
    found = _aspects(text) & {"mean", "median", "sum"}
    if _AS_A_RATE.search(text):
        return found | {"rate"}
    return found | {"sum"} if _AS_A_SHARE.search(text) else found


def _same_thing(ranked: str, then: str, names: Names) -> bool:
    """Whether the words after a rank go on about what is ranked: "the highest total, with revenue of 1,650".

    Not where they name another column or another way of summing up: "the highest revenue, with units of 82",
    "the highest total, with a mean unit price of 250.22". A rank that names no way may be that of a total, a
    mean or a median, and never that of a rate.
    """
    columns, others = names.measures(ranked), names.measures(then)
    if columns and others and not columns & others:
        return False
    how, new = _how_summed_up(ranked), _how_summed_up(then)
    another_way = ("rate" in how and "rate" not in new) or (not how and bool(new & {"mean", "median"}))
    if others and not columns and another_way:
        # "The highest win rate, … 2.4 million in revenue", "the highest sales, with a mean unit price of 250.22":
        # a column that the rank does not name, and not counted as what is ranked.
        return False
    if "rate" in how and new == {"mean"} and not others:
        return True  # "the highest win rate, averaging 67.15%"
    return new <= how or (not how and len(new) == 1 and "rate" not in new)


def _says_a_change(text: str, names: Names) -> bool:
    """Whether a text has a word for a change that is not the name of what was measured."""
    return any(not names.says_what_was_measured(found.group(0)) for found in _DIRECTION.finditer(text))


def _rank_of_change(
    sentence: str,
    begin: int,
    figure: Figure,
    start: int,
    figures: list[Figure],
    marked: list[tuple[int, int, str]],
    mentions: list[Mention],
    names: Names,
) -> Rank | None:
    """ "The highest growth (68.61%)": the rank, and whether it is one among increases or among decreases.

    Nothing where no change is ranked, and an empty rank where one is ranked that is not this figure.
    """

    def rank(said: re.Match[str], word: str, counted: Any = None, by_falling: bool = False) -> Rank | None:
        if names.says_what_was_measured(word):
            return None  # "the highest loss" of a column of losses is the highest of its values
        direction = _DIRECTION.fullmatch(word)
        # "The largest improvement, with days late down 51.59%": what improved by falling is ranked among the falls.
        up = bool(direction and direction.group("up")) and not by_falling
        # "The best growth" is the highest, and "the worst decline" the largest too.
        most = up if said.group("best") else not up if said.group("worst") else bool(said.group("most"))
        return Rank(1 if most else -1, 1 if up else -1, counted, of_all)

    of_all = False

    following = min((other.start for other in figures if other.start >= figure.end), default=len(sentence))
    behind = _outline(sentence, figure.end, following, marked, names)
    after = _CHANGE_RANK_AFTER.match(behind)
    if after and after.group("theirs"):
        # "At 3.05%, East posted the highest growth" ranks East's figure, which stands in front of its group.
        # In "North grew 50%, South saw the steepest decline", "North: 50%, South saw…" and "it grew 21.1%, LATAM
        # saw…" the figure has a subject of its own, and the rank is that of a figure that the sentence leaves out.
        fronted = _FRONTED.search(sentence, 0, figure.start)
        if fronted is None or any(fronted.start() <= item.start and item.end <= figure.start for item in mentions):
            after = None
    if after:
        word = after.group("noun") or after.group("then") or after.group("growing") or after.group("own")
        if word is None and not behind[after.end() :].startswith(" #"):
            # "Grew 3.05%, the fastest of the three regions": the verb says what is ranked.
            said = _SAID_BEFORE.search(sentence[start : figure.start])
            word = said.group(0).split()[0] if said else None
        # "The lowest growth of all three regions" counts those that fell, "the largest absolute rise" the amounts.
        of_all = bool(re.match(r"\s(?:of|among|across)\s(?:all|any)\b", behind[after.end() :], re.I))
        how = _HOW_RANKED.search(sentence, figure.end, following)
        described = how.group("how") if how else ""
        counted = "amount" if _AS_AMOUNT.search(described) else "percent" if _AS_PERCENT.search(described) else None
        return rank(after, word, counted) if word else None
    ranks = list(_CHANGE_RANK.finditer(sentence, begin, figure.start))
    if not ranks:
        return None
    found, before = ranks[-1], sentence[: ranks[-1].start()]
    between = _outline(sentence, found.end(), figure.start, marked, names)
    said = _RANKED_CHANGE.fullmatch(between)
    word = (said.group("noun") or said.group("growing")) if said else None
    if said is None and (lead := _CHANGE_SAID.search(before)) and _RANKED_AS_SAID.fullmatch(between):
        word = lead.group("noun") or lead.group("verb")  # "growth was strongest in …", "grew the most"
    if word is None:
        return None
    of_all = bool(said and (said.group("all") or said.group("every")))
    if "§" in between and any(mark == "§" and figure.end <= first < following for first, _, mark in marked):
        return _NO_RANK  # "the fastest-growing region from … to …, grew 16.81% between …": two different times
    # "Fell 42.44%, the steepest decline, Torino Centro 21.86%": the rank is that of the figure before.
    if begin and _APPOSITION.fullmatch(sentence, begin, found.start()):
        return _NO_RANK
    if _DENIED.search(before) or _HEDGED.search(before) or _OWN.search(before):
        return _NO_RANK
    if _set_against(sentence, found.start(), found.end(), figure, mentions):
        return _NO_RANK
    if _NOT_THIS.search(sentence, found.end(), figure.start):
        return _NO_RANK
    # "The largest declining region" is the largest of those that decline, unlike "the top-growing region".
    if said and said.group("growing") and _EXTREME.fullmatch(found.group(0)) and sentence[found.end()] != "-":
        return _NO_RANK
    described = sentence[found.end() : figure.start]
    noun = re.search(rf"\b(?:{_CHANGE_NOUNS})\b", described, re.I)
    described = described[: noun.start()] if noun and said else ""
    counted = "amount" if _AS_AMOUNT.search(described) else "percent" if _AS_PERCENT.search(described) else None
    if terms := _IN_TERMS.search(sentence, found.end(), figure.start):
        counted = "amount" if terms.group("amount") else "percent"  # "the largest increase in absolute terms"
    if _of_another_group(sentence, found.start(), found.end(), figure, mentions):
        return _NO_RANK
    fell = word.lower().startswith("improv") and re.search(
        rf"\b(?:{_DOWN})\b", sentence[found.end() : figure.start], re.I
    )
    return rank(found, word, counted, bool(fell))


def _extreme(
    sentence: str,
    figure: Figure,
    start: int,
    figures: list[Figure],
    mentions: list[Mention],
    periods: list[Period],
    names: Names,
) -> Rank:
    """Whether the sentence calls the figure the highest or the lowest one, and if so, of which changes."""
    begin = max((other.end for other in figures if other.end <= figure.start), default=0)
    marked = [(item.start, item.end, "¤") for item in mentions] + [(item.start, item.end, "§") for item in periods]
    of_changes = _rank_of_change(sentence, begin, figure, start, figures, marked, mentions, names)
    if of_changes is not None:
        return of_changes
    match, behind = _EXTREME_AFTER.search(sentence[figure.end :]), figure.end
    if match is None:
        # "Reached 1,300 in June 2025, the highest monthly figure": the time of the figure stands between.
        when = next((item for item in periods if item.start >= figure.end), None)
        if when and re.fullmatch(r"\s(?:in|during|for|on|over)\s(?:the\s)?", sentence[figure.end : when.start]):
            match, behind = _EXTREME_AFTER.search(sentence[when.end :]), when.end
    if match:
        ranked_at = behind + match.end()
        if any(_IN_A_TIME.fullmatch(sentence, ranked_at, item.start) for item in periods):
            return _NO_RANK  # "…was the highest in the first half of 2025": a rank within that time only
        following = [word.strip(".,;:)") for word in sentence[ranked_at:].split()]
        if following and names.is_group_column(following[0]):
            # "Grew 8%, the largest region" ranks the region; "made 1,650, the largest region by revenue" the 1,650.
            by_value = len(following) > 1 and following[1].lower() in ("by", "total", "totals", "figure", "value")
            if not by_value or _SAID_BEFORE.search(sentence[start : figure.start]):
                return _NO_RANK
        return Rank(1 if match.group("most") else -1)
    found = list(_EXTREME.finditer(sentence, begin, figure.start))
    if len({bool(item.group("most")) for item in found}) != 1:
        return _NO_RANK
    match = found[-1]
    if begin and _APPOSITION.fullmatch(sentence, begin, match.start()):
        return _NO_RANK  # the rank of the figure before
    between = sentence[match.end() : figure.start]
    if _SIGNED.search(between):
        return _NO_RANK  # "the most negative change" is the lowest and not the largest
    if _NOT_THIS.search(between):
        return _NO_RANK
    first = re.sub(r"['’]s$", "", between[:40].strip().split(" ")[0].strip(".,;:()"))
    # "The largest region grew 8%" ranks the region and not its growth, and "the largest region has a win rate
    # of 73%" not its win rate. "The largest region by revenue (1,650)" ranks the 1,650.
    if _says_a_change(between, names):
        return _NO_RANK
    if names.is_group_column(first) and not _BY_ITS_VALUE.fullmatch(
        _outline(sentence, match.end(), figure.start, marked, names)
    ):
        return _NO_RANK
    # "The highest revenue with 1,650", but not "the highest revenue, Europe has 1,650".
    if match.start() < start and any(match.end() <= item.start < figure.start for item in mentions):
        return _NO_RANK
    # "Has the highest revenue and a win rate of 73.25%": the figure is that of what the next part names.
    or_total = False
    if breaks := list(_BREAK.finditer(between)):
        last, tail = breaks[-1], _TAIL.match(sentence, figure.end)
        assert tail is not None
        ranked, then = between[: last.start()], between[last.end() :] + tail.group(0)
        if not (_LEADS_TO_FIGURE.fullmatch(between, last.end()) or _IT_IS.fullmatch(between, last.end())):
            # Unless that part goes on about what is ranked: "the highest total, with revenue of 1,650".
            again = _outline(sentence, match.end() + last.end(), figure.start, marked, names)
            again = _STRETCH_OF_TIME.sub("", again)  # "with sales from January 2024 to June 2025 of …"
            if not _GOES_ON.fullmatch(last.group(0)) or _NEXT_THING.search(again):
                return _NO_RANK
        how, new = _how_summed_up(ranked), _how_summed_up(then)
        # "The highest total, with a mean of 826.25": right where the total of that group is the highest.
        total_then_mean = how == {"sum"} and bool(new) and new <= {"mean", "median"}
        total_then_mean = total_then_mean and names.measures(then) <= names.measures(ranked)
        if not total_then_mean and not _same_thing(ranked, then, names):
            return _NO_RANK
        # "The highest revenue, with a mean of 4,990.78": the highest in total, perhaps, and not on average.
        or_total = total_then_mean or (not how and bool(new & {"mean", "median"}))
    if _SAID_AFTER.search(sentence[figure.end :]) or _HOW_FAR_AFTER.search(sentence[figure.end :]):
        return _NO_RANK  # "has the most revenue, a 68.61% increase": the rank is that of the revenue
    if _DENIED.search(sentence[: match.start()]) or _HEDGED.search(sentence[: match.start()]):
        return _NO_RANK
    if _set_against(sentence, match.start(), match.end(), figure, mentions):
        return _NO_RANK
    if _of_another_group(sentence, match.start(), match.end(), figure, mentions):
        return _NO_RANK
    return Rank(1 if match.group("most") else -1, or_total=or_total)


def _said_to_change(before: str, after: str, names: Names) -> bool:
    """ "Grew 8%", "an 8% increase". Not "losses of 100" where the file has a column of losses."""
    said = _SAID_BEFORE.search(before)
    if said and not names.says_what_was_measured(said.group(0).split()[0].strip("(")):
        return True
    return bool(_SAID_AFTER.search(after))


def read_claims(text: str, names: Names, around: str = "") -> list[Claim]:
    """Every figure of a text with what is said about it."""
    around = normalise(around)
    context = around
    claims: list[Claim] = []
    for sentence in _SENTENCE_END.split(normalise(text)):
        figures = find_figures(sentence)
        if figures:
            claims += _claims_of(sentence, figures, names, context)
        context = f"{around}. {sentence}"
    return claims


def _claims_of(sentence: str, figures: list[Figure], names: Names, context: str) -> list[Claim]:
    mentions, periods = names.groups(sentence), find_periods(sentence)
    around_mentions, around_periods = names.groups(context), find_periods(context)
    protected = [(item.start, item.end) for item in mentions]
    protected += [(item.start, item.end) for item in periods] + [(item.start, item.end) for item in figures]
    parts = _parts(sentence, protected, figures)
    compared = _pair_compared(sentence, figures, mentions)
    in_order = _pair_in_order(sentence, figures, mentions) | compared
    against = {
        first: second for first, second in itertools.pairwise(figures) if first in compared and second in compared
    }
    handed_on: dict[Figure, Rank] = {}
    dated = _pair_in_order(sentence, figures, periods)
    ranked = not _narrowed(sentence, mentions, names)
    # "Grew the most (20.85% and 21.1%)": a rank that several figures share says nothing of one of them.
    shared = {figure for run in _runs(sentence, figures) for figure in run}
    in_time, up_to_now = bool(_TIME_LIMIT.search(sentence)), bool(_UP_TO_NOW.search(sentence))
    claims = []
    for figure in figures:
        index = next(i for i, (_, end) in enumerate(parts) if figure.start < end or i == len(parts) - 1)
        start, end = parts[index]
        part, before = sentence[start:end], sentence[start : figure.start]
        own = [in_order[figure]] if figure in in_order else mentions if _TOGETHER.search(part) else None
        when = Near(own=[dated[figure]]) if figure in dated else _near(periods, parts, index, around_periods)
        when.own = _beside(when.own, figure, figures)
        rank = handed_on.get(figure, _NO_RANK)
        if ranked and figure not in shared and not rank.extreme:
            rank = _extreme(sentence, figure, start, figures, mentions, periods, names)
            # "East trails North on growth, the highest of all (3.05% against 50%)": where the two figures of two
            # groups are set against each other, the rank is that of the figure that it fits.
            other = against.get(figure)
            if rank.extreme and other is not None and _is_the_others(sentence, rank, figure, other, compared):
                handed_on[other], rank = rank, _NO_RANK
        claims.append(
            Claim(
                figure=figure,
                sentence=sentence,
                part=part,
                before=before,
                parts=parts,
                index=index,
                mentions=mentions,
                around_mentions=around_mentions,
                own_mentions=own,
                figures=figures,
                periods=when,
                direction=_direction(part, figure.start - start, figure.end - start, sentence[:start]),
                extreme=rank.extreme,
                ranked_change=rank.of_change,
                ranked_as=rank.counted,
                rank_in_time=in_time,
                rank_up_to_now=up_to_now,
                rank_of_all=rank.of_all,
                rank_or_total=rank.or_total,
                is_change=_said_to_change(before, sentence[figure.end :], names),
                is_level=bool(_LEVEL.search(said := sentence[: figure.start]) and not _NO_LEVEL.search(said)),
                is_start=bool(_FROM.search(said)),
                is_share=bool(_SHARE.search(part)),
                is_overall=bool(_OVERALL.search(part)),
                aspects=_aspects(part),
                nearest_aspect=_nearest_aspect(before, sentence[figure.end :]),
                sentence_aspects=_aspects(sentence),
                around_aspects=_aspects(context),
                part_columns=names.columns(part),
                sentence_columns=names.columns(sentence),
                around_columns=names.columns(context),
            )
        )
    return claims


def _runs(sentence: str, items: list[Any]) -> list[list[Any]]:
    """Items that form a list: "A, B and C"."""
    runs: list[list[Any]] = []
    for item in items:
        if runs and _LISTED.fullmatch(sentence[runs[-1][-1].end : item.start]):
            runs[-1].append(item)
        else:
            runs.append([item])
    return [run for run in runs if len(run) > 1]


def _pair_in_order(sentence: str, figures: list[Figure], names: list[Any]) -> dict[Figure, Any]:
    """ "A and B made 10 and 20": the first figure belongs to the first name."""
    pairs: dict[Figure, Any] = {}
    for values in _runs(sentence, figures):
        named = [run for run in _runs(sentence, names) if len(run) == len(values)]
        before = [run for run in named if run[-1].end <= values[0].start]
        if closest := (before[-1:] or named[:1]):
            pairs.update(zip(values, closest[0], strict=True))
    return pairs


def _pair_compared(sentence: str, figures: list[Figure], mentions: list[Mention]) -> dict[Figure, Mention]:
    """ "East made more than South (3,305 against 1,650)": two groups, and their two figures in the same order."""
    pairs: dict[Figure, Mention] = {}
    for first, second in itertools.pairwise(figures):
        opened = sentence.rfind("(", 0, first.start)
        if (
            len(mentions) == 2
            and mentions[1].end <= opened
            and ")" not in sentence[opened : first.start]
            and _AGAINST.fullmatch(sentence, first.end, second.start)
        ):
            pairs.update({first: mentions[0], second: mentions[1]})
    return pairs

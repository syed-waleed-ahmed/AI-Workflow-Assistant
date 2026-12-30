"""What a sentence says about a figure: its unit and precision, the group, period and direction."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal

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

_UP = (
    r"grew|grow(?:s|n|ing|th)?|increas(?:e|es|ed|ing)|rose|ris(?:e|es|en|ing)|gain(?:s|ed|ing)?|climb(?:s|ed|ing)?"
    r"|jump(?:s|ed|ing)?|surg(?:e|es|ed|ing)|expan(?:d|ds|ded|sion)|improv(?:e|ed|es|ing|ement)|up|higher|uplift"
    r"|accelerat(?:ed|ion)|above|more|greater"
)
_DOWN = (
    r"fell|fall(?:s|en|ing)?|declin(?:e|es|ed|ing)|decreas(?:e|es|ed|ing)|drop(?:s|ped|ping)?|down|lower"
    r"|los(?:s|t|es|ing)|shr(?:ank|ink|inks|unk|inking)|contract(?:ed|ion)|reduc(?:ed|tion)|sl(?:id|ipped|umped)"
    r"|plunged|downturn|below|less|fewer"
)
_DIRECTION = re.compile(rf"\b(?:(?P<up>{_UP})|(?P<down>{_DOWN}))\b", re.I)
_ADVERB = r"(?:\s(?:by|only|merely|just|a|an|about|around|roughly|approximately|nearly|almost|over|some|another|modest(?:ly)?|slight(?:ly)?|sharp(?:ly)?|strong(?:ly)?|of|at|was|is|:|up to))*"
_PLAIN_COMPARISON = r"above|below|more|less|fewer|greater|higher|lower"
_SAID_BEFORE = re.compile(rf"\b(?!(?:{_PLAIN_COMPARISON})\b)(?:{_UP}|{_DOWN}){_ADVERB}\s?\(?\s?[$€£¥]?$", re.I)
_SAID_AFTER = re.compile(
    r"^\s(?:(?!(?:of|in|for|and|to|from|with|while|the|by|on|at|is|was|are|were|has|had|remain\w*)\b)[a-z]+[\s-]){0,3}?(?:increase|growth|rise|gain|jump"
    r"|surge|improvement|uplift|expansion|decline|decrease|drop|fall|loss|reduction|contraction|slump|higher|lower"
    r"|more|less|fewer|greater)\b",
    re.I,
)
_MOST = r"highest|largest|biggest|greatest|longest|most|top"
_LEAST = r"lowest|smallest|shortest|least|fewest"
_RANKED = r"(?<!second )(?<!third )(?<!next )(?<!2nd )(?<!3rd )(?<!the two )(?<!of the )"
_EXTREME = re.compile(rf"\b{_RANKED}(?:(?P<most>{_MOST})|(?P<least>{_LEAST}))\b", re.I)
_EXTREME_AFTER = re.compile(rf"^\)?,?\s(?:which\sis\s|is\s)?the\s(?:(?P<most>{_MOST})|(?P<least>{_LEAST}))\b", re.I)
_LEVEL = re.compile(r"\b(?<!up )(?:to|from)\s[$€£¥]?$", re.I)
_FROM = re.compile(r"\bfrom\s[$€£¥]?$", re.I)
_NO_LEVEL = re.compile(  # "growth of 5% to 8%", "compared to 8%"
    r"\b(?:(?:of|by|between)\s[-+−$€£¥]*[\d.,]+\s?%?|compared|relative|close|equal|similar|due|up)\sto\s[$€£¥]?$", re.I
)
_SHARE = re.compile(
    r"\b(?:shares?|account(?:s|ed|ing)? for|hold(?:s|ing)?|held|contribut(?:es|ed|ing|ion)|represent(?:s|ed|ing)?"
    r"|makes? up|made up|compris(?:es|ed)|of (?:the |all )?(?:total|overall|rows|orders|revenue|sales|records|values))\b",
    re.I,
)

# ---------------------------------------------------------------- one figure in its sentence

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[\"'(\[]?[A-Z0-9])|\n+")
_BREAK = re.compile(
    r",\s+|;\s*|\s(?:and|while|whereas|but|versus|vs\.?|than|compared (?:to|with)|against|followed by|plus|or|with)\s"
    r"|\s[–—-]\s|:\s",
    re.I,
)
_LISTED = re.compile(r"\s?(?:,|,?\sand|,?\sor|/)\s?")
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


def _extreme(
    sentence: str, figure: Figure, start: int, figures: list[Figure], mentions: list[Mention], names: Names
) -> Literal[-1, 0, 1]:
    """Whether the sentence calls the figure the highest or the lowest one."""
    match = _EXTREME_AFTER.search(sentence[figure.end :])
    if match is None:
        begin = max((other.end for other in figures if other.end <= figure.start), default=0)
        found = list(_EXTREME.finditer(sentence, begin, figure.start))
        if len({bool(item.group("most")) for item in found}) != 1:
            return 0
        match = found[-1]
        between = sentence[match.end() : figure.start]
        # "The largest region grew 8%" ranks the region and not its growth.
        if _DIRECTION.search(between) or names.group_columns.search(between[:40].strip().split(" ")[0]):
            return 0
        # "The highest revenue with 1,650", but not "the highest revenue, Europe has 1,650".
        if match.start() < start and any(match.end() <= item.start < figure.start for item in mentions):
            return 0
    return 1 if match.group("most") else -1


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
    in_order = _pair_in_order(sentence, figures, mentions)
    dated = _pair_in_order(sentence, figures, periods)
    claims = []
    for figure in figures:
        index = next(i for i, (_, end) in enumerate(parts) if figure.start < end or i == len(parts) - 1)
        start, end = parts[index]
        part, before = sentence[start:end], sentence[start : figure.start]
        own = [in_order[figure]] if figure in in_order else mentions if _TOGETHER.search(part) else None
        when = Near(own=[dated[figure]]) if figure in dated else _near(periods, parts, index, around_periods)
        when.own = _beside(when.own, figure, figures)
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
                extreme=_extreme(sentence, figure, start, figures, mentions, names),
                is_change=bool(_SAID_BEFORE.search(before) or _SAID_AFTER.search(sentence[figure.end :])),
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

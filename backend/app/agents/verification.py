"""Verification of an analysis against the computations that back it.

Deterministic checks, none of which relies on the model grading itself:

1. Evidence sufficiency (before the report is written): were results actually computed?
2. Key metrics: the model says where a value stands, and the value is copied from there.
3. Figures in the text: each is compared with the results its section cites, by unit, at the
   precision shown, and with the group, period, measure and direction that the sentence names.

A figure is *checked* when a result says the same, a *mismatch* when none does, and *not checked*
when the text leaves open what the figure is about.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any

from app.agents.claims import PERCENT_WORDS, Claim, Figure, Mention, Near, Period, names_in, read_claims, shares_a_word
from app.agents.evidence import EvidenceLedger, sanitize_text
from app.agents.facts import (
    DATASET,
    NOTE,
    SETTING,
    CellNotFound,
    Fact,
    Span,
    dataset_facts,
    evidence_facts,
    find_cell,
    find_dataset_value,
    parse_period,
    show,
    statistic,
)
from app.schemas.report import Anomaly, CheckResult, FigureCheck, Finding, KeyMetric, MetricReference, ReportDraft

# With this many digits, a figure does not equal an unrelated result by chance.
_TELLING_DIGITS = 4
_LIMIT_WORDS = re.compile(
    r"\b(?:above|over|below|under|least|most|than|threshold|limits?|cut-?off|top|bottom|score|between|exceed\w*|from|to|rule|required|iqr)\b"
    r"|[<>≥≤=]",
    re.I,
)
_ONE_PERIOD_OF = re.compile(
    r"\b(?:peak\w*|high\w*|low\w*|best|worst|strong\w*|weak\w*|larg\w+|small\w*|max\w*|min\w*|top|bottom|month\w*"
    r"|quarter\w*|week\w*|day|daily|start\w*|end\w*|first|last|began|finish\w*)\b",
    re.I,
)
_NAMED_CHANGE = re.compile(r"change|growth")
_ABOUT_CHANGES = re.compile(r"\b(?:growth|changes?|declines?|increases?|decreases?)\b", re.I)

# ---------------------------------------------------------------- one figure against one fact


@dataclass(frozen=True)
class _Verdict:
    result: CheckResult
    reason: str | None = None
    vague: bool = False  # the fact is about the whole file and says nothing of the group named


_AGREES = _Verdict("checked")
Section = Finding | Anomaly | MetricReference


def _same_value(figure: Figure, fact: Fact, part: str) -> bool:
    size = abs(fact.value)
    if fact.counted and not figure.percent and re.fullmatch(r"[\d,]*\.\d+", figure.text):
        return False  # "3.00" is no number of rows
    if figure.percent:
        if fact.kind == "amount":
            return False
        # A rate may be stored as 0.125 and written as 12.5%.
        as_percent = figure.low <= size * 100 <= figure.high
        if fact.kind == "fraction":
            return as_percent
        return figure.low <= size <= figure.high or (fact.kind == "either" and as_percent)
    if fact.kind == "percent" and not PERCENT_WORDS.search(part):
        return False
    return figure.low <= size <= figure.high


def _may_be(claim: Claim, fact: Fact) -> bool:
    if fact.name == SETTING and not _LIMIT_WORDS.search(claim.part):
        return False
    if fact.name in (SETTING, NOTE) and claim.is_change:
        return False
    return _same_value(claim.figure, fact, claim.part)


def _named(mentions: Iterable[Mention], column: str | None = None) -> str:
    values = [pair[1] for item in mentions for pair in item.pairs[:1] if column is None or pair[0] == column]
    return " or ".join(dict.fromkeys(values)) or "another group"


def _weigh(near: Near, agrees: Any, missing: str, wrong: str) -> _Verdict:
    """Judge what the sentence names, the closest words first."""
    if near.own:
        return _AGREES if any(map(agrees, near.own)) else _Verdict("mismatch", wrong)
    if near.before:
        if any(map(agrees, near.before)):
            return _AGREES
        # "…, and with 28%, Europe is second": the name may still follow.
        return _Verdict("not_checked", missing) if any(map(agrees, near.after)) else _Verdict("mismatch", wrong)
    if near.after:
        return _AGREES if any(map(agrees, near.after)) else _Verdict("mismatch", wrong)
    if any(map(agrees, near.around)):
        return _AGREES
    return _Verdict("not_checked", missing)


def _judge_groups(claim: Claim, fact: Fact) -> Iterator[_Verdict]:
    pairs = (*fact.groups, *fact.scope)
    if fact.versus:
        near = claim.groups()
        named = [*near.own, *near.before, *near.after, *near.around]
        if named and not any(pair[1] in fact.versus for item in named for pair in item.pairs):
            yield _Verdict("mismatch", f"{fact.source} compares {' and '.join(fact.versus)}")
        return
    if fact.outcome:
        near = claim.groups(fact.outcome[0])
        if near.own and not any(fact.outcome in item.pairs for item in near.own):
            yield _Verdict(
                "mismatch", f"{fact.source} counts {fact.outcome[1]}, not {_named(near.own, fact.outcome[0])}"
            )
    if not pairs:
        named = [item for item in claim.groups().own if fact.outcome not in item.pairs]
        if named and not claim.is_overall and fact.name not in (SETTING, NOTE):
            yield _Verdict(
                "not_checked", f"{_source(fact)} gives this without a split, not for {_named(named)}", vague=True
            )
        return
    verdicts = []
    for column, value in pairs:
        near = claim.groups(column)
        named = near.own or near.before or near.after
        verdict = _weigh(
            near,
            lambda item, pair=(column, value): pair in item.pairs,
            missing=f"{_source(fact)} gives this for {column} = {value}, which the sentence does not say",
            wrong=f"{_source(fact)} gives this for {value}, not for {_named(named, column)}",
        )
        verdicts.append(verdict)
    if fact.listed and any(verdict is _AGREES for verdict in verdicts):
        verdicts = [verdict for verdict in verdicts if verdict.result != "not_checked"]
    yield from verdicts


def _label(spans: Iterable[Span]) -> str:
    return " and ".join(f"{span.start} to {span.end}" if span.start != span.end else str(span.start) for span in spans)


def _judge_period(claim: Claim, fact: Fact, coverage: list[Span]) -> Iterator[_Verdict]:
    near = claim.periods
    if not fact.spans:
        if (
            near.own
            and fact.name not in (SETTING, NOTE)
            and not any(_is_whole_file(item, coverage) for item in near.own)
        ):
            yield _Verdict("not_checked", f"{_source(fact)} gives this for the whole period of the data")
        return
    whole = Span(min(span.start for span in fact.spans), max(span.end for span in fact.spans))
    nested: list[Period] = []

    def agrees(period: Period) -> bool:
        if any(period.matches(span) for span in (*fact.spans, whole)):
            return True
        if any(end.matches(span) for end in period.ends for span in fact.spans):
            return True
        if claim.is_start and not near.own and period.span and whole.end < period.span.start:
            return True  # "in 2025 it fell from…": the value before
        if period.span and period.span.covers(whole) and _ONE_PERIOD_OF.search(claim.part):
            return True  # "in 2024 the best month reached…"
        if period.span is None or period.span.overlaps(whole):
            nested.append(period)
        return False

    where = f"{_source(fact)} gives this for {_label(fact.spans)}"
    if len(fact.spans) == 2 and len(near.own) == 2:  # "Q4 2025 was 3.9% above Q1 2024"
        if not all(map(agrees, near.own)):
            yield _Verdict("mismatch", f"{where}, not for the periods named")
        return
    if (claim.is_start or claim.is_level) and not fact.end and not (near.own or near.before or near.after):
        yield _Verdict("not_checked", f"{where}, which the sentence does not say")
        return
    verdict = _weigh(near, agrees, missing=where, wrong=f"{where}, not for the period named")
    if verdict.result == "mismatch" and nested:
        yield _Verdict("not_checked", where)
    elif verdict.result == "mismatch" or near.own or near.before:
        yield verdict


def _is_whole_file(period: Period, coverage: list[Span]) -> bool:
    return any(period.span is not None and period.span.covers(data) for data in coverage)


def _judge_meaning(claim: Claim, fact: Fact) -> Iterator[_Verdict]:
    """Is it about the same thing: a change or a level, up or down, this column or that one?"""
    source = _source(fact)
    if claim.is_change and not claim.is_level and not fact.change and fact.name not in (SETTING, NOTE):
        yield _Verdict("mismatch", f"{source} gives this as a value, not as a change")
    if fact.change:
        if claim.is_level and not _ABOUT_CHANGES.search(claim.part):
            yield _Verdict("mismatch", f"{source} gives this as a change, not as a value")
        if claim.is_share and not claim.is_change and claim.direction == 0:
            yield _Verdict("mismatch", f"{source} gives this as a change, not as a share")
        stated = (-1 if claim.figure.value < 0 else 1) if claim.figure.signed else claim.direction
        actual = _direction_of(claim, fact)
        if stated and actual and stated != actual:
            yield _Verdict("mismatch", f"{source} has {show(fact)}, which is the other direction")
        elif not stated and actual < 0 and _NAMED_CHANGE.search(fact.name):
            yield _Verdict("mismatch", f"{source} has {show(fact)}; the text does not say that it is a decrease")
    if (claim.is_start and fact.end == "finish") or (claim.is_level and not claim.is_start and fact.end == "start"):
        yield _Verdict("mismatch", f"{source} gives this as the {_SIDES[fact.end]} value")
    if not _fits_aspect(claim, fact):
        yield _Verdict("mismatch", f"{source} gives this as {_NAMES.get(_aspect(fact) or '', repr(fact.name))}")


def _judge_rank(claim: Claim, fact: Fact, facts: list[Fact]) -> Iterator[_Verdict]:
    """ "The lowest satisfaction (3.34)" is wrong when the same result has a lower one."""
    if not claim.extreme or fact.listed or not (fact.groups or fact.spans):
        return
    if claim.ranked_change and not fact.change:
        return  # "the largest rise, to 3.0": what is ranked is the rise and not the value it led to
    if claim.rank_up_to_now and (fact.change or fact.spans):
        return  # "the largest increase so far", "the highest month so far": which periods came before is not known
    if claim.ranked_as and fact.kind in _COUNTED_OTHERWISE[claim.ranked_as]:
        return  # "the largest absolute increase, up 76.87%": what is ranked is the amount
    if claim.rank_or_total and fact.agg in ("mean", "median"):
        # "The highest revenue, with a mean of 4,990.78" is right where the total of that group is the highest.
        place = (fact.measures, fact.groups, fact.spans)
        totals = [
            other for other in facts if other.agg == "sum" and (other.measures, other.groups, other.spans) == place
        ]
        if any(not _ahead(claim, total, facts, False) for total in totals):
            return
    # "The largest change" may be the highest or the largest in size: a mismatch only when it is neither.
    either = fact.change and not claim.ranked_change and not claim.direction
    ahead = [_ahead(claim, fact, facts, by_size) for by_size in ((False, True) if either else (False,))]
    if all(ahead) and (first := ahead[-1]):
        name = " / ".join(pair[1] for pair in first.groups) or _label(first.spans)
        yield _Verdict("mismatch", f"{fact.source} has {show(first)} for {name}")


def _ahead(claim: Claim, fact: Fact, facts: list[Fact], by_size: bool) -> Fact | None:
    """A result of the same kind that stands in front of this one, whichever way the two are compared."""
    downwards = fact.change and (claim.ranked_change or claim.direction) < 0  # "the largest decline"
    sign = -claim.extreme if downwards else claim.extreme

    def size(other: Fact) -> float:
        return (abs(other.value) if by_size else other.value) * sign

    def place(other: Fact) -> dict[str, Any]:
        return {**dict(other.groups), "": other.spans}

    own = place(fact)

    def same_statistic(other: Fact) -> bool:
        if statistic(other) == statistic(fact) or other.name in own.values() or fact.name in own.values():
            return True
        # The value of a period has several names: a row of the table, `first_value`, `earlier`. A change has
        # one: a month's `change_pct` is no rival of `change_pct_first_to_last_period`.
        return bool(fact.spans) and not fact.change

    same_kind = [
        other
        for other in facts
        if (other.source, other.measures, other.agg, other.kind, other.change)
        == (fact.source, fact.measures, fact.agg, fact.kind, fact.change)
        and place(other).keys() == own.keys()
        and same_statistic(other)
    ]
    within = _named_range(claim, fact)
    ahead: Fact | None = None
    for dimension in own:
        rivals = [other for other in same_kind if {k for k, v in place(other).items() if v != own[k]} == {dimension}]
        if dimension == "":
            if claim.rank_in_time:
                continue  # "before May, the largest increase was…": which periods count is not known
            if within:  # "in 2025, the strongest month was July"
                rivals = [other for other in rivals if all(within.covers(span) for span in other.spans)]
        if fact.change and claim.extreme < 0 and not by_size and not claim.rank_of_all:
            # "The lowest growth" is the smallest of those that grew: what fell did not grow at all.
            rivals = [other for other in rivals if other.value * fact.value > 0]
        if not rivals:
            continue
        best = max(rivals, key=size)
        # Two values that look the same at the precision shown share the rank.
        if size(best) <= size(fact) or (best.value * fact.value > 0 and _same_value(claim.figure, best, claim.part)):
            return None
        ahead = ahead or best
    return ahead


def _named_range(claim: Claim, fact: Fact) -> Span | None:
    """The time in which a sentence looks for the highest: the year, of "in 2025 the strongest month was July"."""
    near = claim.periods
    spans = [item.span for item in (*near.own, *near.before, *near.after, *near.around) if item.span]
    wider = [span for span in spans if span not in fact.spans and all(span.covers(own) for own in fact.spans)]
    return min(wider, key=lambda span: span.days) if wider and fact.spans else None


_COUNTED_OTHERWISE = {"amount": ("percent", "fraction"), "percent": ("amount",)}
_SIDES = {"start": "earlier", "finish": "later"}
_SUMMARIES = {"mean", "median", "sum"}
_NAMES = {
    "mean": "the average",
    "median": "the median",
    "sum": "the total",
    "max": "the maximum",
    "min": "the minimum",
    "std": "a measure of spread",
    "missing": "a count of missing values",
    "duplicate": "a count of duplicates",
    "unique": "a count of distinct values",
    "outlier": "a count of outliers",
}
_ASPECT_OF_NAME = [
    (re.compile(pattern), aspect)
    for pattern, aspect in (
        (r"missing", "missing"),
        (r"duplicate", "duplicate"),
        (r"^unique$|distinct", "unique"),
        (r"outliers", "outlier"),
        (r"^(?:std|variance)$", "std"),
        (r"^p\d+$", "percentile"),
        (r"^skew|^kurtosis", "skew"),
        (r"modified_z", "z"),
        (r"p_value", "p"),
        (r"slope|intercept", "slope"),
        (r"r_squared", "fit"),
        (r"^r$", "correlation"),
        (r"t_statistic|cohens_d|degrees_of_freedom", "test"),
        (r"_bound$|^threshold$", "bound"),
        (r"^typical_value$", "typical"),
        (r"^max$|^max_value$", "max"),
        (r"^min$|^min_value$", "min"),
    )
]


def _aspect(fact: Fact) -> str | None:
    if fact.agg:
        return fact.agg if fact.agg in _NAMES else None
    return next((aspect for pattern, aspect in _ASPECT_OF_NAME if pattern.search(fact.name)), None)


def _fits_aspect(claim: Claim, fact: Fact) -> bool:
    """Whether the sentence speaks of this kind of number: an average, a total, a count of missing values."""
    if fact.name in (SETTING, NOTE):
        return True
    aspect, nearest = _aspect(fact), claim.nearest_aspect
    if nearest and nearest != aspect:
        if nearest in ("max", "min"):  # "a maximum of 5,300 in March" is a monthly total
            return bool(fact.groups or fact.spans) and (aspect is None or aspect in _SUMMARIES)
        if nearest in _SUMMARIES:
            if aspect is None:
                return not fact.counted or nearest == "sum"  # "a total of 2,400 orders"
        elif nearest not in ("outlier", "typical", "missing", "duplicate", "unique"):
            return False
        elif aspect in (None, *_SUMMARIES, "max", "min"):
            return nearest in ("outlier", "typical")  # "outliers of up to 185,000"
    if aspect in _SUMMARIES:
        named = claim.aspects & _SUMMARIES or claim.sentence_aspects & _SUMMARIES
        return not named or aspect in named
    if aspect in (None, "max", "min") or aspect in claim.aspects:
        return True
    said = claim.sentence_aspects or claim.around_aspects  # under the title "High-salary outliers"
    return aspect != "z" and not claim.aspects - _SUMMARIES and aspect in said


def _judge_column(claim: Claim, fact: Fact, numeric: set[str]) -> Iterator[_Verdict]:
    """Is it said about the column that was measured?"""
    if not fact.measures or (claim.sentence_columns | claim.around_columns) & set(fact.measures):
        return
    if any(shares_a_word(claim.sentence, column) for column in fact.measures):
        return
    reason = f"{_source(fact)} gives this for {' and '.join(fact.measures)}"
    if claim.part_columns & numeric:
        yield _Verdict("mismatch", reason)
    elif claim.sentence_columns & numeric or (fact.counted and fact.row):
        yield _Verdict("not_checked", reason)


def _direction_of(claim: Claim, fact: Fact) -> int:
    direction = (fact.value > 0) - (fact.value < 0)
    if fact.versus:
        # "Europe is 500 higher than LATAM" and "LATAM is 500 lower" are the same result.
        near = claim.groups()
        named = [pair[1] for item in [*near.before, *near.own, *near.after] for pair in item.pairs]
        subject = next((name for name in named if name in fact.versus), None)
        if subject is None:
            return 0
        return -direction if subject == fact.versus[1] else direction
    return direction


def _source(fact: Fact) -> str:
    return "the dataset description" if fact.source == DATASET else fact.source


# ---------------------------------------------------------------- one figure against all facts


@dataclass(frozen=True)
class Checked:
    """What came of one figure, and the fact it agrees with."""

    claim: Claim
    verdict: _Verdict
    fact: Fact | None = None

    def report(self, place: str) -> FigureCheck:
        return FigureCheck(
            text=self.claim.figure.text,
            place=place,
            result=self.verdict.result,
            evidence_id=self.fact.source if self.fact else None,
            reason=self.verdict.reason,
        )


class FigureChecker:
    """Compares the figures of a report with everything that was computed for it."""

    def __init__(self, ledger: EvidenceLedger, profile: dict[str, Any], question: str) -> None:
        columns = [str(column["name"]) for column in profile.get("columns", [])]
        self._evidence = {item.id: item for item in ledger.successful}
        self.facts = [fact for item in ledger.successful for fact in evidence_facts(item, columns)]
        self.facts += dataset_facts(profile)
        self.names = names_in(self.facts, profile)
        self._numeric = {str(item["name"]) for item in profile.get("columns", []) if item.get("kind") == "numeric"}
        self._coverage = _covered_periods(profile)
        self._asked = [claim.figure for claim in read_claims(question, self.names)]

    def check_text(self, text: str, cited: Iterable[str], heading: str = "") -> list[Checked]:
        """Every figure of a text against the results it cites."""
        sources = {*cited, DATASET}
        return [self._check(claim, sources) for claim in read_claims(text, self.names, heading)]

    def _check(self, claim: Claim, cited: set[str]) -> Checked:
        figure = claim.figure
        found = self._best(claim, [fact for fact in self.facts if fact.source in cited])
        if found and found.verdict.result != "mismatch":
            return found
        elsewhere = self._best(claim, [fact for fact in self.facts if fact.source not in cited])
        found_elsewhere = elsewhere is not None and elsewhere.verdict.result == "checked"
        if elsewhere and found_elsewhere and figure.digits >= _TELLING_DIGITS:
            return elsewhere
        if any(figure.low <= abs(asked.value) <= figure.high for asked in self._asked):
            return Checked(claim, _Verdict("not_checked", "repeats a number from the question"))
        if figure.is_small_count:
            return Checked(claim, _Verdict("not_checked", "a small whole number"))
        if found:
            return Checked(claim, found.verdict)
        if elsewhere and found_elsewhere and elsewhere.fact:
            reason = f"only {elsewhere.fact.source} has this value, and it is not cited here"
            return Checked(claim, _Verdict("mismatch", reason))
        return Checked(claim, _Verdict("mismatch", "no cited result has this value"))

    def _best(self, claim: Claim, facts: list[Fact]) -> Checked | None:
        order = {"checked": 0, "not_checked": 1, "mismatch": 2}

        def rank(item: Checked) -> int:
            return 3 if item.verdict.vague else order[item.verdict.result]

        judged = [Checked(claim, self._judge(claim, fact), fact) for fact in facts if _may_be(claim, fact)]
        return min(judged, key=rank) if judged else None

    def _judge(self, claim: Claim, fact: Fact) -> _Verdict:
        unclear = None
        for judged in (
            _judge_meaning(claim, fact),
            _judge_column(claim, fact, self._numeric),
            _judge_groups(claim, fact),
            _judge_period(claim, fact, self._coverage),
            _judge_rank(claim, fact, self.facts),
        ):
            for verdict in judged:
                if verdict.result == "mismatch":
                    return verdict
                if verdict.result == "not_checked":
                    unclear = unclear or verdict
        return unclear or _AGREES

    def fill_in(self, reference: MetricReference) -> KeyMetric:
        """The key metric with the value from the cell it points to.

        The value is right by construction, so what is judged is whether the label fits it.
        Raises `CellNotFound` when there is no such cell.
        """
        evidence = self._evidence.get(reference.evidence_id)
        if evidence:
            cell = find_cell(evidence, self.facts, reference.field, reference.row, reference.label)
        elif reference.evidence_id.lower() == DATASET:
            cell = find_dataset_value(self.facts, reference.field, reference.row)
        else:
            raise CellNotFound(f"there is no result {reference.evidence_id!r}")
        if cell.value is None:
            raise CellNotFound(f"{reference.evidence_id} has no value there")
        value = show(cell.fact) if cell.fact else sanitize_text(str(cell.value))
        verdict = _AGREES
        if cell.fact:
            claims = read_claims(f"{reference.label}: {value}", self.names, reference.context)
            claim = next((claim for claim in reversed(claims) if claim.figure.text == value), None)
            verdict = self._judge(claim, cell.fact) if claim else _AGREES
        return KeyMetric(
            label=reference.label,
            value=value,
            context=reference.context,
            evidence_ids=[evidence.id] if evidence else [],
            check=verdict.result,
            check_reason=verdict.reason,
        )


def _covered_periods(profile: dict[str, Any]) -> list[Span]:
    periods = []
    for column in profile.get("columns", []):
        if column.get("kind") == "datetime" and (stats := column.get("stats")):
            first, last = parse_period(str(stats["min"])[:10]), parse_period(str(stats["max"])[:10])
            if first and last:
                periods.append(Span(first.start, last.end))
    return periods


# ---------------------------------------------------------------- the whole report


@dataclass
class CheckedReport:
    """The key metrics with their values, and what came of every figure."""

    metrics: list[KeyMetric] = field(default_factory=list)
    figures: list[FigureCheck] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)  # key metrics that point at nothing

    @property
    def compared(self) -> int:
        return sum(figure.result != "not_checked" for figure in self.figures)

    @property
    def mismatches(self) -> list[FigureCheck]:
        return [figure for figure in self.figures if figure.result == "mismatch"]


def sections(draft: ReportDraft) -> Iterator[tuple[str, str, str, Section | None]]:
    """Every factual text: its place, the text, the heading it stands under, and what cites results.

    Recommendations and limitations are advice and caveats, not findings, so they are exempt.
    """
    yield "title", draft.title, "", None
    yield "executive_summary", draft.executive_summary, draft.title, None
    for index, metric in enumerate(draft.key_metrics):
        yield f"key_metrics[{index}].context", metric.context, metric.label, metric
    described: list[tuple[str, list[Finding] | list[Anomaly]]] = [
        ("findings", draft.findings),
        ("anomalies", draft.anomalies),
    ]
    for name, items in described:
        for index in range(len(items)):
            item = items[index]
            yield f"{name}[{index}].title", item.title, "", item
            yield f"{name}[{index}].detail", item.detail, item.title, item
    for index, note in enumerate(draft.data_quality):
        yield f"data_quality[{index}]", note, "", None


def check_report(draft: ReportDraft, ledger: EvidenceLedger, profile: dict[str, Any], question: str) -> CheckedReport:
    """Fill in the key metrics and compare every figure of the factual sections.

    A result that a figure agrees with is added to the references of its section.
    """
    checker = FigureChecker(ledger, profile, question)
    report = CheckedReport()
    kept: list[MetricReference] = []
    for reference in draft.key_metrics:
        try:
            metric = checker.fill_in(reference)
        except CellNotFound as exc:
            report.problems.append(f"Key metric {reference.label!r}: {exc}.")
            continue
        place = f"key_metrics[{len(kept)}].value"
        kept.append(reference)
        report.metrics.append(metric)
        report.figures.append(
            FigureCheck(
                text=metric.value,
                place=place,
                result=metric.check or "checked",
                evidence_id=reference.evidence_id if metric.check != "mismatch" else None,
                reason=metric.check_reason,
            )
        )
    draft.key_metrics = kept

    for place, text, heading, section in sections(draft):
        cited = cited_results(draft, section, ledger)
        for checked in checker.check_text(text, cited, heading):
            report.figures.append(checked.report(place))
            source = checked.fact.source if checked.fact else DATASET
            if source not in (*cited, DATASET) and isinstance(section, Finding | Anomaly):
                section.evidence_ids.append(source)
                cited.append(source)
    return report


def cited_results(draft: ReportDraft, section: Section | None, ledger: EvidenceLedger) -> list[str]:
    """The results a section cites; the title, summary and data-quality notes rest on all cited ones.

    The answer to a short follow-up question may be a summary alone, which rests on everything computed.
    """
    if isinstance(section, MetricReference):
        return [section.evidence_id]
    if section is not None:
        return list(section.evidence_ids)
    described: list[Finding | Anomaly] = [*draft.findings, *draft.anomalies]
    cited = [ref for item in described for ref in item.evidence_ids]
    cited += [metric.evidence_id for metric in draft.key_metrics]
    return cited or sorted(ledger.ids())


def describe_problems(report: CheckedReport, limit: int = 15) -> list[str]:
    """What has to be corrected, in words for the model."""
    lines = list(report.problems)
    for figure in report.mismatches:
        lines.append(f"{figure.text} in {figure.place}: {figure.reason}.")
    return lines[:limit]


# ---------------------------------------------------------------- references


_INLINE_REFERENCE = re.compile(r"\s*[(\[]\s*E\d+(?:\s*(?:,|and|&)\s*E\d+)*\s*[)\]]")


def strip_inline_references(draft: ReportDraft) -> ReportDraft:
    """Remove "(E1)"-style citations the model wrote into prose.

    References are carried in each item's `evidence_ids` and rendered as links by every output
    format, so a second copy inside the sentence is only noise.
    """
    draft.executive_summary = _INLINE_REFERENCE.sub("", draft.executive_summary)
    described: list[Finding | Anomaly] = [*draft.findings, *draft.anomalies]
    for item in described:
        item.detail = _INLINE_REFERENCE.sub("", item.detail)
    for metric in draft.key_metrics:
        metric.context = _INLINE_REFERENCE.sub("", metric.context).strip()
    draft.data_quality = [_INLINE_REFERENCE.sub("", note) for note in draft.data_quality]
    return draft


def check_evidence_references(draft: ReportDraft, ledger: EvidenceLedger) -> ReportDraft:
    """Drop references to evidence ids that do not exist, so provenance links are always real."""
    valid = ledger.ids()
    charts = {item.id for item in ledger.successful if item.result and item.result.chart}
    cited: list[Finding | Anomaly] = [*draft.findings, *draft.anomalies]
    for item in cited:
        item.evidence_ids = [ref for ref in item.evidence_ids if ref in valid]
    draft.chart_evidence_ids = list(dict.fromkeys(ref for ref in draft.chart_evidence_ids if ref in charts))
    return draft


def evidence_gaps(ledger: EvidenceLedger) -> str | None:
    """Return a description of what is missing when the evidence cannot support a report."""
    successful = ledger.successful
    if not successful:
        failed = [item for item in ledger.items if not item.ok]
        if failed:
            return (
                "No tool call has succeeded yet. Fix the arguments using the error messages "
                "(check column names and types against the dataset description) and try again."
            )
        return "No analysis has been run yet. Call the tools needed to answer the question."
    return None

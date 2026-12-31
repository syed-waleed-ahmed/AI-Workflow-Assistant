"""Does the figure check catch wrong figures, and does it leave right ones alone?

    python -m scripts.check_verification             # from backend/; no model, no network
    python -m scripts.check_verification --verbose   # also lists every figure of the drafts
    python -m scripts.check_verification --record    # writes new drafts; one Groq request per case

The drafts in `tests/data/drafts` were written by the configured model from computed results, with the
application's own prompt. Figures that are wrong in them are listed in the file, after comparing them
with the results by hand. The script first counts false alarms: right figures that are flagged. It then
puts one mistake at a time into the figures that passed, and counts how often it goes unnoticed.

Exit code 0 means that every known error was found and the rates below hold.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pandas as pd

from app.agents import toolkit
from app.agents.claims import normalise
from app.agents.column_names import resolve_names
from app.agents.evidence import Evidence, EvidenceLedger
from app.agents.facts import DATASET, Fact, Pair
from app.agents.graph import AnalysisSteps
from app.agents.state import AgentState, RunDeps, RunLimits
from app.agents.verification import (
    Checked,
    FigureChecker,
    check_evidence_references,
    check_report,
    cited_results,
    sections,
    strip_inline_references,
)
from app.schemas.report import ReportDraft
from app.tools.dataset_overview import profile_dataframe
from scripts.verification_cases import CASES, Case

DRAFTS = Path(__file__).resolve().parents[1] / "tests" / "data" / "drafts"


def compute(case: Case) -> tuple[EvidenceLedger, dict[str, Any], pd.DataFrame]:
    """Run the computations of a case the way an analysis does."""
    frame = case.data()
    ledger = EvidenceLedger()
    for tool, raw in case.calls:
        call = resolve_names(toolkit.parse_call(tool, raw), frame)
        ledger.add(
            Evidence(
                id=ledger.next_id(),
                tool=tool,
                label=call.label,
                arguments=call.args.model_dump(exclude_none=True, exclude_defaults=True),
                ok=True,
                result=toolkit.execute(call, frame),
            )
        )
    return ledger, profile_dataframe(frame), frame


def record(names: list[str]) -> None:
    """Ask the configured model for one draft per case, through the steps an analysis uses."""
    from app.agents.llm import GroqGateway, RunControl
    from app.core.config import get_settings

    settings = get_settings()
    DRAFTS.mkdir(parents=True, exist_ok=True)
    for case in CASES:
        if names and case.name not in names:
            continue
        ledger, profile, frame = compute(case)
        gateway = GroqGateway(settings)
        deps = RunDeps(
            question=case.question,
            dataset_name=f"{case.name}.csv",
            frame=frame,
            profile=profile,
            history=[],
            gateway=gateway,
            control=RunControl(deadline=time.monotonic() + 300),
            limits=RunLimits(
                max_tool_calls=12, max_agent_rounds=4, request_token_budget=settings.llm_request_token_budget
            ),
            emit=lambda *_: None,
            ledger=ledger,
        )
        steps = AnalysisSteps(deps)
        state: AgentState = {}
        if case.corrects:
            earlier = json.loads((DRAFTS / f"{case.corrects}.json").read_text(encoding="utf-8"))["draft"]
            state = cast(AgentState, steps.ground({"draft": ReportDraft.model_validate(earlier)}))
        draft = steps.report(state)["draft"]
        content = {"model": gateway.model_name, "wrong": [], "draft": draft.model_dump()}
        path = DRAFTS / f"{case.name}.json"
        path.write_text(json.dumps(content, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(
            f"{case.name}: {gateway.usage.llm_calls} call(s), {gateway.usage.prompt_tokens} + "
            f"{gateway.usage.completion_tokens} tokens",
            flush=True,
        )


# ---------------------------------------------------------------- planted mistakes

_OPPOSITE = {
    "grew": "fell", "growth": "decline", "increase": "decrease", "increased": "decreased", "rose": "dropped",
    "up": "down", "higher": "lower", "gain": "loss", "above": "below",
}  # fmt: skip
_OPPOSITE |= {after: before for before, after in _OPPOSITE.items()} | {"dropping": "rising", "drop": "rise"}
_OPPOSITE |= {"decreased": "increased", "declined": "grew", "increasing": "decreasing", "declines": "gains"}
_RANKS = {
    "highest": "lowest", "lowest": "highest", "largest": "smallest", "smallest": "largest", "biggest": "smallest",
    "longest": "shortest", "most": "least", "strongest": "weakest", "weakest": "strongest", "fastest": "slowest",
    "slowest": "fastest",
}  # fmt: skip
_NEXT_PERIOD = {
    "2024Q1": "2024Q3", "2025Q2": "2025Q1", "Q4-2025": "Q3-2025", "Q1-2024": "Q2-2024", "January": "March",
    "December": "October", "2025-04-09": "2025-05-09", "2025-04-08": "2025-05-08", "2025-09-01": "2025-10-01",
}  # fmt: skip


def written_like(text: str, value: float) -> str:
    """The value in the notation of a figure: its decimals, thousands separators, unit and sign."""
    match = re.search(r"\d[\d,]*(?:\.(\d+))?", text)
    if match is None:
        return text
    scale = {"k": 1e3, "m": 1e6, "b": 1e9}.get(text[match.end() :].strip()[:1].lower(), 1.0)
    number = f"{abs(value) / scale:{',' if ',' in text or abs(value) < 1000 else ''}.{len(match.group(1) or '')}f}"
    return text[: match.start()] + number + text[match.end() :]


def _swap(text: str, table: dict[str, str], within: tuple[int, int], near: int) -> str | None:
    """The text with the word closest to a figure replaced by its counterpart."""
    found = [
        (abs(match.start() - near), match.start(), word)
        for word in table
        for match in re.compile(rf"(?<!\w){re.escape(word)}(?!\w)").finditer(text, *within)
    ]
    if not found:
        return None
    _, position, word = min(found)
    return text[:position] + table[word] + text[position + len(word) :]


def _others(fact: Fact, facts: list[Fact]) -> Iterator[tuple[str, Fact]]:
    """Results that a careless writer might confuse with this one."""
    for other in facts:
        if other.source != fact.source or other is fact or other.kind != fact.kind:
            continue
        same_thing = (other.measures, other.agg, other.change) == (fact.measures, fact.agg, fact.change)
        columns = {column for column, _ in fact.groups}
        if same_thing and other.spans == fact.spans and other.groups != fact.groups:
            if columns == {column for column, _ in other.groups}:
                yield "value of another group", other
        elif same_thing and other.groups == fact.groups and other.spans != fact.spans and fact.spans and other.spans:
            yield "value of another period", other
        elif not same_thing and (other.groups, other.spans) == (fact.groups, fact.spans) and other.measures:
            yield "value of another measure", other


def mistakes(sentence: str, checked: Checked, checker: FigureChecker) -> Iterator[tuple[str, str]]:
    """(kind of mistake, the sentence with it) for one figure that agrees with a result."""
    figure, fact = checked.claim.figure, checked.fact
    if fact is None:
        return
    before, after = sentence[: figure.start], sentence[figure.end :]

    def with_value(value: float) -> str:
        return before + written_like(figure.text, value) + after

    size = abs(figure.value)
    for change in (0.02, -0.02, 0.1, -0.1, 0.25, -0.25):
        yield f"altered by {abs(change):.0%}", with_value(size * (1 + change))
    if figure.percent:
        for invented in (3, 7, 11, 16, 23, 34, 41, 58):
            yield "invented whole percentage", f"{before}{invented}%{after}"
    elif fact.kind == "amount":
        yield "amount written as a percentage", f"{before}{figure.text}%{after}"
    seen: dict[str, int] = defaultdict(int)
    for kind, other in _others(fact, checker.facts):
        if seen[kind] < 3:
            seen[kind] += 1
            yield kind, with_value(other.value)
    within = checked.claim.parts[checked.claim.index]
    if fact.change and not figure.signed and (turned := _swap(sentence, _OPPOSITE, within, figure.start)):
        yield "opposite direction", turned
    if checked.claim.extreme and (turned := _swap(sentence, _RANKS, within, figure.start)):
        yield "opposite rank", turned
    for period in checked.claim.periods.own if fact.spans else []:
        if later := _NEXT_PERIOD.get(sentence[period.start : period.end]):
            yield "wrong period named", sentence[: period.start] + later + sentence[period.end :]
    for column, value in fact.groups:
        named = [item for item in checked.claim.groups(column).own if (column, value) in item.pairs]
        rivals = [pair for pair in _values_of(checker, column) if pair[1] != value and pair[1] not in sentence]
        if named and rivals:
            yield "wrong group named", sentence[: named[0].start] + rivals[0][1] + sentence[named[0].end :]


def _still_right(changed: Checked, fact: Fact, kind: str) -> bool:
    """2.79% may be written as 3%, so that is no mistake."""
    figure = changed.claim.figure
    return kind.startswith(("altered", "invented")) and figure.low <= abs(fact.value) <= figure.high


def _values_of(checker: FigureChecker, column: str) -> list[Pair]:
    pairs = (pair for fact in checker.facts for pair in fact.groups if pair[0] == column)
    return list(dict.fromkeys(pairs))


def plant(report: ReportDraft, checker: FigureChecker, ledger: EvidenceLedger) -> dict[str, list[str]]:
    """Put each mistake into each accepted figure; the outcomes by kind of mistake."""
    outcomes: dict[str, list[str]] = defaultdict(list)
    for _, text, heading, section in sections(report):
        cited = cited_results(report, section, ledger)
        for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z])", normalise(text)):
            for index, checked in enumerate(checker.check_text(sentence, cited, heading)):
                if checked.verdict.result != "checked" or checked.fact is None or checked.claim.figure.is_small_count:
                    continue
                for kind, changed in mistakes(sentence, checked, checker):
                    if changed == sentence:
                        continue
                    result = checker.check_text(changed, cited, heading)
                    if index < len(result) and not _still_right(result[index], checked.fact, kind):
                        outcomes[kind].append(result[index].verdict.result)
                        if VERBOSE and result[index].verdict.result == "checked":
                            print(f"    missed, {kind}: {result[index].claim.figure.text!r} in {changed!r}")
    for reference in report.key_metrics:
        right = checker.fill_in(reference)
        for row in _rows_of(checker, reference.evidence_id):
            metric = checker.fill_in(reference.model_copy(update={"row": row}))
            if metric.value != right.value:
                outcomes["key metric taken from another row"].append(metric.check or "")
                if VERBOSE and metric.check == "checked":
                    print(f"    missed, key metric: {metric.label!r} shows {metric.value} of {row!r}")
    return outcomes


def _rows_of(checker: FigureChecker, source: str) -> list[str]:
    if source == DATASET:
        return []
    return list(dict.fromkeys(" ".join(fact.row) for fact in checker.facts if fact.source == source and fact.row))


# ---------------------------------------------------------------- the report

# The share of planted mistakes that may go unnoticed. A figure taken from another measure of the same
# result is the hard one: "Returns (25.40)" does not say whether that is a median or an average.
MAY_MISS = {
    "value of another measure": 0.4,
    "value of another group": 0.03,
}
MAY_MISS_OTHERWISE = 0.02
MAY_LEAVE_OPEN = 0.03  # of right figures

VERBOSE = False


@dataclass
class Measured:
    right: int = 0  # figures of the drafts that are right
    left_open: list[str] = field(default_factory=list)
    false_alarms: list[str] = field(default_factory=list)
    overlooked: list[str] = field(default_factory=list)  # known errors of the drafts
    planted: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))

    def missed(self, kind: str) -> float:
        return self.planted[kind].count("checked") / len(self.planted[kind])

    def problems(self) -> list[str]:
        found = [f"false alarm: {text}" for text in self.false_alarms]
        found += [f"overlooked: {text}" for text in self.overlooked]
        if len(self.left_open) > MAY_LEAVE_OPEN * self.right:
            found.append(f"{len(self.left_open)} of {self.right} right figures were left open")
        for kind in self.planted:
            if self.missed(kind) > MAY_MISS.get(kind, MAY_MISS_OTHERWISE):
                found.append(f"{kind}: {self.missed(kind):.1%} went unnoticed")
        return found


def measure(cases: list[Case]) -> Measured:
    measured = Measured()
    for case in cases:
        stored = json.loads((DRAFTS / f"{case.name}.json").read_text(encoding="utf-8"))
        wrong = {(item["place"], item["text"]) for item in stored["wrong"]}
        ledger, profile, _ = compute(case)
        report = ReportDraft.model_validate(stored["draft"])
        report = strip_inline_references(check_evidence_references(report, ledger))
        checked = check_report(report, ledger, profile, case.question)
        measured.false_alarms += [f"{case.name}: {problem}" for problem in checked.problems]
        for figure in checked.figures:
            line = f"{case.name}: {figure.text} in {figure.place}: {figure.reason}"
            if (figure.place, figure.text) in wrong:
                measured.overlooked += [line] if figure.result != "mismatch" else []
                continue
            measured.right += 1
            measured.false_alarms += [line] if figure.result == "mismatch" else []
            measured.left_open += [line] if figure.result == "not_checked" else []
        for kind, results in plant(report, FigureChecker(ledger, profile, case.question), ledger).items():
            measured.planted[kind] += results
    return measured


def main() -> int:
    global VERBOSE
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--record", nargs="*", metavar="CASE", help="ask the model for new drafts")
    parser.add_argument("--verbose", action="store_true", help="also list the mistakes that went unnoticed")
    options = parser.parse_args()
    if options.record is not None:
        record(options.record)
        return 0
    VERBOSE = options.verbose
    measured = measure(CASES)
    print(f"Right figures in the drafts: {measured.right}")
    print(f"  flagged by mistake: {len(measured.false_alarms)}")
    print(f"  left open: {len(measured.left_open)}")
    for line in measured.left_open:
        print(f"    {line}")
    print(f"{'Planted mistake':<36}{'number':>8}{'flagged':>10}{'left open':>11}{'missed':>9}")
    for kind, results in sorted(measured.planted.items()):
        flagged, unclear = (results.count(result) / len(results) for result in ("mismatch", "not_checked"))
        print(f"{kind:<36}{len(results):>8}{flagged:>10.1%}{unclear:>11.1%}{measured.missed(kind):>9.1%}")
    problems = measured.problems()
    for problem in problems:
        print(problem)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())

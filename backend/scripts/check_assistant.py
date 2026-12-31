"""Does a proposal of the assistant work? Thirty written requests, checked by code.

    python -m scripts.check_assistant             # from backend/; replays recorded replies: no model, no network
    python -m scripts.check_assistant --verbose   # also says what is wrong where a proposal does not work
    python -m scripts.check_assistant --record --only alert-per-week,data-only-europe   # asks the real model

`tests/data/assistant_requests.json` holds thirty requests as a person would write them. Each is for a draft
that runs on the bundled sample sales: `empty`, `data` (one step that loads the sales) or the id of a template.
`expect` says what code can tell about a proposal that does what was asked: the types of steps it has (`has`,
`one_of`) or no longer has (`lacks`), a setting of a step (`set`: step, setting, value), a word in the settings
of a step (`mentions`: word, types), a value in a message that was not there before (`reads_more`), an approval
that waits for a condition on a value (`asks_about`), a step that no run reaches without an approval
(`approved_first`), or `no_proposal` for a question and for what these steps cannot do. The draft to start from
never meets `expect` as it is.

The replies of the model go through the code of the app (`app.assistant.propose`): the edits are applied, what
the model must not choose is taken out, the draft is validated and tried on the data, and what the edits caused
goes back for a repair, at most twice. A proposal works when it makes a draft, when validation and the dry run
find nothing that the edits caused, and when every step is connected to the others. What only a person can
choose, such as a connection, is not held against it. Whether it has what `expect` names is counted apart,
because a request can be met in more than one way.

Replies are recorded from the real model with `--record` and kept in `tests/data/assistant_replies.json` with
the model and the day. Without `--record` they are replayed, so the result changes only when the code does.
A request without recorded replies is counted as not recorded, never as working.

Recording costs one request to the model per written request and one more per repair, each of several thousand
tokens. `--only` records a few of them, and `--pause` waits between two for a limit per minute.

Exit code 0: every request has recorded replies and they were replayed to their end. 1: some are not recorded,
or a recording ends before the answer, because the code asks for another repair than on the day of the recording.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import cache
from pathlib import Path
from typing import Any

import pandas as pd
from langchain_core.messages import AIMessage, BaseMessage

from app.agents.llm import DeadlineExceeded, GroqGateway, LLMError, ModelGateway, RunControl, SchemaT, Usage
from app.assistant.prompt import DatasetInfo
from app.assistant.propose import AssistantFailed, Context, propose
from app.core.config import get_settings
from app.tools.dataset_overview import profile_dataframe
from app.utils.file_validation import parse_upload
from app.workflows.definition import NewestDataset, SavedDataset, WorkflowDefinition
from app.workflows.errors import StepError
from app.workflows.graph import ancestors, parents
from app.workflows.templates import SAMPLE_DATASET, templates
from app.workflows.values import placeholders

BACKEND = Path(__file__).resolve().parents[1]
REQUESTS = BACKEND / "tests" / "data" / "assistant_requests.json"
REPLIES = BACKEND / "tests" / "data" / "assistant_replies.json"
SALES = BACKEND.parent / "data" / "sample_sales.csv"
SAMPLE_ID = uuid.UUID("5a3e0000-0000-4000-8000-000000000001")
# The largest request that the model takes on the live site. A draft that does not fit is refused there too.
TOKEN_BUDGET = 7600
SECONDS_PER_REQUEST = 150


@dataclass(frozen=True)
class Case:
    id: str
    start: str
    request: str
    expect: Mapping[str, Any]


@dataclass
class Result:
    case: Case
    calls: int = 0
    answer: str = ""
    # Why the proposal does not work. Empty: it works.
    wrong: list[str] = field(default_factory=list)
    # What `expect` names and the proposal does not have.
    missed: list[str] = field(default_factory=list)
    # The model could not be asked, or the recording has no further reply. Then nothing above counts.
    unanswered: str | None = None

    @property
    def works(self) -> bool:
        return self.unanswered is None and not self.wrong


class RecordingEnded(LLMError):
    """The code asks for a reply that the recording does not have."""


class Replayed:
    """Stands in for the model: gives the recorded replies to one request, in their order."""

    model_name = "recorded"

    def __init__(self, replies: Sequence[Mapping[str, Any]]) -> None:
        self.usage = Usage()
        self._replies = list(replies)

    def chat(
        self, messages: list[BaseMessage], *, tools: list[dict[str, Any]] | None, max_tokens: int, control: RunControl
    ) -> AIMessage:
        raise NotImplementedError("the assistant asks for edits only")

    def structured(
        self, messages: list[BaseMessage], schema: type[SchemaT], *, max_tokens: int, control: RunControl
    ) -> SchemaT:
        if not self._replies:
            raise RecordingEnded("The recording ends before the answer.")
        return schema.model_validate(self._replies.pop(0))


class Recording:
    """Passes a request on to the real model and keeps what it answered."""

    def __init__(self, real: ModelGateway) -> None:
        self.real, self.model_name, self.usage = real, real.model_name, real.usage
        self.replies: list[dict[str, Any]] = []

    def chat(
        self, messages: list[BaseMessage], *, tools: list[dict[str, Any]] | None, max_tokens: int, control: RunControl
    ) -> AIMessage:
        raise NotImplementedError("the assistant asks for edits only")

    def structured(
        self, messages: list[BaseMessage], schema: type[SchemaT], *, max_tokens: int, control: RunControl
    ) -> SchemaT:
        reply = self.real.structured(messages, schema, max_tokens=max_tokens, control=control)
        self.replies.append(reply.model_dump(mode="json"))
        return reply


# ---------------------------------------------------------------- the account of the measurement


@cache
def sample() -> tuple[pd.DataFrame, DatasetInfo]:
    """The sample sales as the app reads an upload of them, and what the model is told about them."""
    parsed = parse_upload(
        SALES.name, SALES.read_bytes(), sheet=None, max_rows=250_000, max_columns=200, max_cells=5_000_000
    )
    profile = profile_dataframe(parsed.frame, parsed.notes)
    columns = tuple((str(column["name"]), str(column["kind"])) for column in profile["columns"])
    return parsed.frame, DatasetInfo(id=SAMPLE_ID, name=SAMPLE_DATASET, rows=len(parsed.frame), columns=columns)


def context() -> Context:
    """An account with the sample sales as its only dataset, and with no connection and no set-up."""
    frame, info = sample()

    def load(config: SavedDataset | NewestDataset) -> pd.DataFrame:
        if isinstance(config, NewestDataset) and config.name == SAMPLE_DATASET:
            return frame.copy()
        if isinstance(config, SavedDataset) and config.dataset_id == SAMPLE_ID:
            return frame.copy()
        raise StepError("This dataset does not exist.")

    return Context(datasets=[info], connections={}, setups=set(), load=load)


def start_draft(start: str) -> WorkflowDefinition:
    if start == "empty":
        return WorkflowDefinition.model_validate({"steps": []})
    if start == "data":
        sales = {"source": "newest_dataset", "name": SAMPLE_DATASET}
        step = {"id": "sales", "name": "Sales", "type": "get_data", "needs": [], "config": sales}
        return WorkflowDefinition.model_validate({"steps": [step]})
    for template in templates():
        if template.id == start:
            return template.definition
    raise ValueError(f"no draft to start from is called {start!r}")


# ---------------------------------------------------------------- what code can tell about a proposal


def unconnected(definition: WorkflowDefinition) -> list[str]:
    """The steps that no line joins to the first one, whichever way the lines point."""
    joined: dict[str, set[str]] = {step.id: set() for step in definition.steps}
    for step in definition.steps:
        for need in step.needs:
            if need.step in joined:
                joined[step.id].add(need.step)
                joined[need.step].add(step.id)
    reached: set[str] = set()
    waiting = [definition.steps[0].id] if definition.steps else []
    while waiting:
        current = waiting.pop()
        if current not in reached:
            reached.add(current)
            waiting.extend(joined[current] - reached)
    return [
        f"'{step.name}' is not connected to the other steps." for step in definition.steps if step.id not in reached
    ]


def _setting(config: Any, key: str) -> Any:
    value: Any = config.model_dump(mode="json")
    for part in key.split("."):
        if isinstance(value, list):
            value = value[int(part)] if part.isdigit() and int(part) < len(value) else None
        else:
            value = value.get(part) if isinstance(value, dict) else None
    return value


def _read(definition: WorkflowDefinition, kind: str) -> set[str]:
    """The values that the messages of the steps of a type name."""
    texts = [getattr(step.config, "message", "") for step in definition.steps if step.type == kind]
    return {path for text in texts for path in placeholders(text).paths}


def _asks_about(definition: WorkflowDefinition, value: str) -> bool:
    """Whether an approval comes after a condition on this value."""
    conditions = {
        step.id
        for step in definition.steps
        if step.type == "condition" and getattr(step.config, "path", "").endswith(f".{value}")
    }
    above = ancestors(parents(definition.steps))
    return any(step.type == "approval" and above[step.id] & conditions for step in definition.steps)


def _approved_first(definition: WorkflowDefinition, kind: str) -> bool:
    """Whether every way to a step of this type goes through an approval. One way is enough for a step to run."""
    by_id = {step.id: step for step in definition.steps}

    def approved(name: str) -> bool:
        needs = by_id[name].needs
        return bool(needs) and all(by_id[need.step].type == "approval" or approved(need.step) for need in needs)

    return all(approved(step.id) for step in definition.steps if step.type == kind)


def missed(expect: Mapping[str, Any], definition: WorkflowDefinition, before: WorkflowDefinition) -> list[str]:
    """What `expect` names and the proposed draft does not have. `before` is the draft that the request was for."""
    types = {step.type for step in definition.steps}
    lacking = [f"no step of the type {kind}" for kind in expect.get("has", []) if kind not in types]
    if (options := expect.get("one_of")) and not types & set(options):
        lacking.append(f"no step of one of the types {', '.join(options)}")
    lacking += [f"still a step of the type {kind}" for kind in expect.get("lacks", []) if kind in types]
    by_id = {step.id: step for step in definition.steps}
    for step_id, key, value in expect.get("set", []):
        found = _setting(by_id[step_id].config, key) if step_id in by_id else None
        if found != value:
            lacking.append(f"{step_id}: {key} is {found!r}, not {value!r}")
    for word, kinds in expect.get("mentions", {}).items():
        settings = [step.config.model_dump_json().lower() for step in definition.steps if step.type in kinds]
        if not any(word.lower() in text for text in settings):
            lacking.append(f"no step of the type {' or '.join(kinds)} names '{word}'")
    lacking += [
        f"the message of the {kind} step has no value that was not there before"
        for kind in expect.get("reads_more", [])
        if not _read(definition, kind) - _read(before, kind)
    ]
    lacking += [
        f"no approval waits for a condition on {value}"
        for value in expect.get("asks_about", [])
        if not _asks_about(definition, value)
    ]
    lacking += [
        f"a step of the type {kind} can run without an approval"
        for kind in expect.get("approved_first", [])
        if not _approved_first(definition, kind)
    ]
    return lacking


def check(case: Case, gateway: ModelGateway) -> Result:
    """Send one written request through the assistant and say what became of it."""
    result = Result(case)
    control = RunControl(deadline=time.monotonic() + SECONDS_PER_REQUEST)
    before = start_draft(case.start)
    try:
        proposal = propose(case.request, before, context(), gateway, control, token_budget=TOKEN_BUDGET)
    except AssistantFailed as exc:
        result.wrong = [str(exc)]
        return result
    except LLMError as exc:
        result.unanswered = str(exc)
        return result
    except DeadlineExceeded:
        result.unanswered = "The model did not answer in time."
        return result
    result.calls, result.answer = proposal.model_calls, proposal.message
    proposed = proposal.definition
    if proposed is None:
        if not case.expect.get("no_proposal"):
            result.wrong = ["No proposal came.", *proposal.problems]
        return result
    result.wrong = [*proposal.problems, *unconnected(proposed)]
    if case.expect.get("no_proposal"):
        result.missed = ["a proposal came where an answer in words was expected"]
    else:
        result.missed = missed(case.expect, proposed, before)
    return result


# ---------------------------------------------------------------- the requests and the recorded replies


def read_cases() -> list[Case]:
    return [Case(**entry) for entry in json.loads(REQUESTS.read_text(encoding="utf-8"))["requests"]]


def read_recorded(path: Path = REPLIES) -> dict[str, dict[str, Any]]:
    """The recorded replies by the id of their request. Empty when nothing was recorded yet."""
    if not path.exists():
        return {}
    return dict(json.loads(path.read_text(encoding="utf-8"))["requests"])


@dataclass
class Measured:
    results: list[Result] = field(default_factory=list)
    not_recorded: list[str] = field(default_factory=list)

    @property
    def replayed(self) -> list[Result]:
        return [result for result in self.results if result.unanswered is None]

    @property
    def ended_early(self) -> list[str]:
        return [result.case.id for result in self.results if result.unanswered is not None]


def measure(cases: Sequence[Case] | None = None, recorded: Mapping[str, Mapping[str, Any]] | None = None) -> Measured:
    """Replay the recorded replies to every request that has some."""
    recorded = read_recorded() if recorded is None else recorded
    measured = Measured()
    for case in read_cases() if cases is None else cases:
        if case.id not in recorded:
            measured.not_recorded.append(case.id)
        else:
            measured.results.append(check(case, Replayed(recorded[case.id]["replies"])))
    return measured


def _line(result: Result, verbose: bool) -> str:
    if result.unanswered is not None:
        return f"  ??  {result.case.id}: {result.unanswered}"
    mark = "ok" if result.works and not result.missed else "~ " if result.works else "--"
    line = f"  {mark}  {result.case.id} ({result.calls} to the model)"
    if verbose:
        for sentence in result.wrong:
            line += f"\n        wrong: {sentence}"
        for sentence in result.missed:
            line += f"\n        not as asked: {sentence}"
    return line


def record(cases: Sequence[Case], pause: float, path: Path = REPLIES) -> int:
    """Ask the real model about each request and keep its replies. Written after each, so little can be lost."""
    recorded = read_recorded(path)
    failed = 0
    for number, case in enumerate(cases):
        if number:
            time.sleep(pause)
        gateway = Recording(GroqGateway(get_settings()))
        result = check(case, gateway)
        print(_line(result, verbose=True))
        if result.unanswered is not None:
            failed += 1
            continue
        recorded[case.id] = {
            "model": gateway.model_name,
            "recorded": date.today().isoformat(),
            "replies": gateway.replies,
        }
        text = json.dumps({"requests": recorded}, indent=2, ensure_ascii=False) + "\n"
        path.write_text(text, encoding="utf-8", newline="\n")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--verbose", action="store_true", help="also say what is wrong with a proposal")
    parser.add_argument("--record", action="store_true", help="ask the real model and keep its replies")
    parser.add_argument("--only", default="", help="with --record: the ids of the requests to ask, comma-separated")
    parser.add_argument("--pause", type=float, default=65.0, help="with --record: seconds between two requests")
    args = parser.parse_args()

    cases = read_cases()
    if args.record:
        only = {name.strip() for name in args.only.split(",") if name.strip()}
        if unknown := only - {case.id for case in cases}:
            print(f"No request is called: {', '.join(sorted(unknown))}")
            return 2
        return record([case for case in cases if not only or case.id in only], args.pause)

    measured = measure(cases)
    for result in measured.results:
        print(_line(result, args.verbose))
    replayed = measured.replayed
    working = [result for result in replayed if result.works]
    print(f"\n{len(cases)} written requests, {len(replayed)} with recorded replies of the real model.")
    if replayed:
        models = sorted({str(entry["model"]) for entry in read_recorded().values()})
        days = sorted({str(entry["recorded"]) for entry in read_recorded().values()})
        when = f"on {days[0]}" if len(days) == 1 else f"between {days[0]} and {days[-1]}"
        print(f"Recorded from {', '.join(models)} {when}.")
        print(f"The proposal works for {len(working)} of {len(replayed)}.")
        print(f"Of those, {sum(1 for result in working if not result.missed)} have what the request names.")
        print(f"Requests to the model: {sum(result.calls for result in replayed)}.")
    if measured.not_recorded:
        print(f"Not recorded: {len(measured.not_recorded)}. They say nothing about the assistant.")
    if measured.ended_early:
        print(f"The recording ends before the answer: {', '.join(measured.ended_early)}. Record them again.")
    return 1 if measured.not_recorded or measured.ended_early else 0


if __name__ == "__main__":
    sys.exit(main())

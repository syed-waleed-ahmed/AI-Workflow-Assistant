"""One request to the assistant, from the draft to a proposal a person can accept or reject.

The model is asked once. Its edits are applied to the draft, the result is validated like any
draft, and then tried out on the saved data. If that finds something the edits caused, the model
gets it back in words and answers again, at most twice. What is still wrong after that is part of
the proposal, so the person sees it before deciding.

A problem that was in the draft before is not the model's to repair, and one that only the person
can settle (a connection, an address, a query, a set-up) is named to the person and not sent back.
"""

from __future__ import annotations

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage

from app.agents.llm import ModelGateway, RunControl, estimate_message_tokens
from app.assistant import CALLS_PER_REQUEST
from app.assistant.dry_run import Load, Trial, dry_run
from app.assistant.edits import MAX_MESSAGE_CHARS, PROTECTED, Outcome, Reply, build, raw_steps
from app.assistant.prompt import DatasetInfo, Exchange, handles_for, repair_brief, request_brief, system_prompt
from app.utils.plain_text import without_control_characters
from app.workflows.definition import ConnectionKind, WorkflowDefinition
from app.workflows.validation import Problem, validate

MAX_REPAIRS = CALLS_PER_REQUEST - 1
REPLY_MAX_TOKENS = 2000

# Settled by the person only: they concern a setting that the model never writes.
_PERSONS_FIELDS = frozenset(f"config.{key}" for key in PROTECTED)
_PERSONS_CODES = frozenset({"missing_connection", "wrong_connection", "missing_setup", "invalid_url"})
# A warning does not stop a person from publishing. This one says that an edit does not do what it is for.
_REPAIRED_WARNINGS = frozenset({"condition_without_effect"})


class AssistantFailed(RuntimeError):
    """The request cannot be answered. The text is a sentence for the person."""


@dataclass(frozen=True)
class Context:
    """What the assistant knows about the account of the person who asks."""

    datasets: Sequence[DatasetInfo]
    connections: Mapping[uuid.UUID, ConnectionKind]
    setups: Collection[uuid.UUID]
    load: Load
    history: Sequence[Exchange] = ()


@dataclass(frozen=True)
class Proposal:
    message: str
    # The draft with the edits. None when the model changed nothing, or nothing that makes a draft.
    definition: WorkflowDefinition | None = None
    # What the edits leave wrong, in sentences. Empty when the draft validates and its dry run finds nothing new.
    problems: list[str] = field(default_factory=list)
    # What the person still has to choose in the steps of the proposal.
    for_person: list[str] = field(default_factory=list)
    model_calls: int = 0


def _is_persons(problem: Problem) -> bool:
    return problem.code in _PERSONS_CODES or problem.field in _PERSONS_FIELDS


def _names(definition: WorkflowDefinition) -> dict[str, str]:
    return {step.id: step.name for step in definition.steps}


@dataclass
class _Checked:
    """One reply, applied and tried."""

    outcome: Outcome
    problems: list[str]
    for_person: list[str]
    trials: dict[str, Trial]


class _Request:
    def __init__(self, definition: WorkflowDefinition, context: Context) -> None:
        self.definition = definition
        self.context = context
        self.before = raw_steps(definition)
        self.handles = handles_for(context.datasets)
        before = validate(definition, context.connections, context.setups)
        self.known = [*before.errors, *before.warnings]
        self.trials_before = dry_run(definition, context.load)

    def check(self, reply: Reply) -> _Checked:
        outcome = build(self.before, reply.edits, self.handles)
        problems = list(outcome.wrong)
        for_person = [
            f"'{name}': an address, a query, a connection and a set-up are yours to choose. "
            "What the assistant wrote there was left out."
            for name in outcome.kept_for_person
        ]
        trials: dict[str, Trial] = {}
        if outcome.definition is None:
            return _Checked(outcome, problems, for_person, trials)
        found = validate(outcome.definition, self.context.connections, self.context.setups)
        for problem in found.errors:
            if problem in self.known:
                continue
            (for_person if _is_persons(problem) else problems).append(problem.message)
        if not problems:
            trials = dry_run(outcome.definition, self.context.load)
            names = _names(outcome.definition)
            for step, trial in trials.items():
                earlier = self.trials_before.get(step)
                if trial.error and (earlier is None or earlier.error != trial.error):
                    problems.append(f"'{names.get(step, step)}' cannot run as it is. {trial.error}")
        problems += [
            problem.message
            for problem in found.warnings
            if problem.code in _REPAIRED_WARNINGS and problem not in self.known
        ]
        return _Checked(outcome, problems, list(dict.fromkeys(for_person)), trials)


def _said(text: str) -> str:
    message = " ".join(without_control_characters(text).split())
    return message if len(message) <= MAX_MESSAGE_CHARS else message[: MAX_MESSAGE_CHARS - 1] + "…"


def propose(
    request: str,
    definition: WorkflowDefinition,
    context: Context,
    gateway: ModelGateway,
    control: RunControl,
    *,
    token_budget: int,
) -> Proposal:
    """Ask the model for edits to `definition` and return what became of them.

    Raises `AssistantFailed` when the request does not fit into one request to the model, and
    whatever the gateway raises when the model cannot be reached.
    """
    work = _Request(definition, context)
    kinds = sorted(set(context.connections.values()))
    brief = request_brief(request, work.before, work.trials_before, context.datasets, kinds, context.history)
    messages: list[BaseMessage] = [SystemMessage(content=system_prompt()), HumanMessage(content=brief)]
    if estimate_message_tokens(messages) + REPLY_MAX_TOKENS > token_budget:
        raise AssistantFailed(
            "This workflow is too large for the assistant: the draft, its data and the request do not fit "
            "into one request to the AI model. Shorten the request, or change the steps yourself."
        )
    calls = 0
    while True:
        reply = gateway.structured(messages, Reply, max_tokens=REPLY_MAX_TOKENS, control=control)
        calls += 1
        if not reply.edits:
            return Proposal(_said(reply.message), model_calls=calls)
        checked = work.check(reply)
        if not checked.problems or calls > MAX_REPAIRS:
            break
        again = repair_brief(checked.problems, checked.outcome.steps, checked.trials)
        longer = [*messages, AIMessage(content=reply.model_dump_json()), HumanMessage(content=again)]
        if estimate_message_tokens(longer) + REPLY_MAX_TOKENS > token_budget:
            break  # no room for another round: the person gets what there is, with what is wrong
        messages = longer
    proposed = checked.outcome.definition
    if proposed is not None and proposed == definition:
        proposed = None
    return Proposal(_said(reply.message), proposed, checked.problems, checked.for_person, calls)

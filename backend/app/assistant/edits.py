"""What the assistant may propose for a draft, and the draft that results.

The model answers with a sentence and a list of small edits: add a step, change one, remove one. It
never writes a definition as a whole, so what it does not mention stays as it is, and what it does
is easy to show.

The settings of a step come as JSON text. They differ by type, and the arguments of a tool are free
in form, which a strict reply of the provider cannot express. `apply` reads them, and the definition
is then checked as a whole, like one that a person sends.

Four settings are never the model's to choose: the address a file is read from, a query, a
connection (and with it where a message goes) and a set-up of the analyst. `protect` puts back what
the step had, and leaves them empty in a new step, whatever the model wrote.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.workflows.definition import StepType, WorkflowDefinition

MAX_EDITS = 30
MAX_MESSAGE_CHARS = 1000
# Where data comes from outside the account, what is asked there, which sign-in details are used
# (they hold where a message goes) and which saved instructions the analyst gets.
PROTECTED = ("connection_id", "url", "sql", "setup_id")
# What the model reads in the place of one that is set. It is never a value of the setting.
SET_BY_PERSON = "(chosen by the person)"

RawStep = dict[str, Any]


class NeedEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step: str = Field(description="The id of the step to wait for.")
    branch: Literal["yes", "no"] | None = Field(
        description="When that step is a condition: the outcome after which this step runs. Otherwise null."
    )


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["add", "change", "remove"]
    step: str = Field(description="The id of the step. For add a new one: lower-case letters, digits and _.")
    type: StepType | None = Field(description="add: the type of the new step. change and remove: null.")
    name: str | None = Field(description="add: its name. change: a new name, or null to keep the name.")
    needs: list[NeedEdit] | None = Field(
        description="add: the steps it waits for, empty for a first step. change: the new list, or null to keep it."
    )
    settings: str | None = Field(
        description="add: the settings as a JSON object, written as text. "
        "change: all settings of the step in that form, or null to keep them."
    )


class Reply(BaseModel):
    """What the model answers."""

    model_config = ConfigDict(extra="forbid")

    message: str = Field(description="What you changed and why, or the answer to a question. At most three sentences.")
    edits: list[Edit] = Field(description="The changes to the draft, in order. Empty when nothing is to change.")


@dataclass(frozen=True)
class Outcome:
    """A draft after the edits of one reply."""

    steps: list[RawStep]
    # None when the steps do not make a definition; `wrong` says why.
    definition: WorkflowDefinition | None
    # What the model has to put right, as sentences for it.
    wrong: list[str] = field(default_factory=list)
    # The names of steps in which the model wrote a setting that only a person chooses.
    kept_for_person: list[str] = field(default_factory=list)


def raw_steps(definition: WorkflowDefinition) -> list[RawStep]:
    """The steps as plain JSON, as a draft is stored."""
    steps: list[RawStep] = definition.model_dump(mode="json")["steps"]
    return steps


def _settings(edit: Edit, number: int, wrong: list[str]) -> dict[str, Any] | None:
    """The settings of an edit as an object. None with a sentence in `wrong` when they cannot be read."""
    try:
        settings = json.loads(edit.settings or "")
    except ValueError:
        settings = None
    if not isinstance(settings, dict):
        wrong.append(f"Edit {number}: the settings of '{edit.step}' are not a JSON object.")
        return None
    return settings


def apply(steps: Sequence[Mapping[str, Any]], edits: Sequence[Edit]) -> tuple[list[RawStep], list[str]]:
    """The steps after the edits, and a sentence for each edit that could not be applied.

    An edit that cannot be applied changes nothing; the ones after it are still tried, so that one
    reply names everything that is wrong with it.
    """
    result: list[RawStep] = json.loads(json.dumps([dict(step) for step in steps]))
    wrong: list[str] = []
    if len(edits) > MAX_EDITS:
        wrong.append(f"A reply can hold {MAX_EDITS} edits. The ones after that were left out.")
    for number, edit in enumerate(edits[:MAX_EDITS], 1):
        index = next((place for place, step in enumerate(result) if step.get("id") == edit.step), None)
        if edit.action == "add":
            if index is not None:
                wrong.append(f"Edit {number} adds '{edit.step}', but the draft has a step with this id. Use change.")
            elif edit.type is None or not (edit.name or "").strip() or edit.settings is None:
                wrong.append(f"Edit {number} adds '{edit.step}' without a type, a name or settings.")
            elif (settings := _settings(edit, number, wrong)) is not None:
                needs = [need.model_dump() for need in edit.needs or []]
                result.append(
                    {"id": edit.step, "name": edit.name, "type": edit.type, "needs": needs, "config": settings}
                )
            continue
        if index is None:
            wrong.append(f"Edit {number} names '{edit.step}', which is not a step of the draft.")
        elif edit.action == "remove":
            del result[index]
        elif edit.type is not None and edit.type != result[index].get("type"):
            wrong.append(
                f"Edit {number} gives '{edit.step}' another type. Remove the step and add one of the new type."
            )
        else:
            settings = None if edit.settings is None else _settings(edit, number, wrong)
            if edit.settings is not None and settings is None:
                continue
            step = result[index]
            if (edit.name or "").strip():
                step["name"] = edit.name
            if edit.needs is not None:
                step["needs"] = [need.model_dump() for need in edit.needs]
            if settings is not None:
                step["config"] = settings
    return result, wrong


def _kind(step: Mapping[str, Any]) -> tuple[Any, Any, Any]:
    """What a step is: its type, and where its data comes from or how its message is sent."""
    config = step.get("config")
    config = config if isinstance(config, Mapping) else {}
    return step.get("type"), config.get("source"), config.get("channel")


def protect(
    before: Sequence[Mapping[str, Any]], after: list[RawStep], handles: Mapping[str, str]
) -> tuple[list[RawStep], list[str]]:
    """`after` with every protected setting as `before` has it, changed in place.

    A step keeps what it had as long as it is the same kind of step; a new step, and one that became
    another kind, has them empty. Also returned: the names of the steps in which another value was
    written, so that the person can be told that these are theirs to fill in.

    A dataset is the owner's to read, so the model may choose one, but only one it was shown: it
    names it by a handle of `handles`, which gives the id. Anything else is taken out, and validation
    then asks for a dataset.
    """
    earlier = {step.get("id"): step for step in before}
    shown: Collection[str] = set(handles.values())
    written: list[str] = []
    for step in after:
        config = step.get("config")
        if not isinstance(config, dict):
            continue
        old = earlier.get(step.get("id"))
        had: Mapping[str, Any] = {}
        if old is not None and _kind(old) == _kind(step) and isinstance(old.get("config"), Mapping):
            had = old["config"]
        for key in PROTECTED:
            wanted = config.pop(key, None)
            if key in had:
                config[key] = had[key]
            if wanted not in (None, "", SET_BY_PERSON) and wanted != had.get(key):
                written.append(str(step.get("name") or step.get("id")))
        if "dataset_id" in config:
            chosen = handles.get(str(config["dataset_id"]), config["dataset_id"])
            known = chosen is None or chosen == had.get("dataset_id") or str(chosen).lower() in shown
            config["dataset_id"] = chosen if known else None
    return after, list(dict.fromkeys(written))


def _place(location: tuple[int | str, ...], steps: Sequence[Mapping[str, Any]]) -> str:
    """Where pydantic found something, with the id of the step in place of its number."""
    parts = list(location)
    if len(parts) >= 2 and parts[0] == "steps" and isinstance(parts[1], int) and parts[1] < len(steps):
        # After the number comes the name of the type that was tried, which says nothing more.
        rest = [str(part) for part in parts[3:]] if len(parts) > 2 and parts[2] == steps[parts[1]].get("type") else []
        rest = rest or [str(part) for part in parts[2:]]
        return f"Step '{steps[parts[1]].get('id')}'" + (f", {'.'.join(rest)}" if rest else "")
    return ".".join(str(part) for part in parts) or "The draft"


def build(before: Sequence[Mapping[str, Any]], edits: Sequence[Edit], handles: Mapping[str, str]) -> Outcome:
    """Apply the edits, take back what is not the model's to choose, and read the result as a definition.

    `handles` gives the id of each dataset the model was shown, by the short name it was shown under.
    """
    steps, wrong = apply(before, edits)
    steps, written = protect(before, steps, handles)
    try:
        definition = WorkflowDefinition.model_validate({"steps": steps})
    except ValidationError as exc:
        for error in exc.errors(include_url=False, include_context=False, include_input=False)[:12]:
            wrong.append(f"{_place(error['loc'], steps)}: {error['msg']}")
        return Outcome(steps, None, wrong, written)
    return Outcome(steps, definition, wrong, written)

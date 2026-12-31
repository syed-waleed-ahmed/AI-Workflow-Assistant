"""Everything about a workflow that can be known without running it.

All problems are returned at once, each with a code for the program, the step and field it belongs
to and a sentence for a person who does not program. Errors stop a workflow from being published;
warnings do not.

"Certain to have run" is decided exactly, not guessed from the shape of the graph. The outcomes of
the conditions are the only thing that is open, so every step gets the set of outcomes under which
it runs, one bit of an integer per combination. A value may be used when the step it comes from is
waited for and runs under every combination under which the reader runs. A failed step needs no
thought here: nothing below it runs.
"""

from __future__ import annotations

import uuid
from collections.abc import Collection, Iterable, Mapping
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.agents.toolkit import TOOLS, parse_call
from app.tools.expressions import check_expression
from app.tools.filtering import Derived, Filter, check_value
from app.tools.types import ToolInputError
from app.workflows.definition import (
    AnalyseConfig,
    AnalyseStep,
    ApprovalStep,
    CalculateColumn,
    CompareValue,
    ComputeConfig,
    ComputeStep,
    ConditionStep,
    ConnectionKind,
    DeliverStep,
    EmailDelivery,
    FilterRows,
    GetDataStep,
    Need,
    NewestDataset,
    Operation,
    PostgresData,
    SavedDataset,
    SelectColumns,
    Step,
    TransformConfig,
    TransformStep,
    UrlData,
    WorkflowDefinition,
    input_of,
)
from app.workflows.graph import ancestors, parents
from app.workflows.values import (
    DATA_STEPS,
    STEP_VALUES,
    TABLE_STEPS,
    PathError,
    ValuePath,
    parse_path,
    placeholders,
)

ProblemCode = Literal[
    "no_steps",
    "duplicate_step",
    "unknown_step",
    "duplicate_need",
    "loop",
    "never_runs",
    "missing_branch",
    "branch_without_condition",
    "may_not_have_run",
    "wrong_kind",
    "unknown_value",
    "invalid_path",
    "unclosed_placeholder",
    "value_not_allowed",
    "missing_setting",
    "missing_connection",
    "wrong_connection",
    "missing_setup",
    "invalid_url",
    "invalid_operation",
    "invalid_expression",
    "invalid_arguments",
    "invalid_comparison",
    # warnings
    "condition_without_effect",
    "unreviewed_outside_data",
]

_CONNECTION_NAMES: dict[ConnectionKind, str] = {
    "http": "web address",
    "postgresql": "PostgreSQL",
    "slack": "Slack",
    "webhook": "webhook",
    "email": "email",
}
_MIN_QUESTION_CHARS = 3  # as for a question on the analyses page


class Problem(BaseModel):
    model_config = ConfigDict(frozen=True)

    code: ProblemCode
    step: str | None = None
    field: str | None = Field(default=None, description="Place in the step, such as 'config.operations[0].filters[1]'.")
    message: str


class ValidationResult(BaseModel):
    errors: list[Problem] = Field(default_factory=list)
    warnings: list[Problem] = Field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


def validate(
    definition: WorkflowDefinition,
    connections: Mapping[uuid.UUID, ConnectionKind] | None = None,
    setups: Collection[uuid.UUID] | None = None,
) -> ValidationResult:
    """Find every problem.

    With the owner's connections, those that do not exist or do not fit are found too, and with the
    owner's set-ups of the analyst, a step that names one that is gone.
    """
    return _Validator(definition, connections, setups).run()


class _Validator:
    def __init__(
        self,
        definition: WorkflowDefinition,
        connections: Mapping[uuid.UUID, ConnectionKind] | None,
        setups: Collection[uuid.UUID] | None = None,
    ) -> None:
        self.all_steps = definition.steps
        self.connections = connections
        self.setups = setups
        self.result = ValidationResult()
        self.links = parents(definition.steps)
        self.above = ancestors(self.links)
        self.steps: dict[str, Step] = {}
        for step in definition.steps:
            self.steps.setdefault(step.id, step)

        looped = {name for name, above in self.above.items() if name in above}
        lost = {step.id for step in definition.steps if any(need.step not in self.steps for need in step.needs)}
        ids = [step.id for step in definition.steps]
        # These never get their turn. They are not checked for the order of steps, which they have none of.
        self.stuck = {name for name, above in self.above.items() if (above | {name}) & (looped | lost)}
        self.reported = looped | lost
        repeated = {name for name in ids if ids.count(name) > 1}
        self.unordered = self.stuck | {name for name, above in self.above.items() if (above | {name}) & repeated}
        self.conditions = [step.id for step in self.steps.values() if isinstance(step, ConditionStep)]
        self.always = (1 << (1 << len(self.conditions))) - 1
        self.yes = self._yes()
        self.runs = self._combinations()

    def run(self) -> ValidationResult:
        if not self.all_steps:
            self._error("no_steps", "The workflow has no steps yet. Add at least one.")
        seen: set[str] = set()
        for step in self.all_steps:
            if step.id in seen:
                self._error("duplicate_step", f"Two steps have the id '{step.id}'. Every step needs its own.", step.id)
            seen.add(step.id)
            self._check_needs(step)
            self._check_config(step)
        self._check_loops()
        self._check_branches()
        self._check_deliveries()
        return self.result

    # ------------------------------------------------------------ reporting

    def _error(self, code: ProblemCode, message: str, step: str | None = None, field: str | None = None) -> None:
        self.result.errors.append(Problem(code=code, step=step, field=field, message=message))

    def _name(self, step_id: str) -> str:
        return f"'{self.steps[step_id].name}'"

    # ------------------------------------------------------------ order of the steps

    def _yes(self) -> dict[str, int]:
        """For every condition, the combinations of outcomes in which it says yes."""
        size = 1 << len(self.conditions)
        return {name: sum(1 << i for i in range(size) if i >> bit & 1) for bit, name in enumerate(self.conditions)}

    def _taken(self, need: Need) -> int:
        """The combinations in which the condition of a branch decides for it. Without a branch: all."""
        if need.step not in self.yes or need.branch is None:
            return self.always
        yes = self.yes[need.step]
        return yes if need.branch == "yes" else self.always & ~yes

    def _combinations(self) -> dict[str, int]:
        """For every step with a place in the order, the combinations of outcomes under which it runs."""
        runs: dict[str, int] = {}

        def _under(name: str) -> int:
            if name not in runs:
                needs = self.steps[name].needs
                runs[name] = 0 if needs else self.always
                for need in needs:
                    runs[name] |= _under(need.step) & self._taken(need)
            return runs[name]

        for name in self.steps:
            if name not in self.unordered:
                _under(name)
        return runs

    def _check_needs(self, step: Step) -> None:
        seen: set[tuple[str, str | None]] = set()
        for index, need in enumerate(step.needs):
            field = f"needs[{index}]"
            before = self.steps.get(need.step)
            if before is None:
                self._error(
                    "unknown_step",
                    f"'{step.name}' waits for a step '{need.step}' that does not exist.",
                    step.id,
                    f"{field}.step",
                )
                continue
            if (need.step, need.branch) in seen:
                self._error("duplicate_need", f"'{step.name}' is connected to '{before.name}' twice.", step.id, field)
            seen.add((need.step, need.branch))
            if isinstance(before, ConditionStep) and need.branch is None:
                self._error(
                    "missing_branch",
                    f"Choose whether '{step.name}' follows '{before.name}' when the answer is yes or when it is no.",
                    step.id,
                    f"{field}.branch",
                )
            elif need.branch is not None and not isinstance(before, ConditionStep):
                self._error(
                    "branch_without_condition",
                    f"'{before.name}' is not a condition, so '{step.name}' cannot follow its '{need.branch}' branch.",
                    step.id,
                    f"{field}.branch",
                )

    def _check_loops(self) -> None:
        done: set[str] = set()
        for name in self.steps:
            above = self.above[name]
            if name in above and name not in done:
                loop = [other for other in self.steps if other in above and name in self.above[other]]
                done.update(loop)
                if len(loop) == 1:
                    message = f"{self._name(name)} waits for itself, so it can never start."
                else:
                    listed = ", ".join(self._name(other) for other in loop)
                    message = f"These steps wait for each other in a circle, so none can start: {listed}."
                self._error("loop", message, name, "needs")
        for name in self.steps:
            if name in self.stuck and name not in self.reported:
                self._error(
                    "never_runs",
                    f"{self._name(name)} can never run, because a step before it can never start.",
                    name,
                    "needs",
                )

    # ------------------------------------------------------------ use of earlier results

    def _check_source(self, step: Step, source: str | None, field: str, what: str) -> Step | None:
        """The step a result is taken from, or None after a problem that makes further checks pointless."""
        if source is None:
            self._error("missing_setting", f"Choose the step whose {what} '{step.name}' uses.", step.id, field)
            return None
        found = self.steps.get(source)
        if found is None:
            self._error("unknown_step", f"'{step.name}' uses a step '{source}' that does not exist.", step.id, field)
            return None
        if step.id in self.unordered or source in self.unordered:
            return found
        if source == step.id:
            message = f"'{step.name}' cannot use its own result."
        elif step.id in self.above[source]:
            message = f"'{step.name}' uses a result of '{found.name}', which runs later. Use a step that comes before."
        elif not self.runs[step.id] & self.runs[source]:
            message = (
                f"'{step.name}' uses a result of '{found.name}', which runs on the other side of a condition, "
                "so there is never one. Use a step that comes before the condition."
            )
        elif source not in self.above[step.id]:
            message = (
                f"'{step.name}' uses a result of '{found.name}' but does not wait for it. "
                f"Connect '{found.name}' so that it comes first."
            )
        elif self.runs[step.id] & ~self.runs[source]:
            message = (
                f"'{step.name}' uses a result of '{found.name}', which runs only on one side of a condition "
                f"and may have been skipped. Use a step that always runs before '{step.name}'."
            )
        else:
            return found
        self._error("may_not_have_run", message, step.id, field)
        return found

    def _check_input(self, step: Step, source: str | None) -> None:
        found = self._check_source(step, source, "config.input", "data")
        if found is None or found.type in DATA_STEPS:
            return
        if isinstance(found, ComputeStep):
            message = (
                f"'{found.name}' gives a summary that may leave out rows, so '{step.name}' cannot work on it. "
                "Use the data step before it, or group the data in a transform step."
            )
        else:
            message = f"'{found.name}' gives no table, so '{step.name}' cannot work on it. Choose a step with data."
        self._error("wrong_kind", message, step.id, "config.input")

    def _check_path(self, step: Step, text: str, field: str) -> None:
        try:
            path: ValuePath = parse_path(text)
        except PathError as exc:
            self._error("invalid_path", str(exc), step.id, field)
            return
        found = self._check_source(step, path.step, field, "result")
        if found is None:
            return
        if path.row is not None:
            if found.type not in TABLE_STEPS:
                self._error("wrong_kind", f"'{found.name}' has no table to read '{path}' from.", step.id, field)
            return
        names = STEP_VALUES[found.type]
        if names is not None and path.name not in names:
            has = f"It has: {', '.join(names)}." if names else "It has none."
            self._error("unknown_value", f"'{found.name}' has no value '{path.name}'. {has}", step.id, field)

    def _check_template(self, step: Step, text: str, field: str) -> None:
        found = placeholders(text)
        if found.unclosed:
            self._error(
                "unclosed_placeholder",
                "A '{{' in this text is not closed. Write '{{ step.values.name }}', or remove it.",
                step.id,
                field,
            )
        for path in dict.fromkeys(found.paths):
            self._check_path(step, path, field)

    def _check_message(self, step: Step, text: str) -> None:
        if not text.strip():
            self._error("missing_setting", f"Write the message of '{step.name}'.", step.id, "config.message")
        self._check_template(step, text, "config.message")

    def _check_fixed(self, step: Step, text: str, field: str, what: str) -> None:
        """Data never becomes part of an address, a query or an instruction to the model."""
        for path in placeholders(text).paths:
            try:
                parse_path(path)
            except PathError:
                continue  # braces with another meaning, such as an array in SQL
            self._error(
                "value_not_allowed",
                f"{what} is used as it is written. A value such as '{{{{ {path.strip()} }}}}' is not filled in here.",
                step.id,
                field,
            )
            return

    # ------------------------------------------------------------ settings of each type

    def _check_config(self, step: Step) -> None:
        if isinstance(step, GetDataStep):
            self._check_get_data(step)
        elif isinstance(step, TransformStep):
            self._check_transform(step, step.config)
        elif isinstance(step, ComputeStep):
            self._check_compute(step, step.config)
        elif isinstance(step, AnalyseStep):
            self._check_analyse(step, step.config)
        elif isinstance(step, ConditionStep):
            self._check_condition(step)
        elif isinstance(step, ApprovalStep):
            self._check_message(step, step.config.message)
        else:
            self._check_connection(step, step.config.connection_id, step.config.channel)
            self._check_message(step, step.config.message)
            if isinstance(step.config, EmailDelivery):
                self._check_template(step, step.config.subject, "config.subject")

    def _check_connection(
        self, step: Step, connection_id: uuid.UUID | None, kind: ConnectionKind, optional: bool = False
    ) -> None:
        field, wanted = "config.connection_id", _CONNECTION_NAMES[kind]
        if connection_id is None:
            if not optional:
                self._error("missing_connection", f"Choose the {wanted} connection of '{step.name}'.", step.id, field)
        elif self.connections is not None and connection_id not in self.connections:
            self._error(
                "missing_connection",
                f"The connection of '{step.name}' no longer exists. Choose another {wanted} connection.",
                step.id,
                field,
            )
        elif self.connections is not None and self.connections[connection_id] != kind:
            chosen = _CONNECTION_NAMES[self.connections[connection_id]]
            self._error(
                "wrong_connection",
                f"'{step.name}' needs a {wanted} connection, but the chosen one is for {chosen}.",
                step.id,
                field,
            )

    def _check_get_data(self, step: GetDataStep) -> None:
        config = step.config
        if isinstance(config, SavedDataset):
            if config.dataset_id is None:
                self._error("missing_setting", f"Choose the dataset of '{step.name}'.", step.id, "config.dataset_id")
        elif isinstance(config, NewestDataset):
            if not config.name.strip():
                self._error("missing_setting", f"Enter the dataset name for '{step.name}'.", step.id, "config.name")
        elif isinstance(config, UrlData):
            self._check_connection(step, config.connection_id, "http", optional=True)
            self._check_url(step, config.url)
        else:
            self._check_connection(step, config.connection_id, "postgresql")
            if not config.sql.strip():
                self._error("missing_setting", f"Write the SQL query of '{step.name}'.", step.id, "config.sql")
            self._check_fixed(step, config.sql, "config.sql", "The query")

    def _check_url(self, step: Step, url: str) -> None:
        """The form of the address only. Where it leads is checked when the connection is made."""
        field = "config.url"
        if not url.strip():
            self._error("missing_setting", f"Enter the web address of '{step.name}'.", step.id, field)
            return
        self._check_fixed(step, url, field, "The address")
        try:
            parts = urlsplit(url)
            complete = parts.scheme in ("http", "https") and bool(parts.hostname) and (parts.port or 1) > 0
            has_login = parts.username is not None or parts.password is not None
        except ValueError:
            complete = has_login = False
        if has_login:
            self._error(
                "invalid_url",
                "The address contains a user name or password. Remove it and choose a connection that holds it.",
                step.id,
                field,
            )
        elif not complete or any(ch.isspace() for ch in url):
            self._error(
                "invalid_url",
                "This is not a complete web address. It starts with https:// or http://, and it has no spaces.",
                step.id,
                field,
            )

    def _check_transform(self, step: Step, config: TransformConfig) -> None:
        self._check_input(step, config.input)
        if not config.operations:
            self._error(
                "missing_setting", f"Add at least one operation to '{step.name}'.", step.id, "config.operations"
            )
        for index, operation in enumerate(config.operations):
            self._check_operation(step, operation, f"config.operations[{index}]")

    def _check_operation(self, step: Step, operation: Operation, field: str) -> None:
        if isinstance(operation, FilterRows):
            if not operation.filters:
                self._error("missing_setting", "Add at least one condition to the filter.", step.id, f"{field}.filters")
            self._check_filters(step, operation.filters, f"{field}.filters", "invalid_operation")
        elif isinstance(operation, CalculateColumn):
            if not operation.name.strip():
                self._error("missing_setting", "Give the calculated column a name.", step.id, f"{field}.name")
            self._check_expression(step, operation.expression, f"{field}.expression")
        elif isinstance(operation, SelectColumns):
            if not operation.columns:
                self._error("missing_setting", "Choose at least one column to keep.", step.id, f"{field}.columns")
            self._check_repeated(step, operation.columns, f"{field}.columns")
        else:
            if not operation.group_by:
                self._error("missing_setting", "Choose at least one column to group by.", step.id, f"{field}.group_by")
            if not operation.metrics:
                self._error("missing_setting", "Choose what to calculate for each group.", step.id, f"{field}.metrics")
            self._check_repeated(step, operation.group_by, f"{field}.group_by")
            named = [f"{metric.agg} of {metric.column}" for metric in operation.metrics]
            self._check_repeated(step, named, f"{field}.metrics")

    def _check_repeated(self, step: Step, names: list[str], field: str) -> None:
        for name in dict.fromkeys(name for name in names if names.count(name) > 1):
            self._error("invalid_operation", f"'{name}' is chosen more than once.", step.id, field)

    def _check_filters(self, step: Step, filters: Iterable[Filter], field: str, code: ProblemCode) -> None:
        for index, condition in enumerate(filters):
            if condition.op in ("is_null", "not_null"):
                continue
            try:
                check_value(condition)
            except ToolInputError as exc:
                self._error(code, f"This filter cannot be used. {exc}", step.id, f"{field}[{index}]")

    def _check_expression(self, step: Step, expression: str, field: str) -> None:
        try:
            check_expression(expression)
        except ToolInputError as exc:
            self._error("invalid_expression", f"The calculation cannot be used. {exc}", step.id, field)

    def _check_compute(self, step: Step, config: ComputeConfig) -> None:
        self._check_input(step, config.input)
        if config.tool not in TOOLS:
            message = f"There is no computation '{config.tool}'." if config.tool else "Choose what to compute."
            code: ProblemCode = "invalid_arguments" if config.tool else "missing_setting"
            self._error(code, message, step.id, "config.tool")
            return
        try:
            args = parse_call(config.tool, dict(config.args)).args
        except ToolInputError as exc:
            self._report_arguments(step, exc)
            return
        filters: list[Filter] = getattr(args, "filters", None) or []
        self._check_filters(step, filters, "config.args.filters", "invalid_arguments")
        derived: list[Derived] = getattr(args, "derived", None) or []
        for index, item in enumerate(derived):
            self._check_expression(step, item.expression, f"config.args.derived[{index}].expression")

    def _report_arguments(self, step: Step, exc: ToolInputError) -> None:
        """One problem for every argument that is missing or does not fit, at its own field."""
        details = exc.__cause__.errors() if isinstance(exc.__cause__, ValidationError) else []
        for error in details:
            place = "".join(f"[{part}]" if isinstance(part, int) else f".{part}" for part in error["loc"])
            known = {"missing": "is missing", "extra_forbidden": "does not exist"}
            wrong = known.get(error["type"], f"cannot be used: {error['msg']}")
            self._error(
                "invalid_arguments",
                f"The setting '{place.lstrip('.')}' of '{step.name}' {wrong}.",
                step.id,
                f"config.args{place}",
            )
        if not details:
            self._error("invalid_arguments", str(exc), step.id, "config.args")

    def _check_analyse(self, step: Step, config: AnalyseConfig) -> None:
        self._check_input(step, config.input)
        if len(config.question.strip()) < _MIN_QUESTION_CHARS:
            self._error("missing_setting", f"Write the question of '{step.name}'.", step.id, "config.question")
        self._check_fixed(step, config.question, "config.question", "The question")
        if config.setup_id is not None and self.setups is not None and config.setup_id not in self.setups:
            self._error(
                "missing_setup",
                f"The set-up of '{step.name}' no longer exists. Choose another one, or none.",
                step.id,
                "config.setup_id",
            )

    def _check_condition(self, step: ConditionStep) -> None:
        config = step.config
        if not isinstance(config, CompareValue):
            found = self._check_source(step, config.step, "config.step", "figures")
            if found is not None and not isinstance(found, AnalyseStep):
                self._error(
                    "wrong_kind",
                    f"'{found.name}' is not an analysis, so it has no figures that were checked.",
                    step.id,
                    "config.step",
                )
            return
        if config.path.strip():
            self._check_path(step, config.path, "config.path")
        else:
            self._error("missing_setting", f"Choose the value that '{step.name}' tests.", step.id, "config.path")
        if config.operator == "is_empty":
            return
        field, constant = "config.value", config.value
        if constant is None or (isinstance(constant, str) and not constant.strip()):
            self._error(
                "missing_setting", "Enter what to compare with. To test for no value, use 'is empty'.", step.id, field
            )
        elif config.operator not in ("eq", "ne") and (isinstance(constant, str | bool)):
            self._error("invalid_comparison", "Only a number can be compared with 'greater' or 'less'.", step.id, field)

    # ------------------------------------------------------------ warnings

    def _check_branches(self) -> None:
        """A step that waits for a condition and runs whatever it decides.

        One step that leads on is enough for a step to run. Next to a step that always runs, a branch
        therefore decides nothing. Two branches that meet again are no such case: without the one, the
        step would not run when the other is not taken.
        """
        for step in self.steps.values():
            if step.id in self.unordered:
                continue
            runs = self.runs[step.id]
            for need in step.needs:
                if need.branch is None or need.step not in self.yes:
                    continue
                without = 0
                for other in step.needs:
                    if other != need:
                        without |= self.runs[other.step] & self._taken(other)
                yes = self.yes[need.step]
                # The same combinations with the other outcome of this condition are this many bits lower.
                lower = 1 << self.conditions.index(need.step)
                if runs == without and (runs & yes) >> lower == runs & ~yes:
                    self.result.warnings.append(
                        Problem(
                            code="condition_without_effect",
                            step=step.id,
                            field="needs",
                            message=(
                                f"{self._name(step.id)} runs whatever {self._name(need.step)} decides. It waits for "
                                "several steps, and one that leads to it is enough. Let it wait for the condition "
                                "alone, or put the conditions one after the other."
                            ),
                        )
                    )

    def _reads_outside_data(self, step: AnalyseStep) -> bool:
        """Whether the table the analysis reads comes from a web address or a database."""
        source, seen = input_of(step), set[str]()
        while source in self.steps and source not in seen:
            seen.add(source)
            found = self.steps[source]
            if isinstance(found, GetDataStep):
                return isinstance(found.config, UrlData | PostgresData)
            source = input_of(found)
        return False

    def _check_deliveries(self) -> None:
        """Outside data can carry instructions to the model, and nobody has read what it answered."""
        ordered = [step for name, step in self.steps.items() if name not in self.unordered]
        analyses = [step for step in ordered if isinstance(step, AnalyseStep) and self._reads_outside_data(step)]
        for step in ordered:
            if not isinstance(step, DeliverStep):
                continue
            for analysis in analyses:
                if analysis.id not in self.above[step.id]:
                    continue
                approved = 0
                for other in ordered:
                    between = other.id in self.above[step.id] and analysis.id in self.above[other.id]
                    if isinstance(other, ApprovalStep) and between:
                        approved |= self.runs[other.id]
                if self.runs[step.id] & self.runs[analysis.id] & ~approved:
                    self.result.warnings.append(
                        Problem(
                            code="unreviewed_outside_data",
                            step=step.id,
                            field="needs",
                            message=(
                                f"'{analysis.name}' lets the AI read data from outside, and '{step.name}' sends a "
                                "message after it that nobody has looked at. Add an approval step between them."
                            ),
                        )
                    )
                    break

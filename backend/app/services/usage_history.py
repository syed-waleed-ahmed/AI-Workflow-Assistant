"""What an account did day by day, counted from the rows that are stored and from nothing else."""

from __future__ import annotations

import csv
import io
import uuid
from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.db import count_rows, utcnow
from app.models import ModelCall, StepRun, UsageRecord, WorkflowRun
from app.models.analysis import AnalysisStatus
from app.models.workflow import ACTIVE_RUN_STATUSES, RunStatus, StepStatus
from app.schemas.usage import (
    AnalysesUsed,
    CostEstimate,
    DayUsed,
    ModelUsed,
    RunsUsed,
    StepsUsed,
    UsageHistoryOut,
    WorkflowUsed,
)

MAX_DAYS = 90
DEFAULT_DAYS = 30

CSV_COLUMNS = (
    "day",
    "analyses",
    "analyses_failed",
    "runs",
    "runs_failed",
    "model_calls",
    "model_calls_failed",
    "prompt_tokens",
    "cached_tokens",
    "completion_tokens",
)


def history(db: Session, user_id: uuid.UUID, days: int = DEFAULT_DAYS) -> UsageHistoryOut:
    """The last `days` days in UTC, today included."""
    settings = get_settings()
    last_day = utcnow().date()
    first_day = last_day - timedelta(days=days - 1)
    since = datetime.combine(first_day, time.min, tzinfo=UTC)
    daily = {
        first_day + timedelta(days=offset): _empty_day(first_day + timedelta(days=offset)) for offset in range(days)
    }

    analyses = _analyses(db, user_id, since, daily)
    models = _models(db, user_id, since, daily)
    runs: RunsUsed | None = None
    workflows: list[WorkflowUsed] = []
    steps: list[StepsUsed] = []
    if settings.workflows_enabled:
        runs, workflows = _runs(db, user_id, since, daily, settings)
        steps = _steps(db, user_id, since)
    return UsageHistoryOut(
        days=days,
        first_day=first_day,
        last_day=last_day,
        analyses=analyses,
        models=models,
        runs=runs,
        steps=steps,
        workflows=workflows,
        daily=list(daily.values()),
        cost=_cost(models, settings),
    )


def as_csv(used: UsageHistoryOut) -> str:
    """One line for each day, for a spreadsheet."""
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(CSV_COLUMNS)
    for day in used.daily:
        writer.writerow([getattr(day, column) for column in CSV_COLUMNS])
    return out.getvalue()


def _empty_day(day: date) -> DayUsed:
    return DayUsed(
        day=day,
        analyses=0,
        analyses_failed=0,
        runs=0,
        runs_failed=0,
        model_calls=0,
        model_calls_failed=0,
        prompt_tokens=0,
        cached_tokens=0,
        completion_tokens=0,
    )


def _median_ms(values: list[int]) -> int | None:
    return round(median(values)) if values else None


def _elapsed_ms(start: datetime | None, end: datetime | None) -> int | None:
    if start is None or end is None:
        return None
    return max(0, round((end - start).total_seconds() * 1000))


def _analyses(db: Session, user_id: uuid.UUID, since: datetime, daily: dict[date, DayUsed]) -> AnalysesUsed:
    rows = db.execute(
        select(UsageRecord.outcome, UsageRecord.tool_calls, UsageRecord.duration_ms, UsageRecord.created_at).where(
            UsageRecord.user_id == user_id, UsageRecord.created_at >= since
        )
    ).all()
    counts: dict[str, int] = defaultdict(int)
    durations: list[int] = []
    tool_calls = 0
    for outcome, tools, duration_ms, created_at in rows:
        counts[outcome] += 1
        tool_calls += tools
        if outcome == AnalysisStatus.COMPLETED.value:
            durations.append(duration_ms)
        day = daily.get(created_at.date())
        if day is not None:
            day.analyses += 1
            day.analyses_failed += outcome == AnalysisStatus.FAILED.value
    return AnalysesUsed(
        total=len(rows),
        completed=counts[AnalysisStatus.COMPLETED.value],
        failed=counts[AnalysisStatus.FAILED.value],
        cancelled=counts[AnalysisStatus.CANCELLED.value],
        tool_calls=tool_calls,
        median_duration_ms=_median_ms(durations),
    )


def _models(db: Session, user_id: uuid.UUID, since: datetime, daily: dict[date, DayUsed]) -> list[ModelUsed]:
    rows = db.execute(
        select(
            ModelCall.model,
            ModelCall.outcome,
            ModelCall.prompt_tokens,
            ModelCall.cached_tokens,
            ModelCall.completion_tokens,
            ModelCall.duration_ms,
            ModelCall.created_at,
        ).where(ModelCall.user_id == user_id, ModelCall.created_at >= since)
    ).all()
    by_model: dict[str, ModelUsed] = {}
    durations: dict[str, list[int]] = defaultdict(list)
    for model, outcome, prompt, cached, completion, duration_ms, created_at in rows:
        used = by_model.setdefault(
            model,
            ModelUsed(
                model=model,
                calls=0,
                failed=0,
                prompt_tokens=0,
                cached_tokens=0,
                completion_tokens=0,
                median_duration_ms=None,
            ),
        )
        failed = outcome != "answered"
        used.calls += 1
        used.failed += failed
        used.prompt_tokens += prompt
        used.cached_tokens += cached
        used.completion_tokens += completion
        if not failed:
            durations[model].append(duration_ms)
        day = daily.get(created_at.date())
        if day is not None:
            day.model_calls += 1
            day.model_calls_failed += failed
            day.prompt_tokens += prompt
            day.cached_tokens += cached
            day.completion_tokens += completion
    for model, used in by_model.items():
        used.median_duration_ms = _median_ms(durations[model])
    return sorted(by_model.values(), key=lambda used: (-used.calls, used.model))


def _runs(
    db: Session, user_id: uuid.UUID, since: datetime, daily: dict[date, DayUsed], settings: Settings
) -> tuple[RunsUsed, list[WorkflowUsed]]:
    rows = db.execute(
        select(
            WorkflowRun.workflow_id,
            WorkflowRun.workflow_name,
            WorkflowRun.status,
            WorkflowRun.trigger,
            WorkflowRun.created_at,
            WorkflowRun.finished_at,
        )
        .where(WorkflowRun.user_id == user_id, WorkflowRun.created_at >= since)
        .order_by(WorkflowRun.created_at)
    ).all()
    counts: dict[str, int] = defaultdict(int)
    by_trigger: dict[str, int] = defaultdict(int)
    by_workflow: dict[uuid.UUID, WorkflowUsed] = {}
    durations: dict[uuid.UUID, list[int]] = defaultdict(list)
    for workflow_id, name, status, trigger, created_at, finished_at in rows:
        active = status in ACTIVE_RUN_STATUSES
        counts["in_progress" if active else status] += 1
        by_trigger[trigger] += 1
        used = by_workflow.setdefault(
            workflow_id,
            WorkflowUsed(
                workflow_id=workflow_id,
                name=name,
                runs=0,
                succeeded=0,
                failed=0,
                cancelled=0,
                in_progress=0,
                median_duration_ms=None,
            ),
        )
        # The rows come oldest first, so the name of the newest run is the one that stays.
        used.name = name
        used.runs += 1
        used.succeeded += status == RunStatus.SUCCEEDED.value
        used.failed += status == RunStatus.FAILED.value
        used.cancelled += status == RunStatus.CANCELLED.value
        used.in_progress += active
        elapsed = _elapsed_ms(created_at, finished_at)
        if status == RunStatus.SUCCEEDED.value and elapsed is not None:
            durations[workflow_id].append(elapsed)
        day = daily.get(created_at.date())
        if day is not None:
            day.runs += 1
            day.runs_failed += status == RunStatus.FAILED.value
    for workflow_id, used in by_workflow.items():
        used.median_duration_ms = _median_ms(durations[workflow_id])
    stored = count_rows(db, WorkflowRun, WorkflowRun.user_id == user_id)
    runs = RunsUsed(
        total=len(rows),
        succeeded=counts[RunStatus.SUCCEEDED.value],
        failed=counts[RunStatus.FAILED.value],
        cancelled=counts[RunStatus.CANCELLED.value],
        in_progress=counts["in_progress"],
        by_trigger=dict(sorted(by_trigger.items())),
        complete=stored < settings.max_runs_kept_per_user,
        runs_kept=settings.max_runs_kept_per_user,
    )
    return runs, sorted(by_workflow.values(), key=lambda used: (-used.runs, used.name.lower()))


def _steps(db: Session, user_id: uuid.UUID, since: datetime) -> list[StepsUsed]:
    ended = (StepStatus.SUCCEEDED.value, StepStatus.FAILED.value)
    rows = db.execute(
        select(StepRun.type, StepRun.status, StepRun.attempts, StepRun.started_at, StepRun.finished_at)
        .join(WorkflowRun, WorkflowRun.id == StepRun.run_id)
        .where(StepRun.user_id == user_id, WorkflowRun.created_at >= since, StepRun.status.in_(ended))
    ).all()
    by_type: dict[str, StepsUsed] = {}
    durations: dict[str, list[int]] = defaultdict(list)
    for kind, status, attempts, started_at, finished_at in rows:
        used = by_type.setdefault(
            kind, StepsUsed(type=kind, ended=0, failed=0, further_attempts=0, median_duration_ms=None)
        )
        used.ended += 1
        used.failed += status == StepStatus.FAILED.value
        used.further_attempts += max(0, attempts - 1)
        elapsed = _elapsed_ms(started_at, finished_at)
        if elapsed is not None:
            durations[kind].append(elapsed)
    for kind, used in by_type.items():
        used.median_duration_ms = _median_ms(durations[kind])
    return sorted(by_type.values(), key=lambda used: (-used.ended, used.type))


def _cost(models: list[ModelUsed], settings: Settings) -> CostEstimate | None:
    fresh = settings.model_price_input_per_million
    cached = settings.model_price_cached_input_per_million
    output = settings.model_price_output_per_million
    if fresh is None or cached is None or output is None:
        return None
    amount = sum(
        (used.prompt_tokens - used.cached_tokens) * fresh
        + used.cached_tokens * cached
        + used.completion_tokens * output
        for used in models
    )
    return CostEstimate(
        amount=round(amount / 1_000_000, 4),
        input_per_million=fresh,
        cached_input_per_million=cached,
        output_per_million=output,
    )

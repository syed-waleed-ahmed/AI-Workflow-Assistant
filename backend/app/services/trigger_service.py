"""Triggers: what starts runs of a workflow without a person. Scoped to the owner.

A trigger always runs the published version, never while a run that it started before is still
going, and within the limits of a start by hand. What it cannot start is skipped and not made up
for later; its `note` then says when and why.

The time is always passed in, so that every rule here can be tried out for any moment.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, NamedTuple

from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.connections.encryption import NoKeys, Unreadable, seal_secret, unseal_secret
from app.core.config import get_settings
from app.core.db import count_rows, lock_row
from app.core.exceptions import (
    AppError,
    AuthenticationError,
    ConflictError,
    NotFoundError,
    QuotaExceededError,
    ServiceUnavailableError,
    UnprocessableError,
)
from app.models import Dataset, Trigger, TriggerEvent, TriggerKind, User, Workflow, WorkflowRun
from app.models.workflow import ACTIVE_RUN_STATUSES
from app.schemas.trigger import (
    ChangeTriggerRequest,
    NewTrigger,
    ScheduleTrigger,
    TriggerCreated,
    TriggerOut,
    WebhookTrigger,
)
from app.schemas.workflow import LastRun
from app.services import workflow_service
from app.utils.webhook_signature import SIGNATURE_HEADER, TIMESTAMP_HEADER
from app.workflows import webhook_auth
from app.workflows.engine import StartedBy
from app.workflows.schedule import Schedule, describe, last_run, next_run

logger = logging.getLogger(__name__)

HOOK_PATH = "/api/v1/hooks/"
EVENTS_KEPT = timedelta(hours=24)
# A run that starts later than this after its time says by how much.
_ON_TIME = timedelta(minutes=2)
_RETRY_AFTER = timedelta(minutes=5)
# Schedules that one call starts. The rest follows in the next call, after the other work of the caller.
_BATCH = 100

_SCHEDULE_UNREADABLE = "Switched off: its schedule cannot be read any more. Set it again."
_CANNOT_CHECK = (
    "Requests are refused: the signing secret cannot be read any more. Replace the address to get a new one."
)
_SIGNATURE_PROBLEMS: dict[webhook_auth.Reason, str] = {
    "missing": (
        f"This webhook requires a signature: the headers {TIMESTAMP_HEADER} and {SIGNATURE_HEADER}. "
        "At least one of them is missing."
    ),
    "malformed": (
        f"The signature is malformed. {TIMESTAMP_HEADER} is the time in seconds since 1970, and "
        f"{SIGNATURE_HEADER} is sha256=<HMAC-SHA256 in hex>."
    ),
    "expired": (
        f"The signature has expired: its time is more than {webhook_auth.TOLERANCE_SECONDS} seconds "
        "away from the time of this server."
    ),
    "wrong": "The signature is wrong for this time, this body and the signing secret of this webhook.",
}


class Listening(NamedTuple):
    """The webhook that a request has reached, and the address by which it came."""

    trigger_id: uuid.UUID
    address: str  # the hash of the token, as the table stores it


class Received(NamedTuple):
    status: Literal["accepted", "duplicate"]
    run_id: uuid.UUID | None


class _Address(NamedTuple):
    token: str
    secret: str | None  # None on a server that cannot store one
    columns: dict[str, Any]


# ---------------------------------------------------------------- what the owner sees


def get_trigger(db: Session, user_id: uuid.UUID, trigger_id: uuid.UUID) -> Trigger:
    """Fetch a trigger the user owns. Someone else's trigger is reported as not found."""
    trigger = db.scalar(select(Trigger).where(Trigger.id == trigger_id, Trigger.user_id == user_id))
    if trigger is None:
        raise NotFoundError("Trigger not found.")
    return trigger


def list_triggers(db: Session, workflow: Workflow) -> list[TriggerOut]:
    rows = db.scalars(
        select(Trigger).where(Trigger.workflow_id == workflow.id).order_by(Trigger.created_at, Trigger.id)
    ).all()
    last_runs = _last_runs(db, [row.id for row in rows])
    return [_out(row, last_runs.get(row.id)) for row in rows]


def to_out(db: Session, trigger: Trigger) -> TriggerOut:
    return _out(trigger, _last_runs(db, [trigger.id]).get(trigger.id))


def _last_runs(db: Session, trigger_ids: list[uuid.UUID]) -> dict[uuid.UUID, WorkflowRun]:
    newest = (
        select(
            WorkflowRun.id,
            func.row_number()
            .over(partition_by=WorkflowRun.trigger_id, order_by=(WorkflowRun.created_at.desc(), WorkflowRun.id))
            .label("place"),
        )
        .where(WorkflowRun.trigger_id.in_(trigger_ids))
        .subquery()
    )
    rows = db.scalars(select(WorkflowRun).join(newest, newest.c.id == WorkflowRun.id).where(newest.c.place == 1))
    return {row.trigger_id: row for row in rows if row.trigger_id is not None}


def _schedule_of(trigger: Trigger) -> Schedule | None:
    """The schedule of a trigger. None when it has none, or when the stored one cannot be read any more."""
    if trigger.schedule is None:
        return None
    try:
        return Schedule.model_validate(trigger.schedule)
    except ValidationError:
        return None


def _out(trigger: Trigger, last: WorkflowRun | None) -> TriggerOut:
    schedule = _schedule_of(trigger)
    return TriggerOut(
        id=trigger.id,
        workflow_id=trigger.workflow_id,
        kind=trigger.kind,
        enabled=trigger.enabled,
        created_at=trigger.created_at,
        note=trigger.note,
        schedule=schedule,
        schedule_text=describe(schedule) if schedule else None,
        next_at=trigger.next_at,
        dataset_name=trigger.dataset_name,
        require_signature=trigger.require_signature,
        address_hint=trigger.address_hint,
        last_run=LastRun.model_validate(last) if last else None,
        schedules_exact=get_settings().schedules_exact,
    )


def _created(db: Session, trigger: Trigger, token: str | None, secret: str | None) -> TriggerCreated:
    address = HOOK_PATH + token if token else None
    return TriggerCreated(**to_out(db, trigger).model_dump(), address=address, signing_secret=secret)


# ---------------------------------------------------------------- changes by the owner


def _new_address(trigger_id: uuid.UUID, user_id: uuid.UUID, *, signed: bool) -> _Address:
    """A new token and a new signing secret, with the columns that keep them.

    Only a server without keys makes no secret, because it cannot store one. A webhook that
    requires a signature is refused there, as a connection would be.
    """
    token, secret = webhook_auth.new_token(), webhook_auth.new_signing_secret()
    columns: dict[str, Any] = {"token_hash": webhook_auth.token_hash(token), "address_hint": token[-4:]}
    try:
        columns["signing_secret"] = seal_secret(secret, trigger_id, user_id)
    except NoKeys:
        if signed:
            raise ServiceUnavailableError(
                "This server has no key to store a signing secret with, so a webhook that requires a "
                "signature cannot be set up.",
                code="connections_not_configured",
            ) from None
        return _Address(token, None, columns | {"signing_secret": None})
    return _Address(token, secret, columns)


def create_trigger(db: Session, workflow: Workflow, payload: NewTrigger, now: datetime) -> TriggerCreated:
    """Add a trigger to a workflow that has been published. The answer shows the secrets of a webhook, this once."""
    trigger_id = uuid.uuid4()
    token: str | None = None
    secret: str | None = None
    columns: dict[str, Any]
    if isinstance(payload, ScheduleTrigger):
        columns = {"schedule": payload.schedule.model_dump(mode="json"), "next_at": next_run(payload.schedule, now)}
    elif isinstance(payload, WebhookTrigger):
        token, secret, columns = _new_address(trigger_id, workflow.user_id, signed=payload.require_signature)
        columns["require_signature"] = payload.require_signature
    else:
        columns = {"dataset_name": payload.dataset_name}

    lock_row(db, User, workflow.user_id)  # the two limits are counted and the trigger is stored as one
    if _keep(db, workflow.id) is None:  # deleted in another tab since this request found it
        raise NotFoundError("Workflow not found.")
    if workflow.published_version is None:
        raise ConflictError("Publish the workflow before you give it a trigger.", code="not_published")
    settings = get_settings()
    if count_rows(db, Trigger, Trigger.workflow_id == workflow.id) >= settings.max_triggers_per_workflow:
        raise QuotaExceededError(
            f"A workflow can have {settings.max_triggers_per_workflow} triggers. Delete one to add another.",
            code="trigger_limit_reached",
        )
    if count_rows(db, Trigger, Trigger.user_id == workflow.user_id) >= settings.max_triggers_per_user:
        raise QuotaExceededError(
            f"You have reached the limit of {settings.max_triggers_per_user} triggers. Delete one to add another.",
            code="trigger_limit_reached",
        )
    trigger = Trigger(
        id=trigger_id, user_id=workflow.user_id, workflow_id=workflow.id, kind=payload.kind, created_at=now, **columns
    )
    db.add(trigger)
    db.commit()
    logger.info("trigger created", extra={"trigger_id": str(trigger.id), "kind": trigger.kind})
    return _created(db, trigger, token, secret)


def _held(db: Session, trigger: Trigger) -> Trigger:
    """The trigger as it is now, held until the transaction ends."""
    lock_row(db, Trigger, trigger.id)
    fresh = select(Trigger).where(Trigger.id == trigger.id).execution_options(populate_existing=True)
    if db.scalar(fresh) is None:  # deleted in another tab since this request found it
        raise NotFoundError("Trigger not found.")
    return trigger


def change_trigger(db: Session, trigger: Trigger, payload: ChangeTriggerRequest, now: datetime) -> Trigger:
    """Switch a trigger on or off, or change what belongs to its kind."""
    _held(db, trigger)
    belongs_to = {"schedule": TriggerKind.SCHEDULE, "dataset_name": TriggerKind.DATASET}
    belongs_to["require_signature"] = TriggerKind.WEBHOOK
    for field, kind in belongs_to.items():
        if getattr(payload, field) is not None and trigger.kind != kind.value:
            raise UnprocessableError(f"A {trigger.kind} trigger has no `{field}`.", code="not_for_this_kind")
    if payload.require_signature and trigger.signing_secret is None:
        raise ConflictError(
            "This webhook has no signing secret. Replace its address to get one, and then require the signature.",
            code="signing_secret_missing",
        )
    if payload.schedule is not None:
        trigger.schedule = payload.schedule.model_dump(mode="json")
    if payload.dataset_name is not None:
        trigger.dataset_name = payload.dataset_name
    if payload.require_signature is not None:
        trigger.require_signature = payload.require_signature
    switched_on = payload.enabled is True and not trigger.enabled
    if payload.enabled is not None:
        trigger.enabled = payload.enabled
    if switched_on:
        # The count of failures starts anew: the runs up to now are not looked at again.
        newest = select(func.max(WorkflowRun.created_at)).where(WorkflowRun.trigger_id == trigger.id)
        trigger.failures_after = db.scalar(newest) or trigger.failures_after
        trigger.note = None
    if trigger.kind == TriggerKind.SCHEDULE.value:
        if not trigger.enabled:
            trigger.next_at = None
        elif switched_on or payload.schedule is not None:
            schedule = _schedule_of(trigger)
            if schedule is None:
                raise UnprocessableError(
                    "The schedule of this trigger cannot be read any more. Set it again.", code="schedule_unreadable"
                )
            trigger.next_at = next_run(schedule, now)
    db.commit()
    return trigger


def delete_trigger(db: Session, trigger: Trigger) -> None:
    """Delete it. A run that it has started goes on, and its runs keep the kind of trigger they had."""
    db.delete(trigger)
    db.commit()
    logger.info("trigger deleted", extra={"trigger_id": str(trigger.id)})


def rotate(db: Session, trigger: Trigger) -> TriggerCreated:
    """Give a webhook a new address and a new signing secret. The old ones stop working at once."""
    _held(db, trigger)
    if trigger.kind != TriggerKind.WEBHOOK.value:
        raise UnprocessableError("Only a webhook has an address to replace.", code="not_for_this_kind")
    token, secret, columns = _new_address(trigger.id, trigger.user_id, signed=trigger.require_signature is not False)
    for column, value in columns.items():
        setattr(trigger, column, value)
    if trigger.note == _CANNOT_CHECK:
        trigger.note = None
    db.commit()
    logger.info("webhook address replaced", extra={"trigger_id": str(trigger.id)})
    return _created(db, trigger, token, secret)


# ---------------------------------------------------------------- starting a run


def _when(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%d at %H:%M UTC")


def _keep(db: Session, workflow_id: uuid.UUID) -> Workflow | None:
    """The workflow as it is now, kept from being deleted until the transaction ends. None when it is gone.

    Held as a row that refers to it would hold it, and no more: saving and testing its draft go on.
    """
    held = select(Workflow).where(Workflow.id == workflow_id).with_for_update(read=True, key_share=True)
    return db.scalar(held.execution_options(populate_existing=True))


def _hold(db: Session, trigger_id: uuid.UUID) -> Trigger | None:
    """The trigger as it is now, held with its account and its workflow. None when it is gone.

    The account first, then the workflow, then the trigger: the order in which the deletion of an
    account or of a workflow reaches them. In another order, a start and a deletion at the same
    moment could wait for each other, and one of them would fail.
    """
    owner = db.execute(select(Trigger.user_id, Trigger.workflow_id).where(Trigger.id == trigger_id)).one_or_none()
    if owner is None:
        return None
    lock_row(db, User, owner.user_id)
    _keep(db, owner.workflow_id)
    lock_row(db, Trigger, trigger_id)
    return db.scalar(select(Trigger).where(Trigger.id == trigger_id).execution_options(populate_existing=True))


def _note(db: Session, trigger_id: uuid.UUID, text: str) -> None:
    """Leave a note in a transaction of its own, after the one that was to start a run has been undone."""
    db.execute(
        update(Trigger)
        .where(Trigger.id == trigger_id)
        .values(note=text[:500])
        .execution_options(synchronize_session=False)
    )
    db.commit()


def _run(db: Session, trigger: Trigger, kind: StartedBy, first_event: str, now: datetime) -> WorkflowRun:
    """Start the published version for a trigger that is held, and commit with what the caller has changed.

    Raises `ConflictError` while a run of this trigger is still going, and whatever refuses a start
    by hand. Then everything the caller has changed is undone, and the note says when and why.
    """
    trigger_id = trigger.id
    try:
        still_going = (WorkflowRun.trigger_id == trigger_id, WorkflowRun.status.in_(ACTIVE_RUN_STATUSES))
        if count_rows(db, WorkflowRun, *still_going):
            raise ConflictError("The run that this trigger started before is still going.", code="run_active")
        workflow = db.get(Workflow, trigger.workflow_id)  # as `_hold` has just read it
        if workflow is None:  # pragma: no cover - it is kept from deletion, and its triggers go with it
            raise NotFoundError("Workflow not found.")
        trigger.note = None
        return workflow_service.start_for_trigger(
            db, workflow, kind=kind, trigger_id=trigger_id, first_event=first_event
        )
    except AppError as exc:
        db.rollback()
        _note(db, trigger_id, f"Skipped on {_when(now)}: {exc.message}")
        raise


# ---------------------------------------------------------------- schedules


def fire_due(db: Session, now: datetime) -> int:
    """Start a run for every schedule whose time has come. Returns how many runs were started.

    Each trigger has a transaction of its own, so one that fails does not hold up the others.
    """
    due = db.execute(
        select(Trigger.id, Trigger.next_at)
        .where(Trigger.kind == TriggerKind.SCHEDULE.value, Trigger.enabled, Trigger.next_at <= now)
        .order_by(Trigger.next_at, Trigger.id)
        .limit(_BATCH)
    ).all()
    db.rollback()
    started = 0
    for trigger_id, due_at in due:
        assert due_at is not None  # the comparison has left out those without a time
        try:
            started += _fire(db, trigger_id, due_at, now)
        except Exception:
            db.rollback()
            logger.exception("a schedule could not start its run", extra={"trigger_id": str(trigger_id)})
            _put_off(db, trigger_id, due_at, now)
    return started


def _take(db: Session, trigger_id: uuid.UUID, due_at: datetime, following: datetime, note: str | None = None) -> bool:
    """Move a schedule on from the time that is due. False when somebody else has done it already.

    The condition is part of the update, so of two servers that see the same time only one gets it.
    """
    values: dict[str, Any] = {"next_at": following} | ({} if note is None else {"note": note[:500]})
    taken = db.execute(
        update(Trigger)
        .where(Trigger.id == trigger_id, Trigger.next_at == due_at, Trigger.enabled)
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    return bool(taken.rowcount)  # type: ignore[attr-defined]


def _late_by(delay: timedelta) -> str:
    """', 2 hours 30 minutes late' for a run that starts well after its time, and nothing otherwise."""
    if delay <= _ON_TIME:
        return ""
    minutes = int(delay.total_seconds() // 60)
    parts = ((minutes // 1440, "day"), (minutes // 60 % 24, "hour"), (minutes % 60, "minute"))
    words = [f"{count} {unit}{'' if count == 1 else 's'}" for count, unit in parts if count]
    return f", {' '.join(words[:2])} late"


def _fire(db: Session, trigger_id: uuid.UUID, due_at: datetime, now: datetime) -> bool:
    """One schedule that is due: it moves on to its next time and its run starts, in one transaction.

    However many of its times have passed, for example while the server slept, there is one run.
    It stands for the last of them, and says how late it is.
    """
    trigger = _hold(db, trigger_id)
    if trigger is None:
        db.rollback()
        return False
    schedule = _schedule_of(trigger)
    if schedule is None:
        trigger.enabled, trigger.next_at, trigger.note = False, None, _SCHEDULE_UNREADABLE
        db.commit()
        return False
    following = next_run(schedule, now)
    if not _take(db, trigger_id, due_at, following):
        db.rollback()  # another server has this time, or the owner has changed the trigger
        return False
    late = _late_by(now - last_run(schedule, now))
    try:
        _run(db, trigger, "schedule", f"Started by the schedule: {describe(schedule)}{late}.", now)
    except AppError:
        # The refusal has undone the step to the next time with everything else.
        _take(db, trigger_id, due_at, following)
        db.commit()
        return False
    return True


def _put_off(db: Session, trigger_id: uuid.UUID, due_at: datetime, now: datetime) -> None:
    """After an error that nobody expected: one more try in a few minutes, and after that the next time.

    Left as it is, the schedule would be due again at once, and fail again, every few seconds.
    """
    try:
        found = db.get(Trigger, trigger_id, populate_existing=True)
        schedule = _schedule_of(found) if found else None
        if schedule is None:
            db.rollback()
            return
        following = next_run(schedule, now)
        if last_run(schedule, due_at) == due_at:  # a time of the schedule, so this was the first try
            again = min(now + _RETRY_AFTER, following)
            note = f"Could not be started on {_when(now)} because of an error on the server. It is tried once more."
        else:
            again = following
            note = f"Skipped on {_when(now)}: an error on the server kept it from starting, twice."
        _take(db, trigger_id, due_at, again, note)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("a schedule could not be put off after an error", extra={"trigger_id": str(trigger_id)})


# ---------------------------------------------------------------- webhooks


def find_by_token(db: Session, token: str) -> Listening | None:
    """The webhook with this address, unless it is switched off."""
    address = webhook_auth.token_hash(token)
    trigger_id = db.scalar(select(Trigger.id).where(Trigger.token_hash == address, Trigger.enabled))
    return None if trigger_id is None else Listening(trigger_id, address)


def receive(
    db: Session,
    found: Listening,
    *,
    body: bytes,
    timestamp: str | None,
    signature: str | None,
    idempotency_key: str | None,
    now: datetime,
) -> Received:
    """Start a run for a request to the webhook it has found, unless the same request has started one before.

    `timestamp`, `signature` and `idempotency_key` are the headers of the request, as they arrived.
    The same request is one with a signature or with an Idempotency-Key that was accepted before.
    Raises 401 `signature_invalid`, 409 `run_active`, the refusal of a limit, and 404 when the
    address was replaced or switched off while the request was on its way. What is refused is not
    remembered.
    """
    try:
        return _receive(db, found, body, timestamp, signature, idempotency_key, now)
    except AppError:
        db.rollback()  # the trigger is no longer held; a note is saved by then
        raise


def _receive(
    db: Session,
    found: Listening,
    body: bytes,
    timestamp: str | None,
    signature: str | None,
    idempotency_key: str | None,
    now: datetime,
) -> Received:
    # Everything that the request is checked against is read here, when nobody else can change it any more.
    trigger = _hold(db, found.trigger_id)
    if trigger is None or not trigger.enabled or trigger.token_hash != found.address:
        raise NotFoundError("Not found.")
    signed = trigger.require_signature is not False  # only the owner's explicit choice opens the address
    # What is remembered of this request: its signature, and the name that it gives itself. A message
    # that is sent again keeps its name and is signed anew. Without a signature, the name is all there is.
    keys: list[str] = []
    if signed:
        problem = webhook_auth.check(timestamp, signature, _signing_secret(db, trigger), body, now=now.timestamp())
        if problem is not None:
            raise AuthenticationError(_SIGNATURE_PROBLEMS[problem], code="signature_invalid")
        keys.append(webhook_auth.replay_key(timestamp or "", signature or ""))
    if idempotency_key:  # only looked at here, so a request without a valid signature learns nothing from it
        keys.append(webhook_auth.named_key(idempotency_key, address=found.address, signed=signed))
    if keys:
        seen = select(TriggerEvent.key).where(TriggerEvent.trigger_id == trigger.id, TriggerEvent.key.in_(keys))
        if db.scalars(seen).first() is not None:
            db.rollback()
            return Received("duplicate", None)
        db.add_all(TriggerEvent(trigger_id=trigger.id, key=key, created_at=now) for key in keys)
    hint = trigger.address_hint
    run = _run(db, trigger, "webhook", f"Started by a request to the webhook address that ends in {hint}.", now)
    return Received("accepted", run.id)


def _signing_secret(db: Session, trigger: Trigger) -> str:
    """The key of the signature. Without it nothing can be checked, so nothing is accepted."""
    try:
        return unseal_secret(trigger.signing_secret or "", trigger.id, trigger.user_id)
    except (NoKeys, Unreadable):
        trigger_id, noted = trigger.id, trigger.note == _CANNOT_CHECK
        db.rollback()
        if not noted:
            _note(db, trigger_id, _CANNOT_CHECK)
        raise ServiceUnavailableError(
            "The signing secret of this webhook cannot be read on this server. Its owner has to replace the address.",
            code="signing_secret_unreadable",
        ) from None


def delete_old_events(db: Session, now: datetime) -> int:
    """Forget the requests that were accepted more than a day ago. Returns how many."""
    gone = db.execute(delete(TriggerEvent).where(TriggerEvent.created_at < now - EVENTS_KEPT))
    db.commit()
    return int(gone.rowcount)  # type: ignore[attr-defined]


# ---------------------------------------------------------------- uploads


def dataset_uploaded(db: Session, dataset: Dataset, now: datetime) -> int:
    """Start the runs that wait for an upload with the name of this dataset. Returns how many were started.

    Never raises: the upload has succeeded, whatever happens here. A table that a run has made is
    not an upload and starts nothing, or a workflow could start itself again and again.
    """
    try:
        if dataset.run_id is not None or dataset.file_format == "run" or dataset.expires_at is not None:
            return 0
        return _start_for_upload(db, dataset.user_id, dataset.name, now)
    except Exception:  # also what goes wrong while a failure is noted: the database may be away
        logger.exception("could not look at the triggers of an upload")
        return 0


def _start_for_upload(db: Session, user_id: uuid.UUID, name: str, now: datetime) -> int:
    waiting = (
        Trigger.user_id == user_id,
        Trigger.kind == TriggerKind.DATASET.value,
        Trigger.enabled,
        Trigger.dataset_name == name,
    )
    trigger_ids = db.scalars(select(Trigger.id).where(*waiting).order_by(Trigger.created_at, Trigger.id)).all()
    started = 0
    for trigger_id in trigger_ids:
        try:
            started += _upload_fires(db, trigger_id, name, now)
        except Exception:  # the other triggers of this upload still get their turn
            logger.exception("an upload could not start its run", extra={"trigger_id": str(trigger_id)})
            db.rollback()
            _note(db, trigger_id, f"Could not be started on {_when(now)} because of an error on the server.")
    return started


def _upload_fires(db: Session, trigger_id: uuid.UUID, name: str, now: datetime) -> bool:
    trigger = _hold(db, trigger_id)
    if trigger is None or not trigger.enabled or trigger.dataset_name != name:
        db.rollback()  # deleted, switched off or given another name a moment ago
        return False
    try:
        _run(db, trigger, "dataset", f"Started by the upload of the dataset '{name}'.", now)
    except AppError:
        return False  # the note says why
    return True

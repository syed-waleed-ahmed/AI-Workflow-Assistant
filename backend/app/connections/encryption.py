"""Sign-in details as they are stored: encrypted, and tied to one connection of one user.

The ids of the connection and its owner are inside the encrypted text and compared when it is read.
So somebody who can write to the database, but has no key, cannot put the details of one user into
the connection of another. The signing secret of a webhook trigger is stored in the same way, tied
to its trigger.
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Literal

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from pydantic import ValidationError

from app.connections.details import ANY_DETAILS, WITH_SECRETS, Details
from app.core.config import get_settings

logger = logging.getLogger(__name__)


class NoKeys(Exception):
    """`CREDENTIALS_KEYS` is empty or not made of Fernet keys."""


class Unreadable(Exception):
    """No key fits, or the text belongs to another connection."""


def _each_key() -> list[Fernet]:
    """The keys are read when they are needed: a wrong one must not keep the server from starting.

    One entry that is no key refuses them all. If the others were used without it, a slip while
    changing keys would go unnoticed until the older key is taken away, and with it every connection.
    """
    texts = [text.strip() for text in get_settings().credentials_keys.split(",") if text.strip()]
    if not texts:
        raise NoKeys("there is no key")
    try:
        return [Fernet(text) for text in texts]
    except ValueError:
        logger.error("CREDENTIALS_KEYS contains something that is not a Fernet key.")
        raise NoKeys("a key cannot be used") from None


def _keys() -> MultiFernet:
    return MultiFernet(_each_key())


def keys_problem() -> str | None:
    """Why nothing can be stored or opened at the moment, or None when the keys can be used."""
    try:
        _each_key()
    except NoKeys as exc:
        return str(exc)
    return None


def report_unusable_keys() -> None:
    """Say it when the server starts, and not only when the first run fails at a step with a connection."""
    if problem := keys_problem():
        logger.error(
            "CREDENTIALS_KEYS cannot be used (%s). No connection can be stored or opened until it is set.", problem
        )


def read_by(text: str) -> Literal["first", "older", "none"]:
    """Which key reads a stored text: the first one, only an older one, or none of them."""
    for position, key in enumerate(_each_key()):
        try:
            key.decrypt(text.encode())
        except InvalidToken:
            continue
        return "older" if position else "first"
    return "none"


def seal(details: Details, connection_id: uuid.UUID, user_id: uuid.UUID) -> str:
    content = {
        "connection": str(connection_id),
        "owner": str(user_id),
        "details": details.model_dump(mode="json", context=WITH_SECRETS),
    }
    return _keys().encrypt(json.dumps(content).encode()).decode("ascii")


def unseal(text: str, connection_id: uuid.UUID, user_id: uuid.UUID) -> Details:
    try:
        content = json.loads(_keys().decrypt(text.encode()))
        # The secret of a trigger has no connection in it, and is refused here like a foreign one.
        if (content.get("connection"), content.get("owner")) != (str(connection_id), str(user_id)):
            raise Unreadable("belongs to another connection")
        return ANY_DETAILS.validate_python(content["details"])
    except (InvalidToken, ValidationError):
        raise Unreadable("no key fits, or the details have an old form") from None


def seal_secret(secret: str, trigger_id: uuid.UUID, user_id: uuid.UUID) -> str:
    """One secret text of a trigger, tied to the trigger and its owner like the details of a connection."""
    content = {"trigger": str(trigger_id), "owner": str(user_id), "secret": secret}
    return _keys().encrypt(json.dumps(content).encode()).decode("ascii")


def unseal_secret(text: str, trigger_id: uuid.UUID, user_id: uuid.UUID) -> str:
    try:
        content = json.loads(_keys().decrypt(text.encode()))
    except InvalidToken:
        raise Unreadable("no key fits") from None
    if (content.get("trigger"), content.get("owner")) != (str(trigger_id), str(user_id)):
        raise Unreadable("belongs to another trigger")
    return str(content["secret"])


def seal_again(text: str) -> str:
    """The same content, encrypted with the first key."""
    try:
        return _keys().rotate(text.encode()).decode("ascii")
    except InvalidToken:
        raise Unreadable("no key fits") from None

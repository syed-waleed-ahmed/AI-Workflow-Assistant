"""Sign-in details as they are stored: encrypted, and tied to one connection of one user.

The ids of the connection and its owner are inside the encrypted text and compared when it is read.
So somebody who can write to the database, but has no key, cannot put the details of one user into
the connection of another.
"""

from __future__ import annotations

import json
import logging
import uuid

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from pydantic import ValidationError

from app.connections.details import ANY_DETAILS, WITH_SECRETS, Details
from app.core.config import get_settings

logger = logging.getLogger(__name__)


class NoKeys(Exception):
    """`CREDENTIALS_KEYS` is empty or not made of Fernet keys."""


class Unreadable(Exception):
    """No key fits, or the text belongs to another connection."""


def _keys() -> MultiFernet:
    """The keys are read when they are needed: a wrong one must not keep the server from starting."""
    texts = [text.strip() for text in get_settings().credentials_keys.split(",") if text.strip()]
    if not texts:
        raise NoKeys("there is no key")
    try:
        return MultiFernet([Fernet(text) for text in texts])
    except ValueError:
        logger.error("CREDENTIALS_KEYS contains something that is not a Fernet key.")
        raise NoKeys("a key cannot be used") from None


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
        if (content["connection"], content["owner"]) != (str(connection_id), str(user_id)):
            raise Unreadable("belongs to another connection")
        return ANY_DETAILS.validate_python(content["details"])
    except (InvalidToken, ValidationError):
        raise Unreadable("no key fits, or the details have an old form") from None


def seal_again(text: str) -> str:
    """The same content, encrypted with the first key."""
    try:
        return _keys().rotate(text.encode()).decode("ascii")
    except InvalidToken:
        raise Unreadable("no key fits") from None

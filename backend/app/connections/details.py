"""The sign-in details of each kind of connection.

Everything is checked here, when it is typed in: what reaches the network code cannot break out of
a header, an address or a connection string. A secret shows as stars wherever it is printed or
turned into JSON, except with `WITH_SECRETS`, which only the encrypted column uses.
"""

from __future__ import annotations

import re
import secrets
from typing import Annotated, Any, Final, Literal

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    SecretStr,
    SerializationInfo,
    TypeAdapter,
    field_validator,
    model_validator,
)

from app.connections.http_client import host_of, parse_url, port_of
from app.connections.network import is_host, port_problem
from app.utils.plain_text import without_control_characters

MAX_TARGET = 200  # the size of the columns that hold it
MAX_RECIPIENTS = 10
MIN_SIGNING_SECRET = 16
WITH_SECRETS: Final = {"with_secrets": True}

_SLACK_URL = re.compile(r"https://hooks\.slack\.com/services/[A-Za-z0-9]+/[A-Za-z0-9]+/[A-Za-z0-9]+")
_MAILBOX = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}")
_HEADER_NAME = re.compile(r"[A-Za-z0-9!#$%&'*+.^_`|~-]+")
_VISIBLE = re.compile(r"[\x21-\x7e]+")
_VISIBLE_AND_SPACES = re.compile(r"[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?")
# They decide how a request is read, or are set by the client itself.
_FIXED_HEADERS = re.compile(
    r"accept(-encoding)?|connection|content-(encoding|length|type)|cookie|expect|host|keep-alive|proxy-.*|range|te"
    r"|trailer|transfer-encoding|upgrade|user-agent",
    re.IGNORECASE,
)


def _show_or_hide(value: SecretStr, info: SerializationInfo) -> str:
    return value.get_secret_value() if info.context is WITH_SECRETS else str(value)


Secret = Annotated[SecretStr, PlainSerializer(_show_or_hide, return_type=str, when_used="json")]


def _checked_secret(value: SecretStr, allowed: re.Pattern[str], message: str) -> SecretStr:
    text = value.get_secret_value().strip()  # copied from a page, often with a line break
    if not allowed.fullmatch(text):
        raise ValueError(message)
    return SecretStr(text)


def _host(value: str) -> str:
    """The name of a server as it is looked up: lower case, other alphabets in their ASCII form."""
    text = value.strip()
    try:
        host = host_of(httpx.URL(scheme="https", host=text)) if text.isprintable() else ""
    except (httpx.InvalidURL, UnicodeError, ValueError):
        host = ""
    if not is_host(host):
        raise ValueError("Type only the name of the server, such as data.example.com.")
    return host


def _port(value: int) -> int:
    """Said when the connection is saved, and not only by the step that would use it."""
    if problem := port_problem(value):
        raise ValueError(problem)
    return value


def _one_line(value: str, what: str) -> str:
    text = " ".join(without_control_characters(value).split())
    if not text:
        raise ValueError(f"Enter {what}.")
    return text


def _email_address(value: str) -> str:
    text = value.strip()
    mailbox, _, domain = text.rpartition("@")
    if not _MAILBOX.fullmatch(mailbox) or not is_host(domain) or "." not in domain or ":" in domain:
        raise ValueError("Enter a valid email address.")
    return text


def _with_port(host: str, port: int, usual: int) -> str:
    shown = f"[{host}]" if ":" in host else host
    return shown if port == usual else f"{shown}:{port}"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)


class Details(_Strict):
    kind: Literal["http", "postgresql", "slack", "webhook", "email"]

    @property
    def target(self) -> str:
        """Where it leads, in words that may be shown and stored. Never a secret."""
        raise NotImplementedError


class BearerLogin(_Strict):
    type: Literal["bearer"]
    token: Secret = Field(min_length=1, max_length=8000)

    @field_validator("token")
    @classmethod
    def _token(cls, value: SecretStr) -> SecretStr:
        return _checked_secret(value, _VISIBLE, "The token contains spaces or characters that a token cannot have.")


class BasicLogin(_Strict):
    type: Literal["basic"]
    user: str = Field(min_length=1, max_length=200)
    password: Secret = Field(max_length=1000)

    @field_validator("user")
    @classmethod
    def _user(cls, value: str) -> str:
        if ":" in value or not value.isprintable():
            raise ValueError("The user name contains a colon or invisible characters.")
        return value


class HeaderLogin(_Strict):
    type: Literal["header"]
    name: str = Field(min_length=1, max_length=100)
    value: Secret = Field(min_length=1, max_length=8000)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        if not _HEADER_NAME.fullmatch(value) or _FIXED_HEADERS.fullmatch(value):
            raise ValueError("This name cannot be used for a header. A common one is X-API-Key.")
        return value

    @field_validator("value")
    @classmethod
    def _value(cls, value: SecretStr) -> SecretStr:
        return _checked_secret(value, _VISIBLE_AND_SPACES, "The value contains characters that a header cannot have.")


class HttpDetails(Details):
    """A sign-in for files on one server. It is sent to exactly this server and only over https."""

    kind: Literal["http"]
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=443, ge=1, le=65535)
    login: BearerLogin | BasicLogin | HeaderLogin = Field(discriminator="type")

    _host = field_validator("host")(_host)
    _port = field_validator("port")(_port)

    @property
    def target(self) -> str:
        return _with_port(self.host, self.port, 443)[:MAX_TARGET]

    def belongs_to(self, url: httpx.URL) -> bool:
        return url.scheme == "https" and host_of(url) == self.host and port_of(url) == self.port


class PostgresDetails(Details):
    """A PostgreSQL database.

    `encrypted` is what most hosted databases can offer: their certificates are signed by an
    authority of their own, so nobody can read along, but the server cannot be proved to be the
    right one. `verified` proves that too, with the public authorities.
    """

    kind: Literal["postgresql"]
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=5432, ge=1, le=65535)
    database: str = Field(min_length=1, max_length=63)
    user: str = Field(min_length=1, max_length=200)
    password: Secret = Field(min_length=1, max_length=1000)
    tls: Literal["verified", "encrypted", "off"] = "encrypted"

    _host = field_validator("host")(_host)
    _port = field_validator("port")(_port)

    @field_validator("database", "user")
    @classmethod
    def _name(cls, value: str) -> str:
        if not value.isprintable():
            raise ValueError("The name contains invisible characters.")
        return value

    @field_validator("password")
    @classmethod
    def _password(cls, value: SecretStr) -> SecretStr:
        if "\0" in value.get_secret_value():
            raise ValueError("The password contains a character that a password cannot have.")
        return value

    @property
    def target(self) -> str:
        return f"{self.database} on {_with_port(self.host, self.port, 5432)}"[:MAX_TARGET]


class SlackDetails(Details):
    """An incoming webhook. Its address is the secret: who has it can post to the channel."""

    kind: Literal["slack"]
    url: Secret
    label: str = Field(min_length=1, max_length=80)

    @field_validator("url")
    @classmethod
    def _url(cls, value: SecretStr) -> SecretStr:
        message = "This is not the address of an incoming webhook. It starts with https://hooks.slack.com/services/."
        return _checked_secret(value, _SLACK_URL, message)

    @field_validator("label")
    @classmethod
    def _label(cls, value: str) -> str:
        return _one_line(value, "the name of the channel")

    @property
    def target(self) -> str:
        return f"{self.label} on Slack"


class WebhookDetails(Details):
    """An address of the user's own that takes messages. The path of such an address is often a
    secret itself, so only the host is ever shown."""

    kind: Literal["webhook"]
    url: Secret = Field(max_length=2000)
    signing_secret: Secret = Field(
        default_factory=lambda: SecretStr(f"whsec_{secrets.token_urlsafe(32)}"),
        min_length=MIN_SIGNING_SECRET,
        max_length=200,
        description="Made by the server when it is left out or empty.",
    )

    @model_validator(mode="before")
    @classmethod
    def _empty_is_left_out(cls, data: Any) -> Any:
        if isinstance(data, dict) and data.get("signing_secret", "") in ("", None):
            return {key: value for key, value in data.items() if key != "signing_secret"}
        return data

    @field_validator("url")
    @classmethod
    def _url(cls, value: SecretStr) -> SecretStr:
        url = parse_url(value.get_secret_value())
        if url.scheme != "https":
            raise ValueError("The address has to start with https://.")
        if problem := port_problem(port_of(url)):
            raise ValueError(problem)
        return SecretStr(str(url))

    @field_validator("signing_secret")
    @classmethod
    def _signing_secret(cls, value: SecretStr) -> SecretStr:
        return _checked_secret(value, _VISIBLE, "The signing secret contains spaces or special characters.")

    @property
    def target(self) -> str:
        url = httpx.URL(self.url.get_secret_value())
        return _with_port(host_of(url), port_of(url), 443)[:MAX_TARGET]


class EmailDetails(Details):
    """Email through Resend. The recipients belong to the connection, so no text can add one."""

    kind: Literal["email"]
    api_key: Secret = Field(min_length=1, max_length=200)
    sender: str = Field(max_length=320)
    recipients: tuple[str, ...] = Field(min_length=1, max_length=MAX_RECIPIENTS)

    @field_validator("api_key")
    @classmethod
    def _api_key(cls, value: SecretStr) -> SecretStr:
        return _checked_secret(value, _VISIBLE, "The API key contains spaces or special characters.")

    @field_validator("sender")
    @classmethod
    def _sender(cls, value: str) -> str:
        return _email_address(value)

    @field_validator("recipients")
    @classmethod
    def _recipients(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        addresses = {address.lower(): address for address in map(_email_address, value)}
        return tuple(addresses.values())

    @property
    def target(self) -> str:
        everybody = ", ".join(self.recipients)
        if len(everybody) <= MAX_TARGET:
            return everybody
        others = f" and {len(self.recipients) - 1} more" if len(self.recipients) > 1 else ""
        return self.recipients[0][: MAX_TARGET - len(others)] + others


AnyDetails = Annotated[
    HttpDetails | PostgresDetails | SlackDetails | WebhookDetails | EmailDetails, Field(discriminator="kind")
]
# The setting of the outermost type decides whether an error quotes what was typed.
ANY_DETAILS: TypeAdapter[AnyDetails] = TypeAdapter(AnyDetails, config=ConfigDict(hide_input_in_errors=True))

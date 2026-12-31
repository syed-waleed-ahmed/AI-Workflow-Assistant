"""What may be typed into a connection, what is shown of it, and how it is encrypted."""

from __future__ import annotations

import json
import traceback
import uuid

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError

from app.connections.details import ANY_DETAILS, MAX_TARGET
from app.connections.encryption import NoKeys, Unreadable, seal, seal_again, unseal
from tests.connection_examples import DETAILS, MARKER, TARGETS, details

KINDS = pytest.mark.parametrize("kind", list(DETAILS))


def parse(data: dict):
    return ANY_DETAILS.validate_python(data)


@KINDS
def test_the_target_is_shown_and_no_secret(kind):
    parsed = parse(DETAILS[kind])
    assert parsed.target == TARGETS[kind]
    for shown in (parsed.target, str(parsed), repr(parsed), parsed.model_dump_json(), str(parsed.model_dump())):
        assert MARKER not in shown


def test_ports_and_long_targets():
    assert parse(details("http", port=8443)).target == "files.example.com:8443"
    assert parse(details("postgresql", port=6543)).target == "shop on db.example.com:6543"
    assert parse(details("postgresql", host="2606:4700::1111", port=6543)).target == "shop on [2606:4700::1111]:6543"
    assert parse(details("webhook", url="https://a.example.com:8443/x")).target == "a.example.com:8443"
    many = [f"{'long' * 10}.{number}@example.com" for number in range(10)]
    target = parse(details("email", recipients=many)).target
    assert target == f"{many[0]} and 9 more"
    endless = f"{'a' * 60}@{'.'.join(['b' * 60] * 4)}.com"
    for example in (
        details("email", recipients=[endless, *many[:9]]),
        details("postgresql", host=".".join(["b" * 60] * 4)),
        details("http", host=".".join(["b" * 60] * 4)),
    ):
        assert len(parse(example).target) <= MAX_TARGET


@pytest.mark.parametrize(
    ("kind", "changes"),
    [
        ("http", {"host": "https://files.example.com"}),
        ("http", {"host": "files.example.com/data"}),
        ("http", {"host": "files.example.com:8443"}),
        ("http", {"host": "user@files.example.com"}),
        ("http", {"host": "files example.com"}),
        ("http", {"host": "fi%6ces.example.com"}),
        ("http", {"host": ""}),
        ("http", {"port": 0}),
        ("http", {"port": 70000}),
        ("http", {"port": 25}),
        ("postgresql", {"port": 22}),
        ("webhook", {"url": "https://hooks.example.com:25/in"}),
        ("http", {"login": {"type": "bearer", "token": f"{MARKER}\r\nX: 1"}}),
        ("http", {"login": {"type": "bearer", "token": f"{MARKER} two"}}),
        ("http", {"login": {"type": "bearer", "token": ""}}),
        ("http", {"login": {"type": "bearer", "token": " "}}),
        ("http", {"login": {"type": "basic", "user": "a:b", "password": MARKER}}),
        ("http", {"login": {"type": "header", "name": "X Key", "value": MARKER}}),
        ("http", {"login": {"type": "header", "name": "X-Key\r\nY", "value": MARKER}}),
        ("http", {"login": {"type": "header", "name": "Host", "value": MARKER}}),
        ("http", {"login": {"type": "header", "name": "transfer-encoding", "value": MARKER}}),
        ("http", {"login": {"type": "header", "name": "X-Key", "value": f"{MARKER}\n"[::-1] + "\n\0"}}),
        ("http", {"login": {"type": "header", "name": "X-Key", "value": f"{MARKER}é"}}),
        ("http", {"login": {"type": "other", "value": MARKER}}),
        ("http", {"more": 1}),
        ("postgresql", {"host": "/var/run/postgresql"}),
        ("postgresql", {"host": "db.example.com,127.0.0.1"}),
        ("postgresql", {"host": "db.example.com hostaddr=127.0.0.1"}),
        ("postgresql", {"database": "a\0b"}),
        ("postgresql", {"password": f"{MARKER}\0"}),
        ("postgresql", {"password": ""}),
        ("postgresql", {"tls": "prefer"}),
        ("slack", {"url": f"http://hooks.slack.com/services/T1/B1/{MARKER}"}),
        ("slack", {"url": f"https://hooks.slack.com.example.com/services/T1/B1/{MARKER}"}),
        ("slack", {"url": f"https://example.com/services/T1/B1/{MARKER}"}),
        ("slack", {"url": f"https://hooks.slack.com/workflows/T1/B1/{MARKER}"}),
        ("slack", {"url": f"https://hooks.slack.com/services/../../{MARKER}"}),
        ("slack", {"url": f"https://hooks.slack.com/services/T1/B1/{MARKER}?x=1"}),
        ("slack", {"url": f"https://hooks.slack.com@example.com/services/T1/B1/{MARKER}"}),
        ("slack", {"label": " \n "}),
        ("webhook", {"url": f"http://files.example.com/{MARKER}"}),
        ("webhook", {"url": f"https://user:{MARKER}@files.example.com/"}),
        ("webhook", {"url": f"files.example.com/{MARKER}"}),
        ("webhook", {"signing_secret": MARKER}),
        ("webhook", {"signing_secret": f"{MARKER} with spaces in it"}),
        ("email", {"api_key": f"{MARKER}\r\nX: 1"}),
        ("email", {"sender": "Reports <reports@example.com>"}),
        ("email", {"sender": "reports@example"}),
        ("email", {"sender": "reports@example.com\r\nBcc: x@example.com"}),
        ("email", {"recipients": []}),
        ("email", {"recipients": ["ann@example.com, bob@example.com"]}),
        ("email", {"recipients": [f"{number}@example.com" for number in range(11)]}),
    ],
)
def test_what_cannot_be_used_is_refused_without_quoting_it(kind, changes):
    example = details(kind, **changes)
    with pytest.raises(ValidationError) as caught:
        parse(example)
    assert MARKER not in str(caught.value)


def test_small_corrections():
    assert parse(details("http", host=" Files.Example.COM ")).host == "files.example.com"
    assert parse(details("http", host="münchen.example.com")).host == "xn--mnchen-3ya.example.com"
    slack = parse(details("slack", url=f" {DETAILS['slack']['url']}\n", label="  #sales\n team "))
    assert slack.url.get_secret_value() == DETAILS["slack"]["url"] and slack.label == "#sales team"
    twice = parse(details("email", recipients=["ann@example.com", "Ann@example.com ", "bob@example.com"]))
    assert len(twice.recipients) == 2


def test_a_signing_secret_is_made_when_there_is_none():
    without = {key: value for key, value in DETAILS["webhook"].items() if key != "signing_secret"}
    made = [parse(without), parse(without | {"signing_secret": ""}), parse(without | {"signing_secret": None})]
    secrets = {one.signing_secret.get_secret_value() for one in made}
    assert len(secrets) == 3 and all(len(secret) > 40 for secret in secrets)
    assert all("signing_secret" not in one.model_fields_set for one in made)
    assert "signing_secret" in parse(DETAILS["webhook"]).model_fields_set


# ---------------------------------------------------------------- encryption


@pytest.fixture
def keys(settings) -> list[str]:
    made = [Fernet.generate_key().decode() for _ in range(3)]
    settings.credentials_keys = made[0]
    return made


CONNECTION, OWNER = uuid.uuid4(), uuid.uuid4()


@KINDS
def test_details_survive_being_stored(keys, kind):
    parsed = parse(DETAILS[kind])
    sealed = seal(parsed, CONNECTION, OWNER)
    assert MARKER not in sealed and "example" not in sealed
    assert unseal(sealed, CONNECTION, OWNER) == parsed
    assert seal(parsed, CONNECTION, OWNER) != sealed  # equal details cannot be recognised


def test_details_belong_to_one_connection_and_one_owner(keys):
    sealed = seal(parse(DETAILS["slack"]), CONNECTION, OWNER)
    for connection, owner in ((uuid.uuid4(), OWNER), (CONNECTION, uuid.uuid4()), (OWNER, CONNECTION)):
        with pytest.raises(Unreadable):
            unseal(sealed, connection, owner)


def test_keys_can_be_changed_step_by_step(keys, settings):
    old, new, other = keys
    parsed = parse(DETAILS["slack"])
    sealed = seal(parsed, CONNECTION, OWNER)
    settings.credentials_keys = f" {new} , {old},"
    assert unseal(sealed, CONNECTION, OWNER) == parsed
    renewed = seal_again(sealed)
    settings.credentials_keys = new
    assert unseal(renewed, CONNECTION, OWNER) == parsed
    with pytest.raises(Unreadable):
        unseal(sealed, CONNECTION, OWNER)
    settings.credentials_keys = other
    for read in (lambda: unseal(renewed, CONNECTION, OWNER), lambda: seal_again(renewed)):
        with pytest.raises(Unreadable):
            read()


def test_damaged_or_foreign_text(keys):
    sealed = seal(parse(DETAILS["slack"]), CONNECTION, OWNER)
    content = {"connection": str(CONNECTION), "owner": str(OWNER), "details": {"kind": "slack", "url": MARKER}}
    old_form = Fernet(keys[0]).encrypt(json.dumps(content).encode()).decode()
    # Another character than the one that is there: a random one is an "A" once in 64 times.
    changed = sealed[:20] + ("B" if sealed[20] == "A" else "A") + sealed[21:]
    for text in (sealed[:-2], changed, "", "plain text", "ü", old_form):
        with pytest.raises(Unreadable) as caught:
            unseal(text, CONNECTION, OWNER)
        assert MARKER not in "".join(traceback.format_exception(caught.value))


@pytest.mark.parametrize("value", ["", " , ", "not-a-key", "c2hvcnQ="])
def test_missing_and_wrong_keys(settings, caplog, value):
    settings.credentials_keys = value
    with pytest.raises(NoKeys) as caught:
        seal(parse(DETAILS["slack"]), CONNECTION, OWNER)
    if value.strip(" ,"):
        assert value not in str(caught.value) and value not in caplog.text and "CREDENTIALS_KEYS" in caplog.text

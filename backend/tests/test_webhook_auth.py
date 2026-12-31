"""Tokens of webhook addresses, and the signature that a request has to carry."""

from __future__ import annotations

import hashlib
import hmac
import json
import random
import re
import string
import time

import pytest

from app.connections import delivery
from app.connections.base import Message
from app.connections.details import ANY_DETAILS
from app.utils.webhook_signature import SIGNATURE_HEADER, TIMESTAMP_HEADER, sign
from app.workflows import webhook_auth
from app.workflows.webhook_auth import TOLERANCE_SECONDS, check, named_key, replay_key, token_hash
from tests.local_servers import Internet, answer

SECRET = "whsec_test-secret"
BODY = b'{"event": "stock.updated", "rows": 12}'
NOW = 1_800_000_000
SENT = str(NOW)
REASONS = {"missing", "malformed", "expired", "wrong"}


def code(secret: str = SECRET, timestamp: str = SENT, body: bytes = BODY) -> str:
    """The HMAC as a sender computes it, without the module under test."""
    return hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()


def signature(secret: str = SECRET, timestamp: str = SENT, body: bytes = BODY) -> str:
    return "sha256=" + code(secret, timestamp, body)


def test_a_signature_is_what_a_sender_computes_with_hmac_and_sha256():
    assert code(body=b"") == hmac.new(SECRET.encode(), b"1800000000.", hashlib.sha256).hexdigest()
    assert sign(SECRET, SENT, BODY) == "sha256=" + code()
    assert re.fullmatch(r"sha256=[0-9a-f]{64}", sign(SECRET, SENT, b""))
    assert (TIMESTAMP_HEADER, SIGNATURE_HEADER) == ("X-Workflow-Timestamp", "X-Workflow-Signature")


def test_the_right_signature_is_accepted():
    assert check(SENT, signature(), SECRET, BODY, now=NOW) is None
    assert check(SENT, signature(body=b""), SECRET, b"", now=NOW + 0.4) is None
    binary = bytes(range(256))
    assert check(SENT, signature(body=binary), SECRET, binary, now=NOW) is None


def test_anything_that_was_not_signed_with_this_secret_for_this_body_at_this_time_is_wrong():
    assert check(SENT, signature(), "whsec_another-secret", BODY, now=NOW) == "wrong"
    assert check(SENT, signature(), SECRET, BODY + b" ", now=NOW) == "wrong"
    assert check(SENT, signature(), SECRET, BODY.replace(b"12", b"13"), now=NOW) == "wrong"
    assert check(str(NOW + 1), signature(), SECRET, BODY, now=NOW) == "wrong"
    assert check(SENT, "sha256=" + "0" * 64, SECRET, BODY, now=NOW) == "wrong"
    # A body that is the same text in another encoding is another body.
    assert check(SENT, signature(body="é".encode()), SECRET, "é".encode("latin-1"), now=NOW) == "wrong"


def test_each_reason():
    assert check(None, None, SECRET, BODY, now=NOW) == "missing"
    assert check(None, signature(), SECRET, BODY, now=NOW) == "missing"
    assert check(SENT, None, SECRET, BODY, now=NOW) == "missing"
    assert check("", signature(), SECRET, BODY, now=NOW) == "missing"
    assert check(SENT, "  ", SECRET, BODY, now=NOW) == "missing"
    assert check(SENT, code(), SECRET, BODY, now=NOW) == "malformed"
    assert check("soon", signature(), SECRET, BODY, now=NOW) == "malformed"
    assert check(SENT, signature(), SECRET + "x", BODY, now=NOW) == "wrong"
    assert check(SENT, signature(), SECRET, BODY, now=NOW + 3600) == "expired"


def test_both_edges_of_the_tolerance():
    assert TOLERANCE_SECONDS == 300
    assert check(SENT, signature(), SECRET, BODY, now=NOW + 300) is None
    assert check(SENT, signature(), SECRET, BODY, now=NOW + 300.001) == "expired"
    # The clock of the sender may also be ahead.
    assert check(SENT, signature(), SECRET, BODY, now=NOW - 300) is None
    assert check(SENT, signature(), SECRET, BODY, now=NOW - 301) == "expired"
    assert check(SENT, signature(), SECRET, BODY, now=float("nan")) == "expired"
    assert check(SENT, signature(), SECRET, BODY, now=float("inf")) == "expired"


def test_a_wrong_signature_is_called_wrong_however_old_it_claims_to_be():
    """Asked in the other order, the answer would tell a stranger which timestamps this server takes."""
    for timestamp in ("0", str(NOW - 301), SENT, str(NOW + 301), "999999999999"):
        assert check(timestamp, "sha256=" + "a" * 64, SECRET, BODY, now=NOW) == "wrong"
        assert check(timestamp, signature("whsec_guess", timestamp), SECRET, BODY, now=NOW) == "wrong"


def test_the_headers_may_be_written_in_several_ways():
    spellings = [
        (SENT, "sha256=" + code().upper()),
        (f"  {SENT}\t", signature()),
        (SENT, f" \t{signature()}  "),
        (f" {SENT} ", f"sha256={code().upper()} "),
    ]
    for timestamp, written in spellings:
        assert check(timestamp, written, SECRET, BODY, now=NOW) is None, (timestamp, written)
        # One request, one key: another spelling of a recorded request is still a repeat.
        assert replay_key(timestamp, written) == replay_key(SENT, signature()), (timestamp, written)


def test_the_timestamp_is_signed_as_it_is_written():
    """What the receiver of a webhook message is told to do: the header itself goes into the HMAC."""
    padded = "00" + SENT
    assert check(padded, signature(timestamp=padded), SECRET, BODY, now=NOW) is None
    # So a request that was recorded cannot be sent again with its time written in another way.
    assert check(padded, signature(), SECRET, BODY, now=NOW) == "wrong"
    assert check(SENT, signature(timestamp=padded), SECRET, BODY, now=NOW) == "wrong"


@pytest.mark.parametrize(
    "timestamp",
    [
        "soon",
        f"-{NOW}",
        f"+{NOW}",
        f"{NOW}.0",
        "1e9",
        "0x6b49d200",
        f"{NOW}\n",
        f"{NOW} {NOW}",
        f"{NOW},{NOW}",
        f"t={NOW}",
        "١٨٠٠٠٠٠٠٠٠",  # digits, but not the ten of ASCII
        "1" * 13,
        "2027-01-15T08:00:00Z",
        SENT + " " * 200,
    ],
)
def test_a_timestamp_that_is_no_plain_number_of_seconds_is_malformed(timestamp):
    assert check(timestamp, signature(), SECRET, BODY, now=NOW) == "malformed"
    assert check(timestamp, signature(timestamp=timestamp), SECRET, BODY, now=NOW) == "malformed"


@pytest.mark.parametrize(
    "written",
    [
        code(),
        f"sha256={code()[:63]}",
        f"sha256={code()}0",
        f"sha256={'g' * 64}",
        "sha256=",
        f"SHA256={code()}",
        f"sha256 = {code()}",
        f"sha256:{code()}",
        f"sha256={code()}\n",
        f"sha1={code()[:40]}",
        f"sha256={code()}, sha256={code()}",
        f"sha256={code()},sha256={code()}",
        f"t={NOW},v1={code()}",
        f"sha256={'ａ' * 64}",  # letters of a hex number, but not the ones of ASCII
        signature() + " " * 200,
        "s" * 201,
        "=",
    ],
)
def test_a_signature_of_another_form_is_malformed(written):
    assert check(SENT, written, SECRET, BODY, now=NOW) == "malformed"


def test_the_longest_header_that_is_read_has_200_characters():
    padded = signature() + " " * (200 - len(signature()))
    assert len(padded) == 200 and check(SENT, padded, SECRET, BODY, now=NOW) is None
    assert check(SENT, padded + " ", SECRET, BODY, now=NOW) == "malformed"
    assert check(SENT + " " * 190, signature(), SECRET, BODY, now=NOW) is None
    assert check(SENT + " " * 191, signature(), SECRET, BODY, now=NOW) == "malformed"


def test_no_header_makes_the_check_raise():
    """2,000 pairs of headers made of what a signature is made of, and of what it must not contain."""
    rng = random.Random(20261230)
    pieces = [
        "sha256=",
        "sha256",
        "=",
        ",",
        " ",
        "\t",
        SENT,
        code(),
        code().upper(),
        "0",
        "f" * 64,
        "-",
        "\0",
        "é",
        "\ud800",
    ]
    alphabet = string.printable + "éß€\u202e\ud83d"
    times = [SENT, "0", "999999999999", f" {SENT}\t", f"00{SENT}"]
    signatures = [signature(), f"sha256={code().upper()}", f"\t{signature()} ", f"sha256={'f' * 64}"]

    def header(of_the_right_form: list[str]) -> str | None:
        kind = rng.random()
        if kind < 0.05:
            return None
        if kind < 0.35:
            return rng.choice(of_the_right_form)
        if kind < 0.7:
            return "".join(rng.choice(pieces) for _ in range(rng.randint(0, 6)))
        return "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 260)))

    reasons = set()
    for _ in range(2000):
        timestamp, written = header(times), header(signatures)
        # Some pairs are a signature that is right, but only for the secret that made the code.
        reason = check(timestamp, written, "whsec_another-secret", BODY, now=NOW)
        assert reason in REASONS, repr((timestamp, written))
        assert len(replay_key(timestamp or "", written or "")) == 64
        reasons.add(reason)
    assert reasons == {"missing", "malformed", "wrong"}, "many pairs get as far as the comparison of the code"


def test_what_a_webhook_delivery_sends_passes_the_check_of_a_webhook_trigger():
    """One scheme in both directions, so that a "Deliver: webhook" step can start another workflow."""
    connection = ANY_DETAILS.validate_python(
        {"kind": "webhook", "url": "https://files.example.com/hook", "signing_secret": SECRET}
    )
    message = Message(id="d-1", subject="Weekly sales", text="Revenue: 10 €", workflow="Sales", run_id="r-1")
    internet = Internet()
    try:
        server = internet.add("files.example.com", answer(204))
        delivery.send(connection, message, network=internet.network, seconds=5.0)
        head, _, body = server.requests[0].partition(b"\r\n\r\n")
    finally:
        internet.close()
    lines = head.decode().split("\r\n")[1:]
    headers = {name.lower(): value for name, value in (line.split(": ", 1) for line in lines)}
    timestamp, written = headers[TIMESTAMP_HEADER.lower()], headers[SIGNATURE_HEADER.lower()]
    now = time.time()

    assert json.loads(body)["id"] == headers["idempotency-key"] == "d-1"
    assert check(timestamp, written, SECRET, body, now=now) is None
    assert check(timestamp, written, "whsec_another-secret", body, now=now) == "wrong"
    assert check(timestamp, written, SECRET, body.replace(b"10", b"99"), now=now) == "wrong"
    assert check(timestamp, written, SECRET, body + b" ", now=now) == "wrong"
    assert check(timestamp, written, SECRET, body, now=now + TOLERANCE_SECONDS + 5) == "expired"
    # The two cannot come to differ: what signs a message is what a request is checked with.
    assert delivery.sign is webhook_auth.sign is sign


def test_tokens_and_secrets_are_long_random_and_fit_into_an_address():
    tokens = {webhook_auth.new_token() for _ in range(200)}
    assert len(tokens) == 200
    # 32 random bytes are 43 characters of the alphabet that needs no escaping in an address.
    assert all(re.fullmatch(r"[A-Za-z0-9_-]{43}", token) for token in tokens)
    made = {webhook_auth.new_signing_secret() for _ in range(200)}
    assert len(made) == 200
    assert all(re.fullmatch(r"whsec_[A-Za-z0-9_-]{43}", secret) for secret in made)


def test_hashes_are_stable_and_differ_for_different_input():
    assert token_hash("abc") == hashlib.sha256(b"abc").hexdigest()
    assert token_hash("abc") == token_hash("abc") != token_hash("abd")
    assert len(token_hash(webhook_auth.new_token())) == 64
    assert token_hash("\ud800") != token_hash("\ud801")  # half a character does not make it fail
    first, later = replay_key(SENT, signature()), str(NOW + 1)
    assert first == hashlib.sha256(f"{SENT}.sha256={code()}".encode()).hexdigest()
    assert first == replay_key(SENT, signature()) != replay_key(later, signature(timestamp=later))
    assert replay_key(later, signature(timestamp=later)) != replay_key(later, signature(timestamp=later, body=b"other"))
    assert len(replay_key("\ud800", "no signature")) == 64


def test_a_name_counts_for_its_address_and_apart_for_signed_and_unsigned_requests():
    here, there = token_hash("one address"), token_hash("another address")
    name = named_key("order-17", address=here, signed=True)
    assert name == hashlib.sha256(f"signed name at {here}:order-17".encode()).hexdigest()
    assert name == named_key("order-17", address=here, signed=True) != named_key("order-18", address=here, signed=True)
    assert name != named_key("Order-17", address=here, signed=True)  # an Idempotency-Key is taken as it is
    open_name = named_key("order-17", address=here, signed=False)
    assert len({name, open_name, named_key("order-17", address=there, signed=True)}) == 3
    # No name of a request without a signature is the name of a signed one, however it is made up.
    assert named_key(f"signed name at {here}:order-17", address=here, signed=False) != name
    # Nor is any name the key of a signature.
    as_signed = f"{SENT}.{signature()}"
    assert replay_key(SENT, signature()) not in {
        named_key(as_signed, address=here, signed=flag) for flag in (True, False)
    }
    assert len(named_key("x" * 5000 + "\ud800", address=here, signed=False)) == 64  # any length, any character

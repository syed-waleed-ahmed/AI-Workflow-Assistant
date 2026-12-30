"""Tokens of webhook addresses, and the signature that a request has to carry."""

from __future__ import annotations

import hashlib
import hmac
import random
import re
import string

import pytest

from app.workflows import webhook_auth
from app.workflows.webhook_auth import TOLERANCE_SECONDS, check, replay_key, sign, token_hash

SECRET = "whsec_test-secret"
BODY = b'{"event": "stock.updated", "rows": 12}'
NOW = 1_800_000_000
REASONS = {"missing", "malformed", "expired", "wrong"}


def code(secret: str = SECRET, timestamp: int = NOW, body: bytes = BODY) -> str:
    """The HMAC as a sender computes it, without the module under test."""
    return hmac.new(secret.encode(), str(timestamp).encode() + b"." + body, hashlib.sha256).hexdigest()


def test_a_signature_is_what_a_sender_computes_with_hmac_and_sha256():
    assert code(body=b"") == hmac.new(SECRET.encode(), b"1800000000.", hashlib.sha256).hexdigest()
    assert sign(SECRET, NOW, BODY) == f"t=1800000000,v1={code()}"
    assert re.fullmatch(r"t=1800000000,v1=[0-9a-f]{64}", sign(SECRET, NOW, b""))


def test_the_right_signature_is_accepted():
    assert check(sign(SECRET, NOW, BODY), SECRET, BODY, now=NOW) is None
    assert check(sign(SECRET, NOW, b""), SECRET, b"", now=NOW + 0.4) is None
    binary = bytes(range(256))
    assert check(sign(SECRET, NOW, binary), SECRET, binary, now=NOW) is None


def test_anything_that_was_not_signed_with_this_secret_for_this_body_at_this_time_is_wrong():
    header = sign(SECRET, NOW, BODY)
    assert check(header, "whsec_another-secret", BODY, now=NOW) == "wrong"
    assert check(header, SECRET, BODY + b" ", now=NOW) == "wrong"
    assert check(header, SECRET, BODY.replace(b"12", b"13"), now=NOW) == "wrong"
    assert check(header.replace(f"t={NOW}", f"t={NOW + 1}"), SECRET, BODY, now=NOW) == "wrong"
    assert check(f"t={NOW},v1={'0' * 64}", SECRET, BODY, now=NOW) == "wrong"
    # A body that is the same text in another encoding is another body.
    assert check(sign(SECRET, NOW, "é".encode()), SECRET, "é".encode("latin-1"), now=NOW) == "wrong"


def test_each_reason():
    header = sign(SECRET, NOW, BODY)
    assert check(None, SECRET, BODY, now=NOW) == "missing"
    assert check("", SECRET, BODY, now=NOW) == "missing"
    assert check("  ", SECRET, BODY, now=NOW) == "missing"
    assert check("sha256=" + code(), SECRET, BODY, now=NOW) == "malformed"
    assert check(header, SECRET + "x", BODY, now=NOW) == "wrong"
    assert check(header, SECRET, BODY, now=NOW + 3600) == "expired"


def test_both_edges_of_the_tolerance():
    header = sign(SECRET, NOW, BODY)
    assert TOLERANCE_SECONDS == 300
    assert check(header, SECRET, BODY, now=NOW + 300) is None
    assert check(header, SECRET, BODY, now=NOW + 300.001) == "expired"
    # The clock of the sender may also be ahead.
    assert check(header, SECRET, BODY, now=NOW - 300) is None
    assert check(header, SECRET, BODY, now=NOW - 301) == "expired"
    assert check(header, SECRET, BODY, now=float("nan")) == "expired"
    assert check(header, SECRET, BODY, now=float("inf")) == "expired"


def test_a_wrong_signature_is_called_wrong_however_old_it_claims_to_be():
    """Asked in the other order, the answer would tell a stranger which timestamps this server takes."""
    for timestamp in (0, NOW - 301, NOW, NOW + 301, 999_999_999_999):
        assert check(f"t={timestamp},v1={'a' * 64}", SECRET, BODY, now=NOW) == "wrong"
        assert check(sign("whsec_guess", timestamp, BODY), SECRET, BODY, now=NOW) == "wrong"


def test_the_header_may_be_written_in_several_ways():
    plain = sign(SECRET, NOW, BODY)
    spellings = [
        f"v1={code()},t={NOW}",
        f"t={NOW}, v1={code()}",
        f"  t={NOW} ,\tv1={code()}  ",
        f"t={NOW},v1={code().upper()}",
        f"t=00{NOW},v1={code()}",
    ]
    for header in spellings:
        assert check(header, SECRET, BODY, now=NOW) is None, header
        # One request, one key: another spelling of a recorded request is still a repeat.
        assert replay_key(header) == replay_key(plain), header


@pytest.mark.parametrize(
    "header",
    [
        f"t={NOW}",
        f"v1={code()}",
        f"t={NOW},t={NOW},v1={code()}",
        f"t={NOW},v1={code()},v1={code()}",
        f"t={NOW},v1={code()},v0={code()}",
        f"t={NOW},v1={code()},",
        f"t={NOW};v1={code()}",
        f"t={NOW} v1={code()}",
        f"T={NOW},v1={code()}",
        f"t={NOW},V1={code()}",
        f"t = {NOW},v1={code()}",
        f"t=,v1={code()}",
        f"t=-{NOW},v1={code()}",
        f"t=+{NOW},v1={code()}",
        f"t={NOW}.0,v1={code()}",
        f"t=1e9,v1={code()}",
        f"t=0x6b49d200,v1={code()}",
        f"t={NOW}\n,v1={code()}",
        f"t=١٨٠٠٠٠٠٠٠٠,v1={code()}",  # digits, but not the ten of ASCII
        f"t={'1' * 13},v1={code()}",
        f"t={NOW},v1={code()[:63]}",
        f"t={NOW},v1={code()}0",
        f"t={NOW},v1={'g' * 64}",
        f"t={NOW},v1=",
        f"t={NOW},v1={code()}" + " " * 200,
        "t" * 201,
        ",",
        "=",
        "t=1,v1=1,,",
    ],
)
def test_everything_else_is_malformed(header):
    assert check(header, SECRET, BODY, now=NOW) == "malformed"


def test_the_longest_header_that_is_read_has_200_characters():
    header = sign(SECRET, NOW, BODY)
    padded = header + " " * (200 - len(header))
    assert len(padded) == 200 and check(padded, SECRET, BODY, now=NOW) is None
    assert check(padded + " ", SECRET, BODY, now=NOW) == "malformed"


def test_no_header_makes_the_check_raise():
    """2,000 headers made of what a signature is made of, and of what it must not contain."""
    rng = random.Random(20261230)
    pieces = [
        "t=",
        "v1=",
        ",",
        "=",
        " ",
        "\t",
        str(NOW),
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
    for _ in range(2000):
        if rng.random() < 0.5:
            header = "".join(rng.choice(pieces) for _ in range(rng.randint(0, 8)))
        else:
            header = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 260)))
        # The pieces can make up a signature that is right, but only for the secret that made the code.
        assert check(header, "whsec_another-secret", BODY, now=NOW) in REASONS, repr(header)
        assert len(replay_key(header)) == 64
    assert check(sign("\ud800", NOW, BODY), "\ud800", BODY, now=NOW) is None  # nor does a secret that is no text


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
    assert replay_key("order-17") == hashlib.sha256(b"order-17").hexdigest()
    assert replay_key("order-17") == replay_key("order-17") != replay_key("order-18")
    assert replay_key("Order-17") != replay_key("order-17")  # an Idempotency-Key is taken as it is
    first, later = sign(SECRET, NOW, BODY), sign(SECRET, NOW + 1, BODY)
    assert replay_key(first) == hashlib.sha256(first.encode()).hexdigest()
    assert replay_key(first) != replay_key(later) != replay_key(sign(SECRET, NOW + 1, b"other"))
    assert replay_key("x" * 5000) == hashlib.sha256(b"x" * 5000).hexdigest()

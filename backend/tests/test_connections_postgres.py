"""Queries to a user's PostgreSQL database.

The signing in and the limits are tested against a scripted server that speaks just enough of the
protocol, so they run everywhere. The queries themselves need a real one: they run when
TEST_DATABASE_URL leads to PostgreSQL, as it does in CI.
"""

from __future__ import annotations

import os
import socket
import ssl
import struct
import threading
import time
import traceback
import tracemalloc
from collections.abc import Callable, Iterator
from contextlib import suppress

import pandas as pd
import psycopg
import pyarrow as pa
import pytest
from sqlalchemy.engine import make_url

from app.connections import postgres_source
from app.connections.checks import check
from app.connections.details import ANY_DETAILS, PostgresDetails
from app.connections.network import Deadline
from app.connections.postgres_source import _column, _parts, run_query
from app.connections.relay import Relay
from app.workflows.errors import StepError, TransientError
from tests.connection_examples import MARKER, details
from tests.local_servers import Internet, certificate

LIMITS = {"max_rows": 1000, "max_columns": 20, "max_cells": 5000}


@pytest.fixture
def internet() -> Iterator[Internet]:
    world = Internet()
    yield world
    world.close()


def database(**changes) -> PostgresDetails:
    return ANY_DETAILS.validate_python(details("postgresql", **changes))


# ---------------------------------------------------------------- types


def column(oid: int, *values: str | None) -> pd.Series:
    return _column([pa.array(values[:2], type=pa.string()), pa.array(values[2:], type=pa.string())], oid)


@pytest.mark.parametrize(
    ("oid", "values", "dtype", "expected"),
    [
        (23, ("1", "2", "-3"), "int64", [1, 2, -3]),
        (20, ("1", None, "3"), "float64", [1, None, 3]),
        (20, ("9007199254740993", "2", "3"), "int64", [9007199254740993, 2, 3]),
        (20, ("9007199254740993", None, "3"), "str", ["9007199254740993", None, "3"]),
        (1700, ("1.50", "2", "3"), "float64", [1.5, 2, 3]),
        (1700, ("1.00", "2", "3"), "int64", [1, 2, 3]),
        (701, ("NaN", "Infinity", "2.5"), "float64", [None, None, 2.5]),
        (16, ("t", "f", "t"), "bool", [True, False, True]),
        (16, ("t", None, "f"), "object", [True, None, False]),
        (25, ("a", "", None), "str", ["a", None, None]),
        (25, ("1", "2", "3"), "str", ["1", "2", "3"]),
        (1082, ("2024-02-03", "infinity", None), "datetime64[us]", [pd.Timestamp("2024-02-03"), None, None]),
        (1082, ("2024-02-03", "0044-03-15 BC", None), "str", ["2024-02-03", "0044-03-15 BC", None]),
        (1184, ("2024-02-03 10:00:00+00", None), "datetime64[us]", [pd.Timestamp("2024-02-03 10:00"), None]),
        (3802, ('{"a": 1}', "[1]"), "str", ['{"a": 1}', "[1]"]),
    ],
)
def test_the_types_are_those_of_an_upload(oid, values, dtype, expected):
    found = column(oid, *values)
    assert str(found.dtype) == dtype
    assert [None if pd.isna(value) else value for value in found] == expected


@pytest.mark.parametrize(
    ("oid", "dtype"), [(23, "int64"), (1700, "int64"), (16, "bool"), (25, "str"), (1082, "datetime64[us]")]
)
def test_an_empty_result_has_types_too(oid, dtype):
    assert str(_column([], oid).dtype) == dtype


class Cursor:
    """Gives rows of a fixed size and keeps how many were asked for."""

    def __init__(self, relay: Relay, rows: int, size: int) -> None:
        self.asked: list[int] = []
        self._relay, self._rows, self._size = relay, rows, size

    def fetchmany(self, count: int) -> list[tuple[str, str]]:
        self.asked.append(count)
        count = min(count, self._rows)
        self._rows -= count
        self._relay.received += count * self._size
        return [("x", "y")] * count


@pytest.mark.parametrize(("size", "later"), [(20, 50_000), (10_000, 104), (5_000_000, 1)])
def test_large_rows_are_fetched_in_smaller_parts(size, later):
    ours, theirs = socket.socketpair()
    with ours, theirs:
        relay = Relay(ours, None, max_bytes=1, max_part=1)
        cursor = Cursor(relay, 10 + 2 * later, size)
        assert sum(len(part[0]) for part in _parts(cursor, relay, 2)) == 10 + 2 * later
        assert cursor.asked == [10, later, later, later]
        relay._entrance.close()


# ---------------------------------------------------------------- the relay


def through_relay(talk: Callable[[socket.socket], None], *, seconds: float = 5.0, limit: int = 100_000):
    """A client socket whose other end is `talk`, with a relay in between."""
    server = socket.create_server(("127.0.0.1", 0))

    def serve() -> None:
        with server:
            far, _ = server.accept()
        with far, suppress(OSError):
            talk(far)

    threading.Thread(target=serve, daemon=True).start()
    ours = socket.create_connection(server.getsockname())
    return Relay(ours, Deadline(seconds), max_bytes=limit, max_part=limit // 2)


def read_all(client: socket.socket) -> bytes:
    data = b""
    with suppress(ConnectionError):
        while piece := client.recv(65536):
            data += piece
    return data


def test_the_relay_passes_both_directions_on():
    def echo(far: socket.socket) -> None:
        while piece := far.recv(1000):
            far.sendall(piece.upper())

    with through_relay(echo) as relay, socket.create_connection(("127.0.0.1", relay.port)) as client:
        client.sendall(b"hello")
        assert client.recv(100) == b"HELLO"
        with pytest.raises(OSError):  # open for one connection only
            socket.create_connection(("127.0.0.1", relay.port), timeout=3).recv(1)
    assert relay.problem is None and relay.received == 5


def test_the_relay_cuts_what_is_too_much_or_takes_too_long():
    def flood(far: socket.socket) -> None:
        while True:
            far.sendall(b"x" * 10_000)

    def parts(far: socket.socket) -> None:
        for _ in range(3):
            far.sendall(b"x" * 40_000)
            far.recv(1)

    with through_relay(flood) as relay, socket.create_connection(("127.0.0.1", relay.port)) as client:
        assert len(read_all(client)) <= 50_000  # one part
    assert relay.problem == "size"

    with through_relay(parts) as relay, socket.create_connection(("127.0.0.1", relay.port)) as client:
        for _ in range(2):
            relay.next_part()
            left = 40_000
            while left:
                left -= len(client.recv(left))
            client.sendall(b"!")
        relay.next_part()
        read_all(client)  # 120,000 in all, which is above the total
    assert relay.problem == "size"

    started = time.monotonic()
    with (
        through_relay(lambda far: time.sleep(3), seconds=0.3) as relay,
        socket.create_connection(("127.0.0.1", relay.port)) as client,
    ):
        assert read_all(client) == b""
    assert relay.problem == "time" and time.monotonic() - started < 2


# ---------------------------------------------------------------- signing in to a scripted server


def pg_message(kind: bytes, body: bytes) -> bytes:
    return kind + struct.pack("!i", len(body) + 4) + body


def fatal(code: str, text: str) -> bytes:
    fields = b"".join(name + value.encode() + b"\0" for name, value in ((b"S", "FATAL"), (b"C", code), (b"M", text)))
    return pg_message(b"E", fields + b"\0")


CLEARTEXT = pg_message(b"R", struct.pack("!i", 3))
READY = pg_message(b"R", struct.pack("!i", 0)) + pg_message(b"Z", b"I")


class PgServer:
    """Answers the wish for encryption, and then the sign-in with one fixed message."""

    def __init__(self, reply: bytes, *, encrypted: bool = True, then: bytes = b"") -> None:
        self.reply, self.encrypted, self.then = reply, encrypted, then
        self.received = b""

    def __call__(self, client: socket.socket) -> None:
        if self._wants_encryption(client):
            if not self.encrypted:
                client.sendall(b"N")
                return
            client.sendall(b"S")
            client = certificate()[0].wrap_socket(client, server_side=True)
        with client:
            self.received += client.recv(4096)
            client.sendall(self.reply)
            while self.then:
                client.sendall(self.then)
            self.received += client.recv(4096)  # a password, or nothing when the client hangs up

    @staticmethod
    def _wants_encryption(client: socket.socket) -> bool:
        first = client.recv(8, socket.MSG_PEEK)
        if first[4:8] != struct.pack("!i", 80877103):
            return False
        client.recv(8)
        return True


def sign_in(internet: Internet, server: PgServer, host: str = "db.example.com", **changes) -> BaseException:
    internet.add(host, server, tls=False)
    with pytest.raises((StepError, TransientError)) as caught:
        run_query(database(host=host, **changes), "SELECT 1", **LIMITS, network=internet.network, seconds=5)
    text = "".join(traceback.format_exception(caught.value))
    assert MARKER not in text and "127.0.0.1" not in str(caught.value)
    return caught.value


def test_a_wrong_password(internet):
    error = sign_in(internet, PgServer(fatal("28P01", f'password authentication failed for "x" {MARKER}-password')))
    assert isinstance(error, StepError)
    assert str(error) == ("'shop on db.example.com' refused the sign-in: password authentication failed for \"x\" ***")


def test_a_server_that_is_full_or_starting(internet):
    for code, text in (("53300", "sorry, too many clients already"), ("57P03", "the database system is starting up")):
        assert isinstance(sign_in(internet, PgServer(fatal(code, text))), TransientError)


def test_encryption_is_not_given_up(internet):
    server = PgServer(READY, encrypted=False)
    error = sign_in(internet, server)
    assert isinstance(error, StepError) and "no encrypted connection" in str(error)
    assert server.received == b""


def test_a_readable_password_needs_a_checked_certificate(internet):
    """Somebody in the middle can offer any certificate, and then ask for the password itself."""
    for changes in ({}, {"tls": "off"}):
        server = PgServer(CLEARTEXT, encrypted="tls" not in changes)
        error = sign_in(internet, server, **changes)
        assert isinstance(error, StepError) and "readable form" in str(error)
        assert MARKER.encode() not in server.received


def test_a_verified_connection_checks_the_certificate(internet, monkeypatch, tmp_path):
    server = PgServer(CLEARTEXT)
    error = sign_in(internet, server, tls="verified")  # not signed by a public authority
    assert isinstance(error, StepError) and "cannot be verified" in str(error)
    assert server.received == b""

    trusted = tmp_path / "trusted.pem"
    trusted.write_text(_pem())
    monkeypatch.setattr(postgres_source.certifi, "where", lambda: str(trusted))
    error = sign_in(internet, PgServer(CLEARTEXT), host="wrong.example.com", tls="verified")
    assert "cannot be verified" in str(error)
    server = PgServer(CLEARTEXT)
    sign_in(internet, server, tls="verified")
    assert f"{MARKER}-password".encode() in server.received


def _pem() -> str:
    (trusted,) = certificate()[1].get_ca_certs(binary_form=True)
    return ssl.DER_cert_to_PEM_cert(trusted)


def test_a_server_that_only_claims_to_be_postgresql(internet, monkeypatch):
    """It could send more than there is memory for, in one message."""
    monkeypatch.setattr(postgres_source, "MAX_PART_BYTES", 1_000_000)
    huge = b"D" + struct.pack("!i", 1_000_000_000)
    server = PgServer(READY + huge, then=b"x" * 65536)
    started = time.monotonic()
    error = sign_in(internet, server)
    assert isinstance(error, StepError) and "too large to be read" in str(error)
    assert time.monotonic() - started < 4


def test_trying_a_database_out_lets_little_through(internet, monkeypatch):
    """It asks one small question in a thread of the web server, and megabytes could come back."""
    watched: list[Relay] = []

    class Watched(Relay):
        def __enter__(self) -> Relay:
            watched.append(self)
            return super().__enter__()

    monkeypatch.setattr(postgres_source, "Relay", Watched)
    huge = b"D" + struct.pack("!i", 1_000_000_000)
    internet.add("db.example.com", PgServer(READY + huge, then=b"x" * 65536), tls=False)
    with pytest.raises((StepError, TransientError)):
        postgres_source.check(database(), network=internet.network, seconds=5)
    assert watched[0].problem == "size" and watched[0].received < 500_000


def test_notifications_are_not_kept(internet):
    """Each one is small on its way and large in memory, and nobody asked for them."""
    notification = pg_message(b"A", struct.pack("!i", 1) + b"name\0\0")
    server = PgServer(READY + notification * 200_000 + fatal("XX000", "enough"))
    tracemalloc.start()
    try:
        sign_in(internet, server)
        assert tracemalloc.get_traced_memory()[1] < 5_000_000
    finally:
        tracemalloc.stop()


@pytest.mark.parametrize("name", ["host=10.0.0.1 port=1 dbname=x", "postgresql://10.0.0.1:1/x", "a' host='10.0.0.1"])
def test_the_name_of_a_database_is_nothing_but_a_name(internet, name):
    server = PgServer(fatal("3D000", "no such database"))
    sign_in(internet, server, database=name)
    assert b"\0database\0" + name.encode() + b"\0" in server.received


def test_a_silent_server_and_a_missing_one(internet):
    internet.add("db.example.com", lambda client: time.sleep(5), tls=False)
    started = time.monotonic()
    with pytest.raises(TransientError):
        run_query(database(), "SELECT 1", **LIMITS, network=internet.network, seconds=0.5)
    assert time.monotonic() - started < 4
    internet.name("db.example.com", ["93.184.216.99"])
    with pytest.raises(TransientError, match="cannot be reached"):
        run_query(database(), "SELECT 1", **LIMITS, network=internet.network)


@pytest.mark.parametrize("answers", [["127.0.0.1"], ["10.0.0.1"], ["93.184.216.1", "192.168.0.1"], ["::1"]])
def test_a_database_inside_is_never_contacted(internet, answers):
    server = internet.add("db.example.com", PgServer(READY), tls=False)
    internet.name("db.example.com", answers)
    for visit in (
        lambda: run_query(database(), "SELECT 1", **LIMITS, network=internet.network),
        lambda: check(database(), network=internet.network),
    ):
        with pytest.raises(StepError, match="no public server"):
            visit()
    assert server.connections == 0


def test_what_is_refused_without_a_connection(internet):
    slack = ANY_DETAILS.validate_python(details("slack"))
    for given, sql, said in (
        (slack, "SELECT 1", "not a PostgreSQL"),
        (database(), " \n", "no query"),
        (database(), "SELECT 1\0; DROP TABLE x", "a character"),
    ):
        with pytest.raises(StepError, match=said):
            run_query(given, sql, **LIMITS, network=internet.network)
    assert internet.lookups == []


# ---------------------------------------------------------------- a real server

URL = make_url(os.environ.get("TEST_DATABASE_URL") or "sqlite://")
real = pytest.mark.skipif(URL.get_backend_name() != "postgresql", reason="needs PostgreSQL in TEST_DATABASE_URL")


@pytest.fixture
def query(internet):
    """Runs SQL as the user of the test database would, through the whole module."""
    internet.lead("db.example.com", URL.port or 5432)
    given = database(database=URL.database, user=URL.username, password=URL.password or f"{MARKER}-unused", tls="off")

    def run(sql: str, **options) -> pd.DataFrame:
        return run_query(given, sql, **{**LIMITS, "network": internet.network, **options})

    run.details = given
    return run


@pytest.fixture
def _table() -> Iterator[None]:
    address = URL.set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(address, autocommit=True) as connection:
        connection.execute("DROP TABLE IF EXISTS query_test")
        connection.execute("CREATE TABLE query_test (id serial, name text)")
        connection.execute("INSERT INTO query_test (name) VALUES ('North'), ('South')")
        yield
        assert connection.execute("SELECT count(*) FROM query_test").fetchone() == (2,)
        connection.execute("DROP TABLE query_test")


@real
@pytest.mark.usefixtures("_table")
def test_a_query_gives_a_table(query):
    frame = query("SELECT id, name, 1.50::numeric AS price, now() AS at, true AS ok FROM query_test ORDER BY id;")
    assert {name: str(dtype) for name, dtype in frame.dtypes.items()} == {
        "id": "int64",
        "name": "str",
        "price": "float64",
        "at": "datetime64[us]",
        "ok": "bool",
    }
    assert frame["name"].tolist() == ["North", "South"] and frame["price"].tolist() == [1.5, 1.5]
    assert list(query('SELECT 1 AS a, 2 AS a, 3 AS "  ", 4 AS "x\ny"').columns) == ["a", "a_2", "column_3", "x y"]
    empty = query("SELECT * FROM query_test WHERE false")
    assert empty.shape == (0, 2) and str(empty["id"].dtype) == "int64"
    assert query("SELECT '100%% %s %(x)s €' AS t")["t"].tolist() == ["100%% %s %(x)s €"]
    assert query("WITH n AS (SELECT name FROM query_test) SELECT * FROM n -- all of them").shape == (2, 1)
    assert query("VALUES (1, 'a'), (2, 'b')").shape == (2, 2)


@real
@pytest.mark.usefixtures("_table")
@pytest.mark.parametrize(
    "sql",
    [
        "DELETE FROM query_test",
        "UPDATE query_test SET name = 'x'",
        "INSERT INTO query_test (name) VALUES ('x')",
        "DROP TABLE query_test",
        "TRUNCATE query_test",
        "CREATE TABLE query_test_2 (a int)",
        "COPY query_test TO STDOUT",
        "SET TRANSACTION READ WRITE",
        "COMMIT",
        "DO $$ BEGIN DELETE FROM query_test; END $$",
        "SELECT 1; DELETE FROM query_test",
        "SELECT 1; COMMIT; DELETE FROM query_test",
        "SELECT name FROM query_test; SELECT 1",
        "WITH gone AS (DELETE FROM query_test RETURNING *) SELECT * FROM gone",
        "SELECT * INTO query_test_2 FROM query_test",
        "SELECT nextval('query_test_id_seq')",
        "SELECT set_config('transaction_read_only', 'off', false) FROM query_test",
        "SELECT * FROM query_test FOR UPDATE",
    ],
)
def test_a_query_changes_nothing(query, sql):
    with pytest.raises(StepError, match=r"database refused|wants to change"):
        query(sql)


@real
def test_the_limits_of_a_result(query):
    assert len(query("SELECT generate_series(1, 1000) AS n")) == 1000
    for sql, said in (
        ("SELECT generate_series(1, 1001) AS n", "more than 1,000 rows, which"),
        ("SELECT n, n, n, n, n, n FROM generate_series(1, 834) n", "more than 833 rows with 6 columns"),
        ("SELECT * FROM pg_class", "columns. The limit is 20"),
        ("SELECT FROM pg_class", "no columns"),
        ("SELECT repeat('x', 100000000) AS big", "too large to be read"),
    ):
        with pytest.raises(StepError, match=said):
            query(sql)
    with pytest.raises(StepError, match="too large to be read"):
        query("SELECT repeat('x', 30000) AS big FROM generate_series(1, 900)", max_bytes=10_000_000)


@real
def test_a_query_that_takes_too_long(query, monkeypatch):
    started = time.monotonic()
    with pytest.raises(StepError, match="took too long"):
        query("SELECT pg_sleep(20)", seconds=1.0)
    monkeypatch.setattr(postgres_source, "STATEMENT_SECONDS", 1)
    with pytest.raises(StepError, match="took too long"):
        query("SELECT pg_sleep(20)")
    assert time.monotonic() - started < 10


@real
def test_what_the_database_says_is_shown_without_the_password(query):
    password = query.details.password.get_secret_value()
    for sql, said in (
        ("SELECT 1/0 AS x", "division by zero"),
        ("SELECT nothing FROM nowhere", "nowhere"),
        ("SELEC 1", "exactly one SELECT"),
        (f"SELECT '{password}'::int AS x", r"\*\*\*"),
        ("SELECT repeat('long ', 1000)::int AS x", r"\.\.\.$"),
    ):
        with pytest.raises(StepError, match=said) as caught:
            query(sql)
        text = "".join(traceback.format_exception(caught.value))
        assert f"'{password}'" not in str(caught.value) and "psycopg.errors" not in text
        assert len(str(caught.value)) < 400


@real
def test_signing_in_to_a_real_server(query, internet):
    assert check(query.details, network=internet.network).startswith(f"Signed in to {URL.database} on")
    missing = query.details.model_copy(update={"database": "no_such_database"})
    with pytest.raises(StepError, match="no_such_database"):
        check(missing, network=internet.network)

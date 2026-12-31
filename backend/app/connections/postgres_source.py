"""Tables from the user's own PostgreSQL database.

A query runs in a read-only transaction and through a cursor on the server, which has two effects:
rows arrive in small parts, so the limits hold before the memory is full, and PostgreSQL itself
refuses anything but a single SELECT. Nothing here tries to understand the SQL. What the query may
read is decided by the database: the best sign-in is a user with SELECT on the needed tables only.

The sign-in: a password in readable form is only ever given to a server whose certificate has
been checked. Without that check somebody in the middle could ask for it.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Any

import certifi
import numpy as np
import pandas as pd
import psycopg
import pyarrow as pa
from psycopg.adapt import AdaptersMap, Buffer, Loader

from app.connections.details import Details, PostgresDetails
from app.connections.network import CONNECT_SECONDS, INTERNET, Deadline, Network
from app.connections.relay import Relay
from app.core import capacity
from app.core.config import get_settings
from app.utils.file_validation import clean_column_names
from app.utils.plain_text import without_control_characters
from app.workflows.errors import StepError, TransientError

# For the whole visit, and for each statement on the server.
QUERY_SECONDS = 120.0
STATEMENT_SECONDS = 60
# How much may arrive, compared with the size of an upload. The same table takes about half as much
# again as in a CSV file, because every value travels with its length.
ANSWER_PER_UPLOAD = 3
MAX_PART_BYTES = 8 * 1024 * 1024
# Trying a connection out asks one small question, in a thread of the web server.
CHECK_BYTES = 256 * 1024
# How long the result waits for memory that another request is using.
_WAIT_SECONDS = 120
# How much is asked for at once. The size of the rows is known only after the first few.
_FIRST_ROWS = 10
_CELLS_AT_ONCE = 100_000
_BYTES_AT_ONCE = 1024 * 1024
_MAX_ERROR = 300
_LARGEST_EXACT_FLOAT = 2**53

# The numbers that PostgreSQL gives its own types, which never change.
_WHOLE_NUMBERS = frozenset((20, 21, 23, 26))  # int8, int2, int4, oid
_NUMBERS = frozenset((700, 701, 1700))  # float4, float8, numeric
_BOOLEAN = 16
_DATES = frozenset((1082, 1114, 1184))  # date, timestamp, timestamptz

# With them the server is at fault or busy, not the query: connection, resources, being shut down,
# and two transactions in each other's way.
_MAY_WORK_LATER = re.compile(r"08...|53...|57P0[1-3]|40001|40P01|55P03")
_BUSY = re.compile(r"too many (clients|connections)|connection slots|starting up|shutting down|recovery", re.IGNORECASE)


_Row = tuple[Any, ...]
_Connection = psycopg.Connection[_Row]


class _Text(Loader):
    """Every value as the text that the server sends; the columns get their types at the end."""

    def load(self, data: Buffer) -> str:
        return bytes(data).decode("utf-8", "replace")


def _all_as_text() -> AdaptersMap:
    adapters = AdaptersMap(psycopg.adapters)
    for known in psycopg.adapters.types:
        adapters.register_loader(known.oid, _Text)
        if known.array_oid:
            adapters.register_loader(known.array_oid, _Text)
    adapters.register_loader(0, _Text)  # 0 stands for every other type
    return adapters


def run_query(
    details: Details,
    sql: str,
    *,
    max_rows: int,
    max_columns: int,
    max_cells: int,
    network: Network = INTERNET,
    seconds: float = QUERY_SECONDS,
    max_bytes: int | None = None,
) -> pd.DataFrame:
    """The result of one SELECT. The columns have the types that the database declares, in the form
    in which a file would have them: whole numbers, floats, dates, yes and no, and text."""
    if not sql.strip():
        raise StepError("The step has no query.")
    if "\0" in sql:
        raise StepError("The query contains a character that SQL cannot have.")
    max_bytes = max_bytes or ANSWER_PER_UPLOAD * get_settings().max_upload_bytes
    with _signed_in(details, network, seconds, max_bytes) as (connection, relay):
        connection.read_only = True
        for setting in (
            f"SET LOCAL statement_timeout = '{STATEMENT_SECONDS}s'",
            "SET LOCAL lock_timeout = '10s'",
            "SET LOCAL datestyle = 'ISO'",
            "SET LOCAL timezone = 'UTC'",
        ):
            connection.execute(setting.encode())
        with connection.cursor("workflow", scrollable=False) as cursor:
            cursor.execute(sql.encode())
            columns = cursor.description or []
            if not columns:
                raise StepError("The query gives no columns.")
            if len(columns) > max_columns:
                raise StepError(f"The query gives {len(columns):,} columns. The limit is {max_columns:,}.")
            most = min(max_rows, max_cells // len(columns))
            limit = f"{most:,} rows" + (f" with {len(columns):,} columns" if most < max_rows else "")
            texts: list[list[pa.Array]] = [[] for _ in columns]
            count = 0
            for part in _parts(cursor, relay, len(columns)):
                count += len(part[0])
                if count > most:
                    raise StepError(f"The query gives more than {limit}, which is the limit. Add a condition.")
                for pieces, piece in zip(texts, part, strict=True):
                    pieces.append(piece)
    typed: dict[int, pd.Series] = {}
    with capacity.parsing.hold(wait_seconds=_WAIT_SECONDS):
        for place, column in enumerate(columns):
            typed[place] = _column(texts[place], column.type_code)
            texts[place] = []  # one column after the other, so that the memory never holds everything twice
        frame = pd.DataFrame(typed, copy=False)
    frame.columns = pd.Index([column.name for column in columns])
    return clean_column_names(frame)


def check(details: PostgresDetails, *, network: Network = INTERNET, seconds: float) -> str:
    """Sign in and out again, and say what was found."""
    with _signed_in(details, network, seconds, CHECK_BYTES) as (connection, _):
        row = connection.execute(b"SELECT current_setting('is_superuser', true)").fetchone()
    found = f"Signed in to {details.target}."
    if row and row[0] == "on":
        found += " This user may do everything there; a user that can only read is safer."
    return found


# ---------------------------------------------------------------- the connection


@contextmanager
def _signed_in(
    details: Details, network: Network, seconds: float, max_bytes: int
) -> Iterator[tuple[_Connection, Relay]]:
    """A connection whose errors come out as those of a step."""
    if not isinstance(details, PostgresDetails):
        raise StepError("This connection is not a PostgreSQL database.")
    deadline = Deadline(seconds)
    server = network.connect(details.host, details.port, deadline)
    with Relay(server, deadline, max_bytes=max_bytes, max_part=MAX_PART_BYTES) as relay:
        # No error is passed on with its cause: the text of the library may contain sign-in details.
        try:
            connection = _connect(details, relay.port)
        except psycopg.Error as exc:
            raise _why_no_sign_in(str(exc), details) from None
        # Without a handler the library would keep every notification, however many a server sends.
        connection.add_notify_handler(lambda _notification: None)
        try:
            yield connection, relay
        except psycopg.Error as exc:
            if exc.sqlstate is None and not isinstance(exc, psycopg.OperationalError):
                raise  # not from the server: a mistake in this module, which belongs in the log
            raise _why_no_result(exc, relay, details) from None
        finally:
            connection.close()


def _connect(details: PostgresDetails, port: int) -> _Connection:
    ways: dict[str, dict[str, Any]] = {
        "verified": {"sslmode": "verify-full", "sslrootcert": certifi.where()},
        "encrypted": {"sslmode": "require", "require_auth": "!password"},
        "off": {"sslmode": "disable", "require_auth": "!password"},
    }
    return psycopg.Connection.connect(
        host=details.host,  # for the certificate; the connection goes to `hostaddr`
        hostaddr="127.0.0.1",
        port=port,
        dbname=details.database,
        user=details.user,
        password=details.password.get_secret_value(),
        connect_timeout=int(CONNECT_SECONDS),
        client_encoding="utf8",
        application_name="ai-workflow-assistant",
        # Nothing of this server's own may be offered to the other side.
        gssencmode="disable",
        sslcertmode="disable",
        # Prepared statements get lost behind a connection pooler.
        prepare_threshold=None,
        context=_all_as_text(),
        **ways[details.tls],
    )


def _why_no_sign_in(said: str, details: PostgresDetails) -> StepError | TransientError:
    """The library has one kind of error for everything that can happen here, so its text decides."""
    where = f"'{details.target}'"
    if "certificate" in said:
        return StepError(f"The certificate of {where} cannot be verified, so it may be another server.")
    if "does not support SSL" in said:
        return StepError(f"{where} offers no encrypted connection.")
    if "cleartext password" in said:
        return StepError(
            f"{where} asks for the password in readable form. That needs an encrypted connection with a "
            "verified certificate."
        )
    refused = re.search(r"FATAL:\s+(.+)", said)
    if refused is None or _BUSY.search(refused[1]):
        return TransientError(f"{where} is not taking connections at the moment.")
    return StepError(f"{where} refused the sign-in: {_shown(refused[1], details)}")


def _why_no_result(exc: psycopg.Error, relay: Relay, details: PostgresDetails) -> StepError | TransientError:
    code = exc.sqlstate or ""
    if relay.problem == "size":
        return StepError(
            "The result is too large to be read. Select fewer rows or columns, or leave out those with long texts."
        )
    if relay.problem == "time" or code == "57014":
        return StepError("The query took too long and was stopped. Let it read fewer rows.")
    if not code or _MAY_WORK_LATER.fullmatch(code):
        return TransientError(f"The connection to '{details.target}' ended before the result was complete.")
    said = _shown(exc.diag.message_primary or "unknown error", details)
    if code == "25006":
        return StepError(f"The query wants to change something, which is not allowed: {said}")
    if code == "42601":
        said += ". A step runs exactly one SELECT."
    return StepError(f"The database refused the query: {said}")


def _shown(said: str, details: PostgresDetails) -> str:
    text = " ".join(without_control_characters(said).split())
    text = text.replace(details.password.get_secret_value(), "***")
    return text if len(text) <= _MAX_ERROR else f"{text[:_MAX_ERROR]}..."


# ---------------------------------------------------------------- the result


def _parts(cursor: psycopg.ServerCursor[_Row], relay: Relay, width: int) -> Iterator[list[pa.Array]]:
    """The columns of the rows that arrive together, until there are no more."""
    size = _FIRST_ROWS
    while True:
        relay.next_part()
        before = relay.received
        rows = cursor.fetchmany(size)
        if rows:
            # Arrow keeps the texts of a column in one piece of memory, without an object for each.
            yield [pa.array(values, type=pa.string()) for values in zip(*rows, strict=True)]
        if len(rows) < size:
            return
        bytes_per_row = max(1, (relay.received - before) // len(rows))
        size = max(1, min(_CELLS_AT_ONCE // width, _BYTES_AT_ONCE // bytes_per_row))


def _column(pieces: Sequence[pa.Array], oid: int) -> pd.Series:
    texts = pd.Series(pd.array(pa.chunked_array(pieces, type=pa.string()), dtype="str"))
    if oid in _WHOLE_NUMBERS or oid in _NUMBERS:
        return _numbers(texts, keep_exact=oid in _WHOLE_NUMBERS)
    if oid == _BOOLEAN:
        flags = texts.map({"t": True, "f": False})
        return flags.astype(object if flags.isna().any() else bool)
    if oid in _DATES:
        return _dates(texts)
    return texts.where(texts != "")  # an empty text is a missing value, as it is in a file


def _numbers(texts: pd.Series, *, keep_exact: bool) -> pd.Series:
    """Whole numbers where all are whole, otherwise floats: the rule for uploads."""
    if keep_exact and texts.notna().all():
        return pd.to_numeric(texts).astype("int64")
    numbers = pd.to_numeric(texts, errors="coerce").astype("float64")
    if keep_exact and (numbers.abs() >= _LARGEST_EXACT_FLOAT).any():
        return texts  # long ids, of which a float would change the last digits
    numbers = numbers.where(np.isfinite(numbers))
    if numbers.notna().all() and (numbers % 1 == 0).all() and (numbers.abs() < _LARGEST_EXACT_FLOAT).all():
        return numbers.astype("int64")
    return numbers


def _dates(texts: pd.Series) -> pd.Series:
    """Dates and times, those with a time zone in UTC. "infinity" is no date and becomes a gap."""
    known = texts.where(~texts.isin(["infinity", "-infinity"]))
    dates = pd.to_datetime(known, format="ISO8601", errors="coerce", utc=True).dt.tz_localize(None)
    dates = dates.dt.as_unit("us")  # also when there are no rows to tell the precision from
    # Years before Christ, for example, have no such type. Text is better than a loss.
    return texts if (dates.isna() & known.notna()).any() else dates

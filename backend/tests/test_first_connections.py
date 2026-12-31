"""The first moments of a server: one engine is made, and a new SQLite file is switched to write-ahead logging.

Both workers start together, so two threads do both at the same moment. On a file that the migrations
had just made, one of the workers then failed with "database is locked".
"""

from __future__ import annotations

import sqlite3
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Engine
from sqlalchemy.exc import OperationalError

from app.core import db as database


def journal_mode(path: Path) -> str:
    reading = sqlite3.connect(path)
    try:
        return str(reading.execute("PRAGMA journal_mode").fetchone()[0])
    finally:
        reading.close()


@pytest.fixture
def new_file(tmp_path: Path) -> Path:
    """A file as the migrations leave it: it has a table and the journal mode that SQLite starts with."""
    path = tmp_path / "new.db"
    making = sqlite3.connect(path)
    making.execute("CREATE TABLE notes (text TEXT)")
    making.commit()
    making.close()
    assert journal_mode(path) == "delete"
    return path


@pytest.fixture
def writer(new_file: Path) -> Iterator[sqlite3.Connection]:
    """Another connection in the middle of a write, as one worker is when the other one connects."""
    writing = sqlite3.connect(new_file, isolation_level=None, check_same_thread=False)
    writing.execute("BEGIN IMMEDIATE")
    writing.execute("INSERT INTO notes VALUES ('half written')")
    yield writing
    writing.close()


def test_a_first_connection_waits_until_a_writer_is_done(new_file: Path, writer: sqlite3.Connection) -> None:
    """SQLite refuses the switch at once while another connection writes. It does not wait as it does elsewhere."""
    done = threading.Timer(0.3, writer.execute, ["COMMIT"])
    done.start()
    engine = database._build_engine(f"sqlite:///{new_file}")
    try:
        with engine.connect() as connection:
            assert connection.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal"
            assert connection.exec_driver_sql("SELECT text FROM notes").scalars().all() == ["half written"]
    finally:
        done.join()
        engine.dispose()
    assert journal_mode(new_file) == "wal"


def test_it_gives_up_when_the_writer_does_not_finish(
    new_file: Path, writer: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A start that fails with its reason is better than one that waits without an end."""
    monkeypatch.setattr(database, "_SWITCH_SECONDS", 0.2)
    engine = database._build_engine(f"sqlite:///{new_file}")
    started = time.monotonic()
    try:
        with pytest.raises(OperationalError, match="locked"):
            engine.connect()
    finally:
        engine.dispose()
    assert time.monotonic() - started >= 0.15, "it asked once and not again"


def test_threads_that_ask_together_share_one_engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Without a lock every thread that found no engine yet made its own, with its own pool of connections."""
    made: list[Engine] = []
    build = database._build_engine

    def slowly(_url: str) -> Engine:
        time.sleep(0.05)  # long enough for all of them to have found no engine
        made.append(build(f"sqlite:///{tmp_path / 'shared.db'}"))
        return made[-1]

    monkeypatch.setattr(database, "_engine", None)
    monkeypatch.setattr(database, "_session_factory", None)
    monkeypatch.setattr(database, "_build_engine", slowly)
    together = threading.Barrier(6)
    got: list[Engine] = []

    def ask() -> None:
        together.wait(10)
        got.append(database.get_engine())

    threads = [threading.Thread(target=ask) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    try:
        assert len(made) == 1
        assert len(got) == 6 and all(engine is made[0] for engine in got)
        assert database.get_session_factory().kw["bind"] is made[0]
    finally:
        for engine in made:
            engine.dispose()

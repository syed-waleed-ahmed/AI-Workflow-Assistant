"""Limits that hold before the work is done: request bodies, wide files, parallel work, parallel requests."""

from __future__ import annotations

import asyncio
import io
import json
import threading
import time
import tracemalloc
import uuid
import zipfile
from typing import Any

import pandas as pd
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core import db as database
from app.core.capacity import Gate
from app.core.db import Base
from app.core.exceptions import ConflictError, PayloadTooLargeError, ServiceUnavailableError, UnprocessableError
from app.main import app
from app.models import Analysis, Dataset, User
from app.services import analysis_service, dataset_service
from app.utils import file_validation
from app.utils.file_validation import parse_upload
from scripts.check_memory import large_csv
from tests.conftest import make_xlsx

LIMITS: dict[str, Any] = {"sheet": None, "max_rows": 1000, "max_columns": 20, "max_cells": 10_000}

# ---------------------------------------------------------------- request bodies


def send(
    path: str, chunks: list[bytes], headers: dict[str, str], *, declared: int | None = None
) -> tuple[int, dict[str, Any], int]:
    """POST a body in chunks straight to the app. Returns the status, the JSON and how many chunks were read."""
    fields = {"host": "test", **headers}
    if declared is not None:
        fields["content-length"] = str(declared)
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
        "headers": [(key.encode(), value.encode()) for key, value in fields.items()],
        "client": ("127.0.0.1", 1), "server": ("test", 80),
    }  # fmt: skip
    read = 0
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        nonlocal read
        if read < len(chunks):
            read += 1
            return {"type": "http.request", "body": chunks[read - 1], "more_body": read < len(chunks)}
        await asyncio.sleep(3600)
        raise AssertionError("unreachable")

    async def collect(message: dict[str, Any]) -> None:
        sent.append(message)

    asyncio.run(asyncio.wait_for(app(scope, receive, collect), 30))
    body = b"".join(message.get("body", b"") for message in sent)
    return sent[0]["status"], json.loads(body), read


def test_a_body_without_a_declared_length_is_cut_off_at_the_limit():
    chunks = [b"{" + b" " * 16_383] + [b" " * 16_384] * 199
    status, body, read = send("/api/v1/auth/login", chunks, {"content-type": "application/json"})
    assert status == 413 and body["error"]["code"] == "payload_too_large"
    assert read <= 6  # 64 KB of the 3.2 MB


def test_a_declared_length_that_is_too_large_is_refused_unread():
    status, _, read = send("/api/v1/auth/login", [b"{}"], {"content-type": "application/json"}, declared=5_000_000)
    assert status == 413 and read == 0


def test_a_length_that_understates_the_body_does_not_help():
    chunks = [b" " * 65_536] * 10
    status, _, read = send("/api/v1/auth/login", chunks, {"content-type": "application/json"}, declared=10)
    assert status == 413 and read <= 2


def multipart(size: int) -> tuple[list[bytes], dict[str, str]]:
    head = b'--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\na,b\n'
    chunks = [head] + [b"1,2\n" * 16_384] * (size // 65_536) + [b"\r\n--b--\r\n"]
    return chunks, {"content-type": "multipart/form-data; boundary=b"}


@pytest.mark.parametrize("credentials", [{}, {"authorization": "Bearer made-up"}])
def test_an_upload_without_credentials_is_refused_unread(credentials):
    chunks, headers = multipart(5_000_000)
    status, body, read = send("/api/v1/datasets", chunks, {**headers, **credentials})
    assert status == 401 and body["error"]["code"] in ("not_authenticated", "invalid_upload_ticket")
    assert read == 0


def test_an_upload_without_a_declared_length_is_cut_off_at_the_limit(alice, settings):
    settings.max_upload_mb = 1
    ticket = alice.post("/datasets/upload-ticket").json()["ticket"]
    chunks, headers = multipart(30_000_000)
    status, body, read = send("/api/v1/datasets", chunks, {**headers, "authorization": f"Bearer {ticket}"})
    assert status == 413 and "1 MB" in body["error"]["message"]
    assert read < 40  # 2 MB of the 30 MB


# ---------------------------------------------------------------- wide and padded files


def refuse_to_parse(*_args: Any, **_kwargs: Any) -> Any:
    raise AssertionError("pandas was asked to read a file that is over the limits")


def test_a_csv_with_very_many_columns_is_refused_before_it_is_parsed(monkeypatch):
    monkeypatch.setattr(file_validation.pd, "read_csv", refuse_to_parse)
    content = (",".join(f"c{i}" for i in range(60_000)) + "\n" + ",".join("1" for _ in range(60_000))).encode()
    started = time.perf_counter()
    with pytest.raises(PayloadTooLargeError, match="60000 columns; the limit is 20"):
        parse_upload("wide.csv", content, **LIMITS)
    assert time.perf_counter() - started < 2


def test_short_rows_under_a_wide_header_do_not_use_more_cells_than_allowed(monkeypatch):
    """pandas fills every short row up to the width of the header: 2 bytes become 80."""
    read_csv = pd.read_csv
    asked: list[int] = []

    def counted(*args: Any, **kwargs: Any) -> Any:
        frame = read_csv(*args, **kwargs)
        asked.append(frame.size)
        return frame

    monkeypatch.setattr(file_validation.pd, "read_csv", counted)
    content = (",".join(f"c{i}" for i in range(20)) + "\n" + "1\n" * 50_000).encode()
    with pytest.raises(PayloadTooLargeError) as refused:
        parse_upload("short.csv", content, **{**LIMITS, "max_rows": 100_000})
    assert refused.value.code == "too_many_cells"
    assert max(asked) <= 2 * LIMITS["max_cells"] + 40


def test_a_first_line_without_end_is_refused():
    with pytest.raises(UnprocessableError) as refused:
        parse_upload("line.csv", b"ab," * 1_500_000, **LIMITS)
    assert refused.value.code == "malformed_file"


def test_empty_columns_still_do_not_count():
    header = "a,b," + "," * 40
    frame = parse_upload("empty.csv", (header + "\n" + "\n".join("1,2" for _ in range(5))).encode(), **LIMITS).frame
    assert list(frame.columns) == ["a", "b"] and len(frame) == 5


def test_a_sheet_with_very_many_columns_is_refused():
    wide = make_xlsx({"s": pd.DataFrame([[1] * 3000], columns=[f"c{i}" for i in range(3000)])})
    with pytest.raises(PayloadTooLargeError) as refused:
        parse_upload("wide.xlsx", wide, **LIMITS)
    assert refused.value.code == "too_many_columns"


def test_one_cell_far_to_the_right_does_not_widen_every_row_of_a_sheet():
    """pandas fills every row up to the widest one, so a small sheet could take gigabytes."""
    rows = "".join(f'<row r="{i}"><c r="A{i}"><v>1</v></c></row>' for i in range(2, 60_000))
    sheet = (
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
        '<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="CV1" t="inlineStr"><is><t>z</t></is></c></row>'
        f"{rows}</sheetData></worksheet>"
    )
    source, target = io.BytesIO(make_xlsx({"s": pd.DataFrame({"a": [1]})})), io.BytesIO()
    with zipfile.ZipFile(source) as old, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as new:
        for name in old.namelist():
            new.writestr(name, sheet if name.startswith("xl/worksheets/") else old.read(name))
    with pytest.raises(PayloadTooLargeError) as refused:
        parse_upload("far.xlsx", target.getvalue(), **{**LIMITS, "max_rows": 100_000, "max_cells": 1_000_000})
    assert refused.value.code == "too_many_cells"


# ---------------------------------------------------------------- characters a database refuses


def test_a_nul_character_late_in_a_csv_is_removed():
    content = b"name,amount\n" + b"alpha,10\n" * 2000 + b"be\x00ta,20\n"
    parsed = parse_upload("nul.csv", content, **{**LIMITS, "max_rows": 5000})
    assert parsed.frame["name"].iloc[-1] == "beta"
    assert any("unreadable" in note for note in parsed.notes)


def test_control_characters_in_text_fields_are_removed_or_refused(alice, anon, sales_csv):
    dataset_id = alice.upload(sales_csv).json()["id"]
    created = alice.post("/analyses", json={"dataset_id": dataset_id, "question": "Which\x00 region\x07 leads?"})
    assert created.status_code == 202
    assert created.json()["messages"][0]["content"] == "Which region leads?"
    only_control = alice.post("/analyses", json={"dataset_id": dataset_id, "question": "\x00\x01\x02\x03"})
    assert only_control.status_code == 422
    assert alice.patch("/users/me", json={"name": "Al\x00ice"}).json()["name"] == "Alice"
    assert anon.post("/auth/login", json={"email": "a\x00b@example.com", "password": "x"}).status_code == 422


def test_json_columns_never_hold_a_nul(alice, sales_csv):
    alice.upload(sales_csv)
    odd = {"nul\x00": "a\x00b", "backslash": "\\u0000", "both": "\\\x00", "nested": [{"x": "\x00"}]}
    with database.session_scope() as db:
        db.scalar(select(Dataset)).profile = odd
    with database.session_scope() as db:
        assert db.scalar(select(Dataset)).profile == {
            "nul": "ab", "backslash": "\\u0000", "both": "\\", "nested": [{"x": ""}],
        }  # fmt: skip


# ---------------------------------------------------------------- parallel work


def test_a_gate_lets_only_so_many_through_at_once():
    gate = Gate("test", slots=2, waiting=10, wait_seconds=10)
    running, most, lock = 0, 0, threading.Lock()

    def work() -> None:
        nonlocal running, most
        with gate.hold():
            with lock:
                running += 1
                most = max(most, running)
            time.sleep(0.02)
            with lock:
                running -= 1

    threads = [threading.Thread(target=work) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == 2 and running == 0


def test_a_gate_turns_callers_away_when_the_queue_is_full_or_the_wait_too_long():
    gate = Gate("test", slots=1, waiting=0, wait_seconds=5)
    with gate.hold():
        started = time.perf_counter()
        with pytest.raises(ServiceUnavailableError) as refused:
            with gate.hold():
                raise AssertionError("entered a full gate")
        assert time.perf_counter() - started < 1 and refused.value.headers == {"Retry-After": "5"}
    slow = Gate("test", slots=1, waiting=5, wait_seconds=0.05)
    with slow.hold():
        with pytest.raises(ServiceUnavailableError):
            with slow.hold():
                raise AssertionError("entered a full gate")
    with slow.hold():
        pass  # free again


def test_passwords_are_hashed_and_files_parsed_one_at_a_time(alice, sales_csv, monkeypatch):
    """Argon2 takes 64 MB for each hash, and the host has 512 MB for everything."""
    from app.core import capacity, security

    held: list[str] = []
    real = Gate.hold

    def recording(self: Gate, **kwargs: Any) -> Any:
        held.append(self.name)
        return real(self, **kwargs)

    monkeypatch.setattr(Gate, "hold", recording)
    security.verify_password("x", security.hash_password("y"))
    assert held == ["hashing", "hashing"]
    held.clear()
    dataset = alice.upload(sales_csv).json()
    assert held == ["parsing"]
    dataset_service.frame_cache.clear()
    held.clear()
    alice.get(f"/datasets/{dataset['id']}/preview")
    alice.get(f"/datasets/{dataset['id']}/preview")
    assert held == ["parsing"]  # the second read comes from the cache
    assert capacity.hashing.slots == capacity.parsing.slots == 1


def test_an_upload_that_waits_for_its_turn_is_not_in_memory(two_sessions, sales_csv):
    """Several files of 10 MB may wait at once. Each stays in its temporary file until it is parsed."""
    from app.core import capacity

    factory, user_id, _ = two_sessions
    reads: list[int] = []

    class Upload(io.BytesIO):
        def read(self, *args: Any) -> bytes:
            content = super().read(*args)
            reads.append(len(content))
            return content

    def upload() -> None:
        with factory() as db:
            dataset_service.create_dataset(db, user_id, filename="a.csv", source=Upload(sales_csv))

    waiting = threading.Thread(target=upload)
    with capacity.parsing.hold():
        waiting.start()
        waiting.join(0.5)
        assert waiting.is_alive() and not reads
    waiting.join(30)
    assert reads == [len(sales_csv)]


def test_parsing_a_csv_needs_a_small_multiple_of_its_size():
    """A text buffer takes four bytes for every character, which would be 40 MB for a file of 10 MB."""
    content = large_csv(1)
    tracemalloc.start()
    try:
        parse_upload("large.csv", content, **{**LIMITS, "max_rows": 50_000, "max_cells": 1_000_000})
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 4 * len(content)


# ---------------------------------------------------------------- parallel requests


@pytest.fixture
def two_sessions(tmp_path):
    """Sessions with a connection each. The in-memory SQLite database of the other tests has only one."""
    engine = database.get_engine()
    if engine.dialect.name == "sqlite":
        engine = database._build_engine(f"sqlite:///{tmp_path / 'race.db'}")
        Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
    with factory() as db:
        user = User(email="race@example.com", name="Race", password_hash="x")
        db.add(user)
        db.flush()
        dataset = Dataset(
            user_id=user.id, name="d", original_filename="d.csv", file_format="csv", storage_key="k",
            original_size_bytes=1, stored_size_bytes=1, row_count=1, column_count=1, profile={},
        )  # fmt: skip
        db.add(dataset)
        db.commit()
        ids = user.id, dataset.id
    yield factory, *ids
    if engine is not database.get_engine():
        engine.dispose()


def race(factory: Any, action: Any) -> list[Exception | None]:
    """Run an action in two sessions that both get past their checks before either has written."""
    results: list[Exception | None] = []
    barrier = threading.Barrier(2)

    def run() -> None:
        with factory() as db:
            try:
                barrier.wait(5)
                action(db)
                results.append(None)
            except Exception as exc:
                results.append(exc)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    return results


def test_two_requests_at_once_cannot_start_two_analyses(two_sessions, monkeypatch):
    factory, user_id, dataset_id = two_sessions
    slow_count = analysis_service.usage_service.active_analyses

    def counted(db: Session, user: uuid.UUID) -> int:
        count = slow_count(db, user)
        time.sleep(0.3)  # long enough for the other request to count as well, were it allowed to
        return count

    monkeypatch.setattr(analysis_service.usage_service, "active_analyses", counted)
    results = race(
        factory,
        lambda db: analysis_service.create_analysis(db, user_id, dataset_id=dataset_id, question="Which one leads?"),
    )
    assert sorted(type(result).__name__ for result in results) == ["ConflictError", "NoneType"], results
    assert any(isinstance(result, ConflictError) for result in results)
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Analysis)) == 1


def test_two_uploads_at_once_cannot_pass_the_dataset_limit(two_sessions, monkeypatch, settings, sales_csv):
    factory, user_id, _ = two_sessions
    settings.max_datasets_per_user = 2  # one exists already
    count = dataset_service.dataset_count

    def counted(db: Session, user: uuid.UUID) -> int:
        found = count(db, user)
        time.sleep(0.3)
        return found

    monkeypatch.setattr(dataset_service, "dataset_count", counted)
    results = race(
        factory,
        lambda db: dataset_service.create_dataset(db, user_id, filename="a.csv", source=io.BytesIO(sales_csv)),
    )
    assert sorted(type(result).__name__ for result in results) == ["NoneType", "QuotaExceededError"], results
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Dataset)) == 2

"""Hold a running API to its memory limit with the requests that once exhausted it.

    python -m scripts.check_memory --base-url http://localhost:8000

CI runs it against the container image with 512 MB, the size of the free host, and without swap: a
server that needs more is killed, and the requests here fail. The limits on requests per minute have
to be raised for the run (RATE_LIMIT_AUTH_PER_MINUTE, RATE_LIMIT_UPLOAD_PER_MINUTE), because what is
tested is what happens behind them.

Exit code 0 means that every request got a proper answer and the same process was still running.
"""

from __future__ import annotations

import argparse
import csv
import io
import random
import sys
from collections import Counter
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor

import httpx

from scripts.smoke_test import API, Account

MB = 1024 * 1024
BUSY = 503  # a proper answer as well: the queue in front of heavy work is full
SIGN_INS = 40
UPLOADS = 6


def large_csv(megabytes: float) -> bytes:
    """An ordinary table of about this size: ids, dates, categories, whole and decimal numbers."""
    rng = random.Random(7)  # noqa: S311 - test data
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["order_id", "order_date", "region", "customer", "units", "price", "revenue", "note"])
    index = 0
    while out.tell() < megabytes * MB:
        units, price = rng.randint(1, 90), round(rng.uniform(5, 900), 2)
        day = f"202{rng.randint(3, 5)}-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}"
        region = rng.choice(["North America", "Europe", "APAC", "LATAM"])
        customer = f"Customer {rng.randint(1, 40_000)}"
        note = f"note {rng.getrandbits(64):x}"
        writer.writerow([f"ORD-{index:07d}", day, region, customer, units, price, round(units * price, 2), note])
        index += 1
    return out.getvalue().encode()


def undeclared(megabytes: int) -> Iterator[bytes]:
    """A body sent in pieces, so that the request has no Content-Length."""
    for _ in range(megabytes):
        yield b"x" * MB


def at_once(count: int, request: Callable[[], int]) -> Counter[int]:
    """The status codes of `count` requests sent together; 0 stands for no answer."""

    def _send(_: int) -> int:
        try:
            return request()
        except httpx.HTTPError as exc:
            print(f"  no answer: {type(exc).__name__}")
            return 0

    with ThreadPoolExecutor(count) as pool:
        return Counter(pool.map(_send, range(count)))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    parser.add_argument("--base-url", default="http://localhost:8000")
    parser.add_argument("--upload-mb", type=float, default=9.5, help="size of the large files")
    options = parser.parse_args()
    base_url = options.base_url.rstrip("/")

    account = Account(base_url, "memory")
    account.register().raise_for_status()
    sign_in = {"email": account.email, "password": account.password}
    wide = ",".join(f"c{index}" for index in range(60_000)).encode()
    wide += b"\n" + b",".join([b"1"] * 60_000) + b"\n"
    large = large_csv(options.upload_mb)

    def _login() -> int:
        return httpx.post(f"{base_url}{API}/auth/login", json=sign_in, timeout=120).status_code

    def _upload(content: bytes) -> int:
        return account.upload("data.csv", content).status_code

    def _undeclared() -> int:
        try:
            return httpx.post(f"{base_url}{API}/auth/login", content=undeclared(60), timeout=60).status_code
        except (httpx.WriteError, httpx.RemoteProtocolError):
            return 413  # the server answered and hung up before the whole body was sent

    checks: list[tuple[str, int, Callable[[], int], set[int]]] = [
        ("a body of 60 MB without a declared length", 4, _undeclared, {413}),
        ("a CSV with 60,000 columns", 4, lambda: _upload(wide), {400, 413, 422, BUSY}),
        ("sign-ins at once", SIGN_INS, _login, {200, BUSY}),
        (f"uploads of {len(large) / MB:.1f} MB at once", UPLOADS, lambda: _upload(large), {201, BUSY}),
    ]
    failed = False
    try:
        for name, count, request, expected in checks:
            answers = at_once(count, request)
            healthy = httpx.get(f"{base_url}/health", timeout=30).status_code == 200
            passed = healthy and set(answers) <= expected
            failed |= not passed
            print(f"{'ok  ' if passed else 'FAIL'} {count} x {name}: {dict(answers)}", flush=True)
    except httpx.HTTPError as exc:
        print(f"FAIL the server stopped answering: {type(exc).__name__}")
        return 1
    finally:
        try:
            account.post("/users/me/delete", {"password": account.password})
        except httpx.HTTPError:
            print("     the test account could not be deleted")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

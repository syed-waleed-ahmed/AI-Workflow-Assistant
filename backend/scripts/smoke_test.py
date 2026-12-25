"""End-to-end smoke test against a running deployment.

    python scripts/smoke_test.py --base-url http://localhost:8000
    python scripts/smoke_test.py --base-url https://your-app.vercel.app   # through the frontend proxy

Against a deployment with PROXY_SHARED_SECRET set, use the frontend's URL: the API then accepts
sign-in and registration only through the frontend's proxy.

Walks the full user journey with two throwaway accounts: register, upload a generated dataset,
run a real analysis, read and export the report, sign out and back in, and check that a second
user cannot reach the first user's data. Both accounts are deleted at the end.

Exit code 0 means every step passed. The analysis step calls the real model, so it consumes
quota; pass --skip-analysis to check everything else.
"""

from __future__ import annotations

import argparse
import csv
import io
import random
import secrets
import sys
import time
from collections import defaultdict
from typing import Any

import httpx

API = "/api/v1"
CSRF_COOKIE = "awa_csrf"
REQUEST_TIMEOUT = 120  # seconds; a sleeping free-tier instance takes about a minute to wake
QUESTION = (
    "Analyze regional sales performance, identify underperforming regions, "
    "calculate revenue growth, and recommend actions."
)
Order = dict[str, str | int | float]


def make_orders(count: int = 600) -> list[Order]:
    """A small but realistic sales dataset, the same on every run."""
    rng = random.Random(42)  # noqa: S311 - test data, not security
    regions = [("North America", 1.0), ("Europe", 0.8), ("APAC", 0.6), ("LATAM", 0.3)]
    orders: list[Order] = []
    for index in range(count):
        month = rng.randint(1, 12)
        region, weight = rng.choice(regions)
        units = max(1, int(rng.gauss(20, 8) * weight * (1 + month / 24)))
        price = round(rng.uniform(80, 320), 2)
        orders.append(
            {
                "order_id": f"ORD-{index:05d}",
                "order_date": f"2025-{month:02d}-{rng.randint(1, 28):02d}",
                "region": region,
                "channel": rng.choice(["Online", "Retail", "Partner"]),
                "units": units,
                "unit_price": price,
                "revenue": round(units * price, 2),
            }
        )
    return orders


def to_csv(orders: list[Order]) -> bytes:
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(orders[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(orders)
    return out.getvalue().encode()


def highest_region_revenue(orders: list[Order]) -> float:
    totals: defaultdict[str, float] = defaultdict(float)
    for order in orders:
        totals[str(order["region"])] += float(order["revenue"])
    return round(max(totals.values()), 2)


class Account:
    """A user of the app. Sends the CSRF header the way the browser frontend does."""

    def __init__(self, base_url: str, label: str):
        self.label = label
        self.email = f"smoke-{label.lower()}-{secrets.token_hex(5)}@example.com"
        self.password = "Smoke-" + secrets.token_urlsafe(12)
        self.http = httpx.Client(base_url=base_url + API, timeout=REQUEST_TIMEOUT, follow_redirects=True)

    def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        token = self.http.cookies.get(CSRF_COOKIE)
        headers = {"X-CSRF-Token": token} if token else {}
        return self.http.request(method, path, headers=headers, **kwargs)

    def get(self, path: str, **params: str | int) -> httpx.Response:
        return self.request("GET", path, params=params)

    def post(self, path: str, body: dict[str, Any] | None = None) -> httpx.Response:
        return self.request("POST", path, json=body)

    def upload(self, filename: str, content: bytes, media_type: str = "text/csv") -> httpx.Response:
        return self.request("POST", "/datasets", files={"file": (filename, content, media_type)})

    def register(self) -> httpx.Response:
        return self.post(
            "/auth/register", {"email": self.email, "password": self.password, "name": f"Smoke {self.label}"}
        )

    def sign_in(self, password: str | None = None) -> httpx.Response:
        return self.post("/auth/login", {"email": self.email, "password": password or self.password})


class JourneyStopped(Exception):
    """A step failed that all later ones need."""


class Results:
    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0

    def check(self, name: str, passed: bool, detail: str = "") -> bool:
        if passed:
            self.passed += 1
            print(f"  PASS  {name}")
        else:
            self.failed += 1
            print(f"  FAIL  {name}  {detail}")
        return passed

    def status(self, name: str, response: httpx.Response, expected: int) -> bool:
        return self.check(name, response.status_code == expected, f"{response.status_code} {response.text[:300]}")

    def require(self, name: str, passed: bool, detail: str = "") -> None:
        if not self.check(name, passed, detail):
            raise JourneyStopped(name)


def check_health(results: Results, base_url: str) -> None:
    health = httpx.get(f"{base_url}{API}/health", timeout=REQUEST_TIMEOUT, follow_redirects=True)
    results.require(
        "health endpoint", health.status_code == 200 and health.json().get("status") == "ok", health.text[:200]
    )
    ready = httpx.get(f"{base_url}{API}/ready", timeout=REQUEST_TIMEOUT, follow_redirects=True)
    results.status("readiness (database, storage, model key)", ready, 200)


def register_accounts(results: Results, alice: Account, bob: Account) -> None:
    results.status("unauthenticated request is rejected", alice.get("/auth/me"), 401)
    registered = alice.register()
    results.require("register", registered.status_code == 201, registered.text[:300])
    results.status("register second user", bob.register(), 201)


def check_rejected_uploads(results: Results, alice: Account) -> None:
    without_token = alice.http.post("/datasets", files={"file": ("x.csv", b"a,b\n1,2\n")})
    results.status("state-changing request without CSRF token is rejected", without_token, 403)
    program = alice.upload("payload.exe", b"MZ\x90\x00binary", "application/octet-stream")
    results.status("disallowed file type is rejected", program, 422)

    # A path-traversal filename never becomes a path. Hosting providers' edge firewalls (Render,
    # Vercel) block it with their own 403 before it reaches the API; without them the API stores
    # the file under the bare name.
    traversal = alice.upload("../../etc/passwd.csv", b"a,b\n1,2\n")
    stored = traversal.json() if traversal.status_code == 201 else {}
    results.check(
        "path-traversal filename is neutralised",
        traversal.status_code == 403 or stored.get("original_filename") == "passwd.csv",
        f"{traversal.status_code} {traversal.text[:200]}",
    )
    if stored:
        alice.request("DELETE", f"/datasets/{stored['id']}")


def upload_datasets(results: Results, alice: Account, base_url: str, orders: list[Order]) -> str:
    """Upload the orders through the session, and a small table with an upload ticket. Returns the orders' id."""
    uploaded = alice.upload("sales smoke.csv", to_csv(orders))
    results.require("upload CSV", uploaded.status_code == 201, uploaded.text[:300])
    dataset = uploaded.json()
    columns = dataset["profile"]["columns"]
    results.check("dataset profiled", dataset["row_count"] == len(orders) and len(columns) == len(orders[0]))
    kinds = {column["name"]: column["kind"] for column in columns}
    results.check(
        "column types inferred",
        kinds.get("order_date") == "datetime" and kinds.get("revenue") == "numeric",
        str(kinds),
    )

    ticket = alice.post("/datasets/upload-ticket").json().get("ticket", "")
    direct = httpx.post(
        f"{base_url}{API}/datasets",
        headers={"Authorization": f"Bearer {ticket}"},
        files={"file": ("ticket upload.csv", b"city,sales\nOslo,10\nRome,20\nLima,30\n", "text/csv")},
        timeout=REQUEST_TIMEOUT,
    )
    results.status("upload with upload ticket (no cookies)", direct, 201)
    return str(dataset["id"])


def check_dataset(results: Results, alice: Account, bob: Account, dataset_id: str) -> None:
    preview = alice.get(f"/datasets/{dataset_id}/preview", limit=5)
    results.check(
        "dataset preview", preview.status_code == 200 and len(preview.json()["rows"]) == 5, preview.text[:200]
    )
    suggestions = alice.get(f"/datasets/{dataset_id}/suggestions")
    results.check(
        "suggested questions",
        suggestions.status_code == 200 and len(suggestions.json()["questions"]) >= 2,
        suggestions.text[:200],
    )

    results.status("other user cannot read the dataset", bob.get(f"/datasets/{dataset_id}"), 404)
    results.status("other user cannot delete the dataset", bob.request("DELETE", f"/datasets/{dataset_id}"), 404)
    queued = bob.post("/analyses", {"dataset_id": dataset_id, "question": QUESTION})
    results.status("other user cannot analyse the dataset", queued, 404)


def wait_for_analysis(alice: Account, analysis_id: str, timeout: int) -> tuple[dict[str, Any], list[str]]:
    """Follow a run until it ends or the time is up. Returns its last state and the progress it reported."""
    deadline = time.monotonic() + timeout
    last_event = 0
    labels: list[str] = []
    while True:
        state = alice.get(f"/analyses/{analysis_id}/events", after=last_event).json()
        for event in state["events"]:
            last_event = event["id"]
            if (event.get("detail") or {}).get("state") != "running":
                labels.append(event["label"])
                print(f"        · {event['label']}")
        if state["status"] in ("completed", "failed", "cancelled") or time.monotonic() >= deadline:
            return state, labels
        time.sleep(2)


def run_analysis(results: Results, alice: Account, bob: Account, dataset_id: str, timeout: int) -> str:
    """Ask the question and wait for the answer. Returns the id of the report."""
    queued = alice.post("/analyses", {"dataset_id": dataset_id, "question": QUESTION})
    results.require("queue analysis", queued.status_code == 202, queued.text[:300])
    analysis_id = queued.json()["id"]
    started = time.monotonic()
    state, labels = wait_for_analysis(alice, analysis_id, timeout)
    results.require(
        f"analysis completed ({time.monotonic() - started:.0f}s)",
        state["status"] == "completed",
        f"status={state['status']} error={state.get('error')}",
    )
    results.check("progress events were reported", len(labels) >= 4, str(labels))
    results.status("other user cannot read the analysis", bob.get(f"/analyses/{analysis_id}"), 404)

    messages = alice.get(f"/analyses/{analysis_id}").json()["messages"]
    report_id = next((message["report_id"] for message in messages if message["role"] == "assistant"), None)
    results.require("analysis has a report", bool(report_id))
    return str(report_id)


def check_report(results: Results, report: dict[str, Any], orders: list[Order]) -> None:
    results.check(
        "report has summary, metrics and findings",
        bool(report["executive_summary"] and report["findings"] and report["key_metrics"]),
    )
    results.check("report has computed evidence", len(report["methodology"]) >= 1)
    results.check(
        "report has chart data from tools",
        any(visual["chart"]["data"] for visual in report["visualizations"]),
        "no visualizations",
    )
    verification = report["verification"]
    results.check(
        f"figures verified ({verification['status']}, {verification['numbers_checked']} checked)",
        verification["numbers_checked"] > 0,
    )

    # An independent check: the evidence must hold the total that plain Python gives for the best region.
    expected = highest_region_revenue(orders)
    values = [
        value for record in report["methodology"] if record["table"] for row in record["table"]["rows"] for value in row
    ]
    results.check(
        f"evidence matches an independent recomputation (top region revenue {expected:,.2f})",
        any(isinstance(value, int | float) and abs(value - expected) < 0.01 for value in values),
    )


def check_exports(results: Results, alice: Account, bob: Account, report_id: str, report: dict[str, Any]) -> None:
    export = f"/reports/{report_id}/export"
    results.status("other user cannot read the report", bob.get(f"/reports/{report_id}"), 404)
    results.status("other user cannot export the report", bob.get(export, format="pdf"), 404)

    for name, file_format, signature in (("Markdown", "md", b"# "), ("PDF", "pdf", b"%PDF"), ("Excel", "xlsx", b"PK")):
        exported = alice.get(export, format=file_format)
        results.check(
            f"export {name}",
            exported.status_code == 200 and exported.content.startswith(signature),
            str(exported.status_code),
        )
    table_id = next((record["id"] for record in report["methodology"] if record["table"]), None)
    if table_id:
        exported = alice.get(export, format="csv", evidence_id=table_id)
        results.check(
            "export CSV table", exported.status_code == 200 and "," in exported.text, str(exported.status_code)
        )


def check_persistence(results: Results, alice: Account) -> None:
    alice.post("/auth/logout")
    results.status("signed out: reports are not accessible", alice.get("/reports"), 401)
    results.status("sign in again", alice.sign_in(), 200)
    for name, path, expected in (("report", "/reports", 1), ("datasets", "/datasets", 2)):
        listing = alice.get(path)
        results.check(
            f"{name} persisted across sessions",
            listing.status_code == 200 and listing.json()["total"] == expected,
            listing.text[:200],
        )


def delete_accounts(results: Results, *accounts: Account) -> None:
    for account in accounts:
        account.sign_in()
        deleted = account.post("/users/me/delete", {"password": account.password})
        results.status(f"cleanup: delete {account.email.split('@')[0]}", deleted, 204)


def walk_journey(results: Results, base_url: str, *, skip_analysis: bool, timeout: int) -> None:
    alice, bob = Account(base_url, "A"), Account(base_url, "B")
    orders = make_orders()
    check_health(results, base_url)
    register_accounts(results, alice, bob)
    try:
        check_rejected_uploads(results, alice)
        dataset_id = upload_datasets(results, alice, base_url, orders)
        check_dataset(results, alice, bob, dataset_id)
        if not skip_analysis:
            report_id = run_analysis(results, alice, bob, dataset_id, timeout)
            report = alice.get(f"/reports/{report_id}").json()["content"]
            check_report(results, report, orders)
            check_exports(results, alice, bob, report_id, report)
            check_persistence(results, alice)
        listing = bob.get("/datasets")
        results.check(
            "other user's dataset list is empty",
            listing.status_code == 200 and listing.json()["total"] == 0,
            listing.text[:200],
        )
        results.status("wrong password is rejected", alice.sign_in("wrong-password-123"), 401)
    finally:
        delete_accounts(results, alice, bob)


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--base-url", default="http://localhost:8000")
    parser.add_argument("--skip-analysis", action="store_true")
    parser.add_argument("--timeout", type=int, default=600, help="Seconds to wait for the analysis.")
    args = parser.parse_args()

    print(f"Target: {args.base_url}")
    results = Results()
    try:
        walk_journey(results, args.base_url.rstrip("/"), skip_analysis=args.skip_analysis, timeout=args.timeout)
    except JourneyStopped as exc:
        print(f"\nStopped after '{exc}'.")
    print(f"\n{results.passed} passed, {results.failed} failed")
    return 1 if results.failed else 0


if __name__ == "__main__":
    sys.exit(main())

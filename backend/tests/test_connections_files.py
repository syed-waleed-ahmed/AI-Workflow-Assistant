"""Files from web addresses: names, formats and sign-ins."""

from __future__ import annotations

import base64
import io
import socket
from contextlib import suppress

import pandas as pd
import pytest

from app.connections.details import ANY_DETAILS, Details
from app.connections.http_source import fetch_file
from app.utils.file_validation import OLE_MAGIC, ZIP_MAGIC, parse_upload
from app.workflows.errors import StepError, TransientError
from tests.local_servers import Internet, answer, drip, read_request

CSV = b"region,revenue\nNorth,10\nSouth,20\n"
URL = "https://files.example.com/reports/sales.csv"


@pytest.fixture
def internet():
    world = Internet()
    yield world
    world.close()


def fetch(internet: Internet, url: str = URL, details: Details | None = None, **options):
    return fetch_file(url, details, **{"max_bytes": 100_000, "network": internet.network, "seconds": 5.0} | options)


def login(**login: str) -> Details:
    return ANY_DETAILS.validate_python({"kind": "http", "host": "files.example.com", "login": login})


def parse(name: str, content: bytes) -> pd.DataFrame:
    return parse_upload(name, content, sheet=None, max_rows=100, max_columns=10, max_cells=1000).frame


def workbook() -> bytes:
    buffer = io.BytesIO()
    pd.DataFrame({"region": ["North"], "revenue": [10]}).to_excel(buffer, index=False)
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("path", "headers", "name"),
    [
        ("/reports/sales.csv", {}, "sales.csv"),
        ("/reports/sales.TSV?token=1", {}, "sales.TSV"),
        ("/export?format=csv", {}, "export.csv"),
        ("/export.php", {}, "export.csv"),
        ("/reports/Sales%202026.csv", {}, "Sales 2026.csv"),
        ("/", {}, "files.example.csv"),
        ("/x", {"Content_Disposition": 'attachment; filename="sales june.csv"'}, "sales june.csv"),
        ("/x", {"Content_Disposition": "attachment; filename=sales.csv; size=10"}, "sales.csv"),
        ("/x", {"Content_Disposition": "attachment; filename*=UTF-8''Umsatz%20M%C3%A4rz.csv"}, "Umsatz März.csv"),
        ("/x", {"Content_Disposition": 'attachment; filename="../../etc/passwd"'}, "passwd.csv"),
        ("/x", {"Content_Disposition": "attachment"}, "x.csv"),
        ("/x", {"Content_Disposition": "attachment; filename*0=a; filename*=b"}, "x.csv"),
        ("/x", {"Content_Disposition": "attachment; filename*=%00''a"}, "x.csv"),
        ("/sales.csv", {"Content_Type": "application/octet-stream"}, "sales.csv"),
        ("/" + "a" * 400 + ".csv", {}, "a" * 150 + ".csv"),
    ],
)
def test_the_name_of_a_text_file(internet, path, headers, name):
    internet.add("files.example.com", answer(body=CSV, **headers))
    fetched = fetch(internet, f"https://files.example.com{path}")
    assert fetched.filename == name
    assert list(parse(*fetched).columns) == ["region", "revenue"]


def test_the_content_decides_about_excel(internet):
    content = workbook()
    internet.add("files.example.com", answer(body=content), answer(body=content, Content_Type="text/csv"))
    for _ in range(2):
        fetched = fetch(internet)
        assert fetched.filename == "sales.xlsx" and parse(*fetched)["revenue"].tolist() == [10]
    assert content.startswith(ZIP_MAGIC)
    internet.add("files.example.com", answer(body=OLE_MAGIC + b"rest"))
    assert fetch(internet, "https://files.example.com/old").filename == "old.xls"


def test_the_name_comes_from_where_the_redirects_end(internet):
    internet.add("files.example.com", answer(302, Location="https://other.example.com/files/june.csv"))
    internet.add("other.example.com", answer(body=CSV))
    assert fetch(internet).filename == "june.csv"


@pytest.mark.parametrize(
    ("body", "kind", "said"),
    [
        (b"<!DOCTYPE html><html><body>Sign in</body></html>", "text/html", "web page"),
        (b"\xef\xbb\xbf\n <html lang='en'>", "text/csv", "web page"),
        (b"%PDF-1.7 ...", "application/octet-stream", "PDF"),
        (b'{"error": "expired"}', "application/json", "JSON"),
        (b"\x89PNG\r\n\x1a\n\0\0\0", "image/png", "does not lead to a CSV"),
        (b"", "text/csv", "empty"),
    ],
)
def test_what_is_not_a_table_is_named(internet, body, kind, said):
    internet.add("files.example.com", answer(body=body, Content_Type=kind))
    with pytest.raises(StepError, match=said):
        fetch(internet)


@pytest.mark.parametrize(
    ("status", "error", "said"),
    [
        (401, StepError, "refused access"),
        (403, StepError, "It may need a connection"),
        (404, StepError, "no file"),
        (410, StepError, "no file"),
        (400, StepError, "did not give a file"),
        (204, StepError, "did not give a file"),
        (304, StepError, "did not give a file"),
        (408, TransientError, "at the moment"),
        (429, TransientError, "at the moment"),
        (500, TransientError, "at the moment"),
        (503, TransientError, "at the moment"),
    ],
)
def test_what_a_status_means(internet, status, error, said):
    internet.add("files.example.com", answer(status, b"" if status in (204, 304) else b"internal text"))
    with pytest.raises(error, match=said) as caught:
        fetch(internet)
    assert "internal text" not in str(caught.value)


def test_a_broken_download_may_be_tried_again(internet):
    def half(client: socket.socket) -> None:
        read_request(client)
        client.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nregion")

    internet.add("files.example.com", half, drip(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n"))
    with pytest.raises(TransientError, match="ended before"):
        fetch(internet)
    with pytest.raises(TransientError, match="ended before"):
        fetch(internet, seconds=0.5)


def test_a_file_above_the_limit(internet):
    internet.add("files.example.com", answer(body=b"x" * 100_001))
    with pytest.raises(StepError, match="limit"):
        fetch(internet)


# ---------------------------------------------------------------- sign-in


@pytest.mark.parametrize(
    ("details", "header"),
    [
        (login(type="bearer", token="t0ken"), b"Authorization: Bearer t0ken\r\n"),
        (
            login(type="basic", user="ann", password="p:ä"),
            b"Authorization: Basic " + base64.b64encode("ann:p:ä".encode()) + b"\r\n",
        ),
        (login(type="header", name="X-API-Key", value="k3y"), b"X-API-Key: k3y\r\n"),
    ],
)
def test_each_kind_of_sign_in(internet, details, header):
    server = internet.add("files.example.com", answer(body=CSV))
    fetch(internet, details=details)
    assert header in server.requests[0]


@pytest.mark.parametrize(
    "elsewhere",
    [
        "https://other.example.com/file.csv",
        "https://files.example.com:8443/file.csv",
        "https://files.example.com.other.example.com/file.csv",
    ],
)
def test_the_sign_in_stays_on_its_server(internet, elsewhere):
    first = internet.add("files.example.com", answer(302, Location=elsewhere), answer(body=CSV))
    second = internet.add("other.example.com", answer(302, Location="https://files.example.com/back.csv"))
    internet.name("files.example.com.other.example.com", [internet.address_of("other.example.com")])
    details = login(type="header", name="X-API-Key", value="s3cret")
    with suppress(StepError):  # there is no certificate for the third name
        fetch(internet, details=details)
    assert b"s3cret" in first.requests[0]
    everything = first.requests[1:] if ":8443" in elsewhere else second.requests
    assert all(b"s3cret" not in request for request in everything)


def test_the_sign_in_is_used_again_when_a_redirect_comes_back(internet):
    first = internet.add(
        "files.example.com", answer(302, Location="https://other.example.com/x"), answer(body=CSV, Content_Type="x/y")
    )
    second = internet.add("other.example.com", answer(302, Location="https://files.example.com/back.csv"))
    fetch(internet, details=login(type="bearer", token="s3cret"))
    assert [b"s3cret" in request for request in first.requests + second.requests] == [True, True, False]


@pytest.mark.parametrize(
    "url",
    [
        "http://files.example.com/sales.csv",
        "https://other.example.com/sales.csv",
        "https://files.example.com:8443/sales.csv",
        "https://files.example.com.other.example.com/sales.csv",
    ],
)
def test_a_connection_is_refused_for_another_address(internet, url):
    server = internet.add("files.example.com", answer(body=CSV))
    internet.add("other.example.com", answer(body=CSV))
    with pytest.raises(StepError, match=r"belongs to https://files\.example\.com") as caught:
        fetch(internet, url, details=login(type="bearer", token="s3cret"))
    assert server.connections == 0 and "s3cret" not in str(caught.value)


def test_a_refused_sign_in_and_another_kind_of_connection(internet):
    internet.add("files.example.com", answer(401))
    with pytest.raises(StepError, match="Check the sign-in details"):
        fetch(internet, details=login(type="bearer", token="s3cret"))
    slack = ANY_DETAILS.validate_python(
        {"kind": "slack", "url": "https://hooks.slack.com/services/T1/B1/x1", "label": "#sales"}
    )
    with pytest.raises(StepError, match="not a sign-in"):
        fetch(internet, details=slack)

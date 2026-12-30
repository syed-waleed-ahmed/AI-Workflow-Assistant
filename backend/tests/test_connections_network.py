"""Where this server connects to, and how much it reads there."""

from __future__ import annotations

import gzip
import socket
import time
import traceback
import zlib

import httpx
import pytest

from app.connections import http_client
from app.connections.http_client import Broken, parse_url, reach, request
from app.connections.network import INTERNET, Deadline, Network, is_public
from app.workflows.errors import StepError, TransientError
from tests.local_servers import Internet, answer, drip, read_request

FILES = httpx.URL("https://files.example.com/data.csv")


@pytest.fixture
def internet():
    world = Internet()
    yield world
    world.close()


def get(internet: Internet, url: httpx.URL | str = FILES, **options):
    settings = {"seconds": 5.0, "max_bytes": 1000, "follow": True, "network": internet.network} | options
    return request("GET", httpx.URL(url), **settings)


# ---------------------------------------------------------------- addresses


@pytest.mark.parametrize("address", ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "2a00:1450:4001:81b::200e"])
def test_public_addresses_are_allowed(address):
    assert is_public(address)


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "0.0.0.0",  # noqa: S104 - refused, not listened on
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "192.0.0.1",
        "192.0.2.1",
        "198.18.0.1",
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
        "168.63.129.16",  # Azure's own services, seen from a machine there
        "::1",
        "::",
        "::ffff:127.0.0.1",
        "::ffff:93.184.216.34",
        "::127.0.0.1",
        "64:ff9b::7f00:1",
        "64:ff9b::a9fe:a9fe",
        "64:ff9b:1::1",
        "2002:7f00:1::",
        "2001:0:4136:e378:8000:63bf:3fff:fdd2",
        "2001:db8::1",
        "fe80::1",
        "fe80::1%eth0",
        "fec0::1",
        "fc00::1",
        "fd00:ec2::254",
        "ff02::1",
        "5f00::1",
        "not an address",
    ],
)
def test_every_other_address_is_refused(address):
    assert not is_public(address)
    network = Network(look_up=lambda host, port: [address])
    with pytest.raises(StepError, match="no public server"):
        network.find("inside.example.com", 443, Deadline(5))


@pytest.mark.parametrize(
    "host",
    [
        "2130706433",
        "0x7f000001",
        "0x7f.1",
        "0177.0.0.1",
        "127.1",
        "127.0.0.1",
        "017700000001",
        "0",
        "169.254.169.254",
        "0xa9fea9fe",
        "[::1]",
        "[::ffff:169.254.169.254]",
        "[::ffff:a9fe:a9fe]",
        "1.2.3.4.5",
        "93.184.216.034",
    ],
)
def test_an_address_in_place_of_a_name_is_never_looked_up(host):
    """The lookup of the operating system would read most of these as 127.0.0.1."""

    def look_up(host: str, port: int) -> list[str]:
        raise AssertionError("looked up")

    with pytest.raises(StepError):
        request("GET", parse_url(f"http://{host}/"), seconds=5, max_bytes=10, network=Network(look_up=look_up))


def test_the_same_refusals_hold_without_any_replacement():
    for url in ("http://localhost:8000/", "http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/"):
        with pytest.raises(StepError, match="no public server"):
            request("GET", httpx.URL(url), seconds=5, max_bytes=10, network=INTERNET)


def test_one_private_address_refuses_the_whole_name(internet):
    server = internet.add("files.example.com", answer(body=b"never"))
    public = internet.address_of("files.example.com")
    for answers in ([public, "10.0.0.1"], ["10.0.0.1", public], [public, "::ffff:10.0.0.1"], []):
        internet.name("files.example.com", answers)
        with pytest.raises(StepError, match="no public server"):
            get(internet)
    assert server.connections == 0


def test_a_second_answer_cannot_change_the_address(internet):
    """DNS rebinding: a harmless address for the check and an internal one for the connection."""
    server = internet.add("files.example.com", answer(body=b"a,b"))
    public = internet.address_of("files.example.com")
    internet.name("files.example.com", [public], ["127.0.0.1"])
    assert get(internet).content == b"a,b"
    assert internet.lookups == ["files.example.com"] and internet.reached == [public]
    assert b"Host: files.example.com\r\n" in server.requests[0]


def test_a_new_answer_for_a_redirect_is_checked_again(internet):
    server = internet.add("files.example.com", answer(302, Location="/again"), answer(body=b"never"))
    internet.name("files.example.com", [internet.address_of("files.example.com")], ["127.0.0.1"])
    with pytest.raises(StepError, match="no public server"):
        get(internet)
    assert server.connections == 1


def test_the_next_address_is_tried_when_the_first_is_silent(internet):
    internet.add("files.example.com", answer(body=b"a,b"))
    public = internet.address_of("files.example.com")
    internet.name("files.example.com", ["93.184.216.99", public])
    assert get(internet).content == b"a,b"


def test_both_kinds_of_addresses_get_their_turn():
    """A host without a way out for IPv6 would otherwise find no server that has many of them."""
    six = [f"2606:4700::{number}" for number in range(1, 7)]
    for found, tried in (
        ([*six, "8.8.8.8"], [six[0], "8.8.8.8", six[1], six[2]]),
        (["8.8.8.8", "8.8.4.4", *six], ["8.8.8.8", six[0], "8.8.4.4", six[1]]),
        (["8.8.8.8", "8.8.8.8", "8.8.4.4"], ["8.8.8.8", "8.8.4.4"]),
    ):
        network = Network(look_up=lambda host, port, found=found: found)
        assert network.find("files.example.com", 443, Deadline(5)) == [(address, 443) for address in tried]


def test_a_missing_name_and_an_internal_one_cannot_be_told_apart(internet):
    internet.name("db.internal.example.com", ["10.0.0.5"])
    texts = set()
    for host in ("db.internal.example.com", "missing.example.com"):
        with pytest.raises(StepError) as caught:
            get(internet, f"https://{host}/")
        texts.add(str(caught.value).replace(host, ""))
    assert len(texts) == 1


def test_a_lookup_that_hangs_or_fails_for_now(monkeypatch):
    def hang(host: str, port: int) -> list[str]:
        time.sleep(3)
        return []

    started = time.monotonic()
    with pytest.raises(TransientError, match="in time"):
        Network(look_up=hang).find("slow.example.com", 443, Deadline(0.1))
    assert time.monotonic() - started < 2

    def busy(host: str, port: int) -> list[str]:
        raise socket.gaierror(socket.EAI_AGAIN, "try again")

    with pytest.raises(TransientError, match="at the moment"):
        Network(look_up=busy).find("busy.example.com", 443, Deadline(5))


@pytest.mark.parametrize("port", [0, 22, 25, 79, 81, 445, 1023, 65536])
def test_ports_of_other_services_are_refused(port):
    with pytest.raises(StepError, match="cannot be used"):
        INTERNET.find("example.com", port, Deadline(5))


@pytest.mark.parametrize(
    "url",
    [
        "",
        "data.csv",
        "//files.example.com/data.csv",
        "ftp://files.example.com/data.csv",
        "file:///etc/passwd",
        "gopher://files.example.com/",
        "https://",
        "https:///data.csv",
        "https://user:pw-in-url@files.example.com/",
        "https://pw-in-url@files.example.com/",
        "https://fi%6ces.example.com/",
        "https://files..example.com/",
        "https://files.example.com./",
        "https://files.example.com\\@127.0.0.1/",
        "https://127.0.0.1#@files.example.com/pw-in-url\r\nX: 1",
        "https://[fe80::1%25eth0]/",
        "https://[pw-in-url/",
    ],
)
def test_other_kinds_of_addresses_are_refused_without_quoting_them(url):
    with pytest.raises(StepError) as caught:
        parse_url(url)
    assert "pw-in-url" not in str(caught.value)


# ---------------------------------------------------------------- redirects


def test_redirects_are_followed_within_a_limit(internet):
    hops = [answer(302, Location=f"/{number}") for number in range(3)]
    internet.add("files.example.com", *hops, answer(body=b"a,b"))
    reply = get(internet)
    assert reply.content == b"a,b" and str(reply.url) == "https://files.example.com/2"

    internet.add("other.example.com", *[answer(302, Location="/again")] * 5)
    with pytest.raises(StepError, match="more than 3 times"):
        get(internet, "https://other.example.com/")


@pytest.mark.parametrize(
    "location",
    [
        "http://169.254.169.254/latest/meta-data/",
        "https://127.0.0.1/",
        "https://[::1]/",
        "https://2130706433/",
        "https://inside.example.com/",
        "http://files.example.com/",
        "file:///etc/passwd",
        "https://user:password@files.example.com/",
        "https://files.example.com:22/",
        'http:////"[',
        "https://[",
    ],
)
def test_a_redirect_goes_through_the_same_checks(internet, location):
    server = internet.add("files.example.com", answer(302, Location=location), answer(body=b"never"))
    internet.name("inside.example.com", ["192.168.0.1"])
    with pytest.raises(StepError):
        get(internet)
    assert server.connections == 1


def test_a_redirect_is_not_followed_unless_asked_for(internet):
    server = internet.add("files.example.com", answer(302, Location="https://other.example.com/"))
    assert get(internet, follow=False).status == 302
    assert server.connections == 1 and internet.lookups == ["files.example.com"]


def test_the_environment_cannot_put_a_proxy_in_between(internet, monkeypatch):
    for name in ("HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")
    monkeypatch.setenv("SSL_CERT_FILE", "missing.pem")
    internet.add("files.example.com", answer(body=b"a,b"))
    assert get(internet).content == b"a,b"


# ---------------------------------------------------------------- certificates


def test_the_certificate_has_to_belong_to_the_name(internet):
    server = internet.add("uncertified.example.com", answer(body=b"never"))
    with pytest.raises(StepError, match="certificate"):
        get(internet, "https://uncertified.example.com/")
    with pytest.raises(StepError, match="certificate"):
        reach(httpx.URL("https://uncertified.example.com/"), network=internet.network)
    assert server.requests == []


def test_reach_sends_no_request(internet):
    server = internet.add("files.example.com", answer(body=b"never"))
    reach(FILES, network=internet.network)
    time.sleep(0.2)  # for the server to read what may have been sent
    assert server.connections == 1 and not any(server.requests)
    internet.name("other.example.com", ["93.184.216.99"])
    with pytest.raises(TransientError, match="cannot be reached"):
        reach(httpx.URL("https://other.example.com/"), network=internet.network)


# ---------------------------------------------------------------- size and time


def test_the_size_is_counted_while_receiving(internet):
    exactly = b"x" * 1000
    internet.add("files.example.com", answer(body=exactly), answer(body=exactly + b"x"))
    assert get(internet).content == exactly
    with pytest.raises(StepError, match="limit"):
        get(internet)


def test_a_body_that_never_ends_is_cut_at_the_limit(internet):
    start = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
    internet.add("files.example.com", drip(start, b"400\r\n" + b"x" * 1024 + b"\r\n", every=0))
    with pytest.raises(StepError, match="limit"):
        get(internet, max_bytes=100_000)
    internet.add("files.example.com", drip(b"HTTP/1.1 200 OK\r\n\r\n", b"x" * 1024, every=0))
    with pytest.raises(StepError, match="limit"):
        get(internet, max_bytes=100_000)


def test_a_packed_answer_is_counted_unpacked(internet, monkeypatch):
    bomb = gzip.compress(b"\0" * 50_000_000)
    assert len(bomb) < 60_000
    internet.add("files.example.com", answer(body=bomb, Content_Encoding="gzip"))
    largest, original = 0, zlib.decompressobj

    class Watched:
        def __init__(self, wbits: int) -> None:
            self._inner = original(wbits)

        def decompress(self, data: bytes, most: int) -> bytes:
            nonlocal largest
            unpacked = self._inner.decompress(data, most)
            largest = max(largest, len(unpacked))
            return unpacked

        def __getattr__(self, name: str):
            return getattr(self._inner, name)

    monkeypatch.setattr(http_client.zlib, "decompressobj", Watched)
    with pytest.raises(StepError, match="limit"):
        get(internet, max_bytes=100_000)
    assert 0 < largest <= 100_001


def test_packed_answers(internet):
    two_parts = gzip.compress(b"a,b\n") + gzip.compress(b"1,2\n")
    internet.add(
        "files.example.com",
        answer(body=two_parts, Content_Encoding="gzip"),
        answer(body=gzip.compress(b"a,b\n" * 100)[:-9], Content_Encoding="gzip"),
        answer(body=b"not packed", Content_Encoding="gzip"),
        answer(body=b"??", Content_Encoding="br"),
    )
    assert get(internet).content == b"a,b\n1,2\n"
    for said in ("damaged", "damaged", "not supported"):
        with pytest.raises(StepError, match=said):
            get(internet)


@pytest.mark.parametrize(
    "start",
    [b"", b"HTTP/1.1 200 OK\r\nX-Header: ", b"HTTP/1.1 200 OK\r\nContent-Length: 900\r\n\r\n"],
    ids=["status line", "headers", "body"],
)
def test_a_server_that_only_drips_runs_into_the_time_limit(internet, start):
    internet.add("files.example.com", drip(start))
    started = time.monotonic()
    with pytest.raises(Broken):
        get(internet, seconds=0.5)
    assert time.monotonic() - started < 3


def test_the_time_limit_covers_all_redirects_together(internet):
    def slowly(client: socket.socket) -> None:
        read_request(client)
        time.sleep(0.3)
        client.sendall(answer(302, Location="/again"))

    internet.add("files.example.com", *[slowly] * 4)
    started = time.monotonic()
    with pytest.raises((Broken, TransientError)):
        get(internet, seconds=0.5)
    assert time.monotonic() - started < 2


def test_a_silent_server_and_one_that_hangs_up(internet):
    def silent(client: socket.socket) -> None:
        time.sleep(2)

    internet.add("files.example.com", silent, lambda client: read_request(client), b"nonsense")
    with pytest.raises(Broken):
        get(internet, seconds=0.5)
    for _ in range(2):
        with pytest.raises(Broken):
            get(internet)
    # Not encrypted at all, although the address says https.
    internet.add("other.example.com", lambda client: client.sendall(answer(body=b"plain")), tls=False)
    with pytest.raises(TransientError, match="No secure connection"):
        get(internet, "https://other.example.com/")
    internet.name("files.example.com", ["93.184.216.99"])
    with pytest.raises(TransientError, match="cannot be reached"):
        get(internet)


# ---------------------------------------------------------------- credentials


def test_credentials_are_asked_for_at_every_address(internet):
    first = internet.add("files.example.com", answer(302, Location="https://other.example.com/x"))
    second = internet.add("other.example.com", answer(body=b"a,b"))

    def credentials(url: httpx.URL) -> dict[str, str]:
        return {"Authorization": "Bearer s3cret"} if url.host == "files.example.com" else {}

    assert get(internet, credentials=credentials).content == b"a,b"
    assert b"s3cret" in first.requests[0] and b"s3cret" not in second.requests[0]


def test_an_error_never_quotes_a_header(internet):
    internet.add("files.example.com", answer())
    broken = {"Authorization": "Bearer s3cret\r\nX: 1"}
    with pytest.raises(StepError) as caught:
        get(internet, credentials=lambda url: broken)
    assert "s3cret" not in "".join(traceback.format_exception(caught.value))

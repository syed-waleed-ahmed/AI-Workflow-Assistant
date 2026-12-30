"""The one HTTP client for addresses that a user can choose.

It is a thin layer on httpcore, the engine of httpx, because only httpcore has a public place to
decide how a connection is opened (`network_backend`). Every connection goes through `_Backend`, so
the rules of `network` hold for the first address and for every redirect. The name stays in the
`Host` header and in the check of the certificate.

Nothing is taken from the environment: no proxy, no certificates, no `.netrc`. No cookies are kept.
"""

from __future__ import annotations

import ssl
import zlib
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import suppress
from typing import NamedTuple

import httpcore
import httpx

from app.connections.network import CONNECT_SECONDS, INTERNET, Deadline, Network, is_host, not_reached
from app.workflows.errors import StepError, TransientError

# The longest wait for the next piece of an answer, within the time for the whole request.
IDLE_SECONDS = 30.0
MAX_REDIRECTS = 3
_REDIRECTS = (301, 302, 303, 307, 308)
_PIECE = 64 * 1024
_ERROR_TEXT = 8 * 1024

HeadersFor = Callable[[httpx.URL], Mapping[str, str]]


class Broken(Exception):
    """The request had left when the connection ended or the time was over."""


class Reply(NamedTuple):
    status: int
    headers: httpx.Headers
    url: httpx.URL  # where the answer came from, after redirects
    content: bytes


class _Stream(httpcore.NetworkStream):
    """A connection on which no read or write lasts longer than the time that is left.

    The limits of httpcore are for one read. A server that sends a byte now and then would keep
    them all.
    """

    def __init__(self, inner: httpcore.NetworkStream, deadline: Deadline) -> None:
        self._inner, self._deadline = inner, deadline

    def _left(self, timeout: float | None, too_late: type[Exception]) -> float:
        left = self._deadline.left(timeout)
        if left <= 0:
            raise too_late("The time for the request is over.")
        return left

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self._inner.read(max_bytes, self._left(timeout, httpcore.ReadTimeout))

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        for start in range(0, len(buffer), _PIECE):
            self._inner.write(buffer[start : start + _PIECE], self._left(timeout, httpcore.WriteTimeout))

    def close(self) -> None:
        self._inner.close()

    def start_tls(
        self, ssl_context: ssl.SSLContext, server_hostname: str | None = None, timeout: float | None = None
    ) -> httpcore.NetworkStream:
        left = self._left(timeout, httpcore.ConnectTimeout)
        return _Stream(self._inner.start_tls(ssl_context, server_hostname, left), self._deadline)

    def get_extra_info(self, info: str) -> object:
        return self._inner.get_extra_info(info)


class _Backend(httpcore.NetworkBackend):
    def __init__(self, network: Network, deadline: Deadline) -> None:
        self._network, self._deadline = network, deadline
        self._sockets = httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        for address, address_port in self._network.find(host, port, self._deadline):
            left = self._deadline.left(timeout)
            if left <= 0:
                break
            with suppress(httpcore.ConnectError, httpcore.ConnectTimeout):
                return _Stream(self._sockets.connect_tcp(address, address_port, left), self._deadline)
        raise not_reached(host)


def _pool(network: Network, deadline: Deadline) -> httpcore.ConnectionPool:
    return httpcore.ConnectionPool(
        ssl_context=network.trust(), network_backend=_Backend(network, deadline), max_connections=1
    )


def parse_url(text: str) -> httpx.URL:
    """A complete web address. Raises `StepError`, which never quotes the address: it may hold a password."""
    try:
        url = httpx.URL(text.strip())
        url.raw_host.decode("ascii")
    except (httpx.InvalidURL, UnicodeError, ValueError):
        raise StepError("This is not a complete web address.") from None
    if url.scheme not in ("http", "https") or not url.raw_host:
        raise StepError("A web address starts with https:// or http://.")
    if not is_host(host_of(url)):
        raise StepError("The name of the server in this address is not valid.")
    if url.userinfo:
        raise StepError("The address contains a user name or password. Use a connection that holds it.")
    return url


def _next_url(url: httpx.URL, location: str) -> httpx.URL:
    try:
        target = parse_url(str(url.join(location)))
    except (httpx.InvalidURL, StepError):
        raise StepError("The address forwards to a place that is not a web address.") from None
    if url.scheme == "https" and target.scheme != "https":
        raise StepError("The address forwards from a secure connection to one that is not encrypted.")
    return target


def host_of(url: httpx.URL) -> str:
    return url.raw_host.decode("ascii")


def port_of(url: httpx.URL) -> int:
    if url.port is not None:
        return url.port
    return 443 if url.scheme == "https" else 80


def _too_large(max_bytes: int) -> StepError:
    return StepError(f"The answer is larger than {max_bytes / 1024 / 1024:.0f} MB, which is the limit.")


def _unpacked(pieces: Iterator[bytes], max_bytes: int) -> Iterator[bytes]:
    """Unpack gzip without ever holding more than the limit, however small the packed answer is."""
    left, unpack = max_bytes + 1, zlib.decompressobj(wbits=31)
    for piece in pieces:
        while piece:
            if unpack.eof:  # a file may consist of several packed parts
                unpack = zlib.decompressobj(wbits=31)
            unpacked = unpack.decompress(piece, left)
            left -= len(unpacked)
            yield unpacked
            if left <= 0:
                return
            piece = unpack.unused_data or unpack.unconsumed_tail
    if not unpack.eof:
        raise zlib.error("incomplete")


def _read(response: httpcore.Response, headers: httpx.Headers, max_bytes: int) -> bytes:
    declared = headers.get("content-length", "")
    if declared.isdecimal() and int(declared) > max_bytes:
        raise _too_large(max_bytes)
    encoding = headers.get("content-encoding", "identity").strip().lower()
    pieces: Iterator[bytes] = response.iter_stream()
    if encoding in ("gzip", "x-gzip"):
        pieces = _unpacked(pieces, max_bytes)
    elif encoding not in ("", "identity"):
        raise StepError("The server sends its answer packed in a way that is not supported.")
    content = bytearray()
    try:
        for piece in pieces:
            content += piece
            if len(content) > max_bytes:
                raise _too_large(max_bytes)
    except zlib.error:
        raise StepError("The answer of the server is packed, but damaged.") from None
    return bytes(content)


def _read_start(response: httpcore.Response) -> bytes:
    """The start of an answer whose status is what counts. It may end early or never."""
    content = b""
    with suppress(httpcore.NetworkError, httpcore.TimeoutException, httpcore.ProtocolError):
        for piece in response.iter_stream():
            content += piece
            if len(content) >= _ERROR_TEXT:
                break
    return content[:_ERROR_TEXT]


def request(
    method: str,
    url: httpx.URL,
    *,
    seconds: float,
    max_bytes: int,
    headers: Mapping[str, str] | None = None,
    credentials: HeadersFor | None = None,
    content: bytes | None = None,
    follow: bool = False,
    status_only: bool = False,
    network: Network = INTERNET,
) -> Reply:
    """Send one request and read the answer, all within `seconds`.

    `credentials` is asked again for every address, so a redirect cannot carry a password elsewhere.
    The content is complete only with status 200. For any other status it is the start of the answer,
    as a hint for an error text. With `status_only` an answer of 2xx is not read at all, so nothing
    that happens after its first line can turn a success into a failure.

    Raises `StepError` for an address that is refused, `TransientError` when there was no connection,
    and `Broken` for everything that goes wrong after that.
    """
    deadline = Deadline(seconds)
    fixed = {"User-Agent": "ai-workflow-assistant", "Accept": "*/*", **(headers or {})}
    # Deliveries read only short error texts, which are not worth unpacking.
    fixed["Accept-Encoding"] = "identity" if status_only else "gzip"
    with _pool(network, deadline) as pool:
        for _ in range(MAX_REDIRECTS + 1):
            host = {"Host": url.netloc.decode("ascii")}
            sent = {**host, **fixed, **(credentials(url) if credentials else {})}
            reply = _exchange(pool, method, url, sent, content, max_bytes, status_only=status_only)
            if not (follow and reply.status in _REDIRECTS and "location" in reply.headers):
                return reply
            url = _next_url(url, reply.headers["location"])
    raise StepError(f"The address forwards more than {MAX_REDIRECTS} times.")


def _exchange(
    pool: httpcore.ConnectionPool,
    method: str,
    url: httpx.URL,
    headers: Mapping[str, str],
    content: bytes | None,
    max_bytes: int,
    *,
    status_only: bool,
) -> Reply:
    target = httpcore.URL(scheme=url.raw_scheme, host=url.raw_host, port=url.port, target=url.raw_path)
    timeouts = {"connect": CONNECT_SECONDS, "pool": CONNECT_SECONDS, "read": IDLE_SECONDS, "write": IDLE_SECONDS}
    try:
        with pool.stream(
            method, target, headers=list(headers.items()), content=content, extensions={"timeout": timeouts}
        ) as response:
            received = httpx.Headers(response.headers)
            body = b""
            if response.status == 200 and not status_only:
                body = _read(response, received, max_bytes)
            elif response.status >= 400:
                body = _read_start(response)
            return Reply(response.status, received, url, body)
    except httpcore.ConnectError as exc:
        if isinstance(exc.__cause__, ssl.SSLCertVerificationError):
            raise StepError(f"The certificate of '{host_of(url)}' is not valid, so it may be another server.") from exc
        raise TransientError(f"No secure connection to '{host_of(url)}' was possible.") from exc
    except httpcore.ConnectTimeout as exc:
        raise TransientError(f"'{host_of(url)}' did not answer in time.") from exc
    except httpcore.LocalProtocolError:
        # Its text quotes the header that was not accepted, which may be the password.
        raise StepError("The request cannot be sent with these sign-in details.") from None
    except (httpcore.NetworkError, httpcore.TimeoutException, httpcore.ProtocolError) as exc:
        raise Broken(f"The connection to '{host_of(url)}' ended before the answer was complete.") from exc


def reach(url: httpx.URL, *, network: Network = INTERNET) -> None:
    """Open a secure connection and close it again. No request is sent."""
    deadline = Deadline(CONNECT_SECONDS)
    host = host_of(url)
    stream = _Backend(network, deadline).connect_tcp(host, port_of(url))
    try:
        stream = stream.start_tls(network.trust(), host)
    except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
        if isinstance(exc.__cause__, ssl.SSLCertVerificationError):
            raise StepError(f"The certificate of '{host}' is not valid, so it may be another server.") from exc
        raise TransientError(f"No secure connection to '{host}' was possible.") from exc
    finally:
        stream.close()

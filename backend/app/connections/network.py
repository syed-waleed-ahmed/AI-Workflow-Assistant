"""Which addresses this server connects to when a user chooses them.

A name typed by a user can lead anywhere: to this machine, to the private network of the host, or to
the address that hands out the host's own passwords (169.254.169.254). So the name is looked up
once, every address it leads to must be a public one, and the connection is opened to exactly that
address. The name itself is never looked up a second time, because a second answer could differ.

One address that is not public refuses the name as a whole, whatever the others are.

There is no switch that turns these rules off, not even for tests. A test replaces the lookup of
names and the last step before the socket, `Network.route`, which leads a checked address to a
server on this machine.
"""

from __future__ import annotations

import ipaddress
import queue
import re
import socket
import ssl
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from functools import lru_cache
from itertools import zip_longest

import httpx

from app.workflows.errors import StepError, TransientError

CONNECT_SECONDS = 10.0
# More addresses than this are not tried; each one may take the whole time for connecting.
MAX_ADDRESSES = 4

# The only block of IPv6 in use for public addresses. Everything that carries an IPv4 address in
# another form (mapped, NAT64, compatible) lies outside; 6to4 and Teredo are not `is_global`.
_PUBLIC_IPV6 = ipaddress.IPv6Network("2000::/3")
# Public by its number, but on Azure every machine finds the services of the platform there.
_PLATFORM = ipaddress.IPv4Address("168.63.129.16")
# Browsers and libraries read a name that ends in a number as an address: 2130706433, 0x7f.1, 127.1.
_ENDS_IN_NUMBER = re.compile(r"(?:^|\.)(?:\d+|0x[0-9a-f]*)\.?$", re.IGNORECASE)

_LABEL = r"[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?"
_HOST = re.compile(rf"(?=.{{1,253}}$){_LABEL}(?:\.{_LABEL})*", re.IGNORECASE)


def is_host(text: str) -> bool:
    """A plain name or address. Libraries disagree about everything else, so nothing else is used."""
    if ":" in text:
        try:
            return ipaddress.IPv6Address(text).scope_id is None
        except ValueError:
            return False
    return _HOST.fullmatch(text) is not None


class Deadline:
    """The time that is left for everything that belongs to one request."""

    def __init__(self, seconds: float) -> None:
        self._end = time.monotonic() + seconds

    def left(self, at_most: float | None = None) -> float:
        """Seconds until the end, or `at_most` when that is less. Not positive when the time is over."""
        left = self._end - time.monotonic()
        return left if at_most is None else min(left, at_most)


def port_problem(port: int) -> str | None:
    """Why a port cannot be used, or None when it can.

    The low ports belong to other services, such as mail, which could be made to act on the text
    of a request.
    """
    if port in (80, 443) or 1024 <= port <= 65535:
        return None
    return f"Port {port} cannot be used. Allowed are 80, 443 and all from 1024."


def is_public(address: str) -> bool:
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return False
    if isinstance(parsed, ipaddress.IPv6Address) and parsed not in _PUBLIC_IPV6:
        return False
    return parsed.is_global and not parsed.is_multicast and not parsed.is_reserved and parsed != _PLATFORM


def _in_turns(addresses: list[str]) -> list[str]:
    """IPv6 and IPv4 one after the other. On a host that has no way out for one of the two, all
    tries could otherwise go to addresses that it cannot reach."""
    kinds = [[address for address in addresses if (":" in address) is six] for six in (True, False)]
    kinds.sort(key=lambda kind: addresses[0] not in kind)  # the order of the system decides which is first
    return [address for pair in zip_longest(*kinds) for address in pair if address]


def _no_public_server(host: str) -> StepError:
    """One text for a name that does not exist and for one that leads inside, so that it cannot be
    used to find out which internal names there are."""
    return StepError(f"There is no public server with the name '{host}'. Check the address.")


def not_reached(host: str) -> TransientError:
    return TransientError(f"'{host}' cannot be reached at the moment.")


def system_lookup(host: str, port: int) -> list[str]:
    found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    return [str(item[4][0]) for item in found]


def _direct(address: str, port: int) -> tuple[str, int]:
    return address, port


@lru_cache
def _default_trust() -> ssl.SSLContext:
    """The certificate authorities of the installed `certifi`, whatever the environment says."""
    return httpx.create_ssl_context(trust_env=False)


@dataclass(frozen=True)
class Network:
    """How names become addresses. Only tests use anything but the defaults."""

    look_up: Callable[[str, int], list[str]] = system_lookup
    route: Callable[[str, int], tuple[str, int]] = _direct
    trust: Callable[[], ssl.SSLContext] = _default_trust

    def find(self, host: str, port: int, deadline: Deadline) -> list[tuple[str, int]]:
        """The checked addresses of a host, to connect to instead of the name."""
        if problem := port_problem(port):
            raise StepError(problem)
        addresses = list(dict.fromkeys(self._addresses(host, port, deadline)))
        if not addresses or not all(is_public(address) for address in addresses):
            raise _no_public_server(host)
        return [self.route(address, port) for address in _in_turns(addresses)[:MAX_ADDRESSES]]

    def connect(self, host: str, port: int, deadline: Deadline) -> socket.socket:
        """An open connection to the first of the checked addresses that answers."""
        for address in self.find(host, port, deadline):
            left = deadline.left(CONNECT_SECONDS)
            if left <= 0:
                break
            with suppress(OSError):
                return socket.create_connection(address, timeout=left)
        raise not_reached(host)

    def _addresses(self, host: str, port: int, deadline: Deadline) -> list[str]:
        if ":" in host:
            return [host]
        if _ENDS_IN_NUMBER.search(host):
            # `is_public` knows the usual form only. The others would be read differently from
            # system to system, so they are refused there.
            return [host]
        return self._look_up_in_time(host, port, deadline)

    def _look_up_in_time(self, host: str, port: int, deadline: Deadline) -> list[str]:
        """The operating system's lookup has no time limit, so it runs in a thread that can be left behind."""
        answers: queue.SimpleQueue[list[str] | Exception] = queue.SimpleQueue()

        def ask() -> None:
            try:
                answers.put(self.look_up(host, port))
            except Exception as exc:
                answers.put(exc)

        threading.Thread(target=ask, name="name-lookup", daemon=True).start()
        try:
            answer = answers.get(timeout=max(deadline.left(CONNECT_SECONDS), 0.001))
        except queue.Empty:
            raise TransientError(f"The address of '{host}' could not be looked up in time.") from None
        if isinstance(answer, socket.gaierror) and answer.errno == socket.EAI_AGAIN:
            raise TransientError(f"The address of '{host}' cannot be looked up at the moment.") from answer
        if isinstance(answer, OSError | UnicodeError):
            raise _no_public_server(host) from answer
        if isinstance(answer, Exception):
            raise answer
        return answer


INTERNET = Network()

"""Servers on this machine that stand in for the internet.

`Internet` gives every name a public address, and leads that address to a local server in the last
step before the socket. So a test goes through the same checks as a real connection.
"""

from __future__ import annotations

import ipaddress
import socket
import ssl
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from app.connections.network import Network

Talk = Callable[[socket.socket], None]
CERTIFIED = ("files.example.com", "other.example.com", "hooks.slack.com", "api.resend.com", "db.example.com")


@cache
def certificate() -> tuple[ssl.SSLContext, ssl.SSLContext]:
    """The settings of a server for the names above, and of a client that trusts it."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test")])
    now = datetime.now(UTC)
    signed = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=2))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(host) for host in CERTIFIED]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    public = signed.public_bytes(serialization.Encoding.PEM)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.minimum_version = ssl.TLSVersion.TLSv1_2  # as a real server: no TLS 1.0 or 1.1
    with TemporaryDirectory() as folder:
        path = Path(folder, "both.pem")
        path.write_bytes(private + public)
        server.load_cert_chain(path)
    return server, ssl.create_default_context(cadata=public.decode())


class LocalServer:
    """Answers one connection after the other, each with the next of `talks`, and keeps the requests."""

    def __init__(self, *talks: bytes | Talk, tls: bool = True) -> None:
        self.requests: list[bytes] = []
        self.connections = 0
        self._talks, self._tls = list(talks), tls
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.port: int = self._listener.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:
                return
            self.connections += 1
            talk = self._talks.pop(0) if self._talks else b""
            threading.Thread(target=self._answer, args=(client, talk), daemon=True).start()

    def _answer(self, client: socket.socket, talk: bytes | Talk) -> None:
        try:
            with client:
                client.settimeout(10)
                if self._tls:
                    client = certificate()[0].wrap_socket(client, server_side=True)
                with client:
                    if isinstance(talk, bytes):
                        self.requests.append(read_request(client))
                        client.sendall(talk)
                    else:
                        talk(client)
        except OSError:
            pass  # the client has gone, which some tests are about

    def close(self) -> None:
        with suppress(OSError):  # Windows has no such call for a listener, and needs none
            self._listener.shutdown(socket.SHUT_RDWR)  # without it the thread goes on waiting on Linux
        self._listener.close()


def read_request(client: socket.socket) -> bytes:
    data = b""
    while b"\r\n\r\n" not in data:
        piece = client.recv(65536)
        if not piece:
            return data
        data += piece
    head, _, body = data.partition(b"\r\n\r\n")
    length = next(
        (int(line.split(b":")[1]) for line in head.split(b"\r\n") if line.lower().startswith(b"content-length:")), 0
    )
    while len(body) < length:
        body += client.recv(65536)
    return head + b"\r\n\r\n" + body


def answer(status: int = 200, body: bytes = b"", **headers: str) -> bytes:
    lines = [f"HTTP/1.1 {status} Any", f"Content-Length: {len(body)}", "Connection: close"]
    lines += [f"{name.replace('_', '-')}: {value}" for name, value in headers.items()]
    return "\r\n".join(lines).encode("latin-1") + b"\r\n\r\n" + body


def drip(start: bytes, piece: bytes = b"x", every: float = 0.02) -> Talk:
    """Sends `start` and then never stops."""

    def talk(client: socket.socket) -> None:
        read_request(client)
        client.sendall(start)
        while True:
            client.sendall(piece)
            time.sleep(every)

    return talk


class Internet:
    """Names, the public addresses they lead to, and the local servers behind those."""

    def __init__(self) -> None:
        trusted = certificate()[1]  # made here, before the threads of a server and a client ask for it together
        self.lookups: list[str] = []
        self.reached: list[str] = []
        self._answers: dict[str, list[list[str]]] = {}
        self._ports: dict[str, int] = {}
        self._servers: list[LocalServer] = []
        self.network = Network(look_up=self._look_up, route=self._route, trust=lambda: trusted)

    def add(self, host: str, *talks: bytes | Talk, tls: bool = True) -> LocalServer:
        server = LocalServer(*talks, tls=tls)
        self._servers.append(server)
        self.lead(host, server.port)
        return server

    def lead(self, host: str, port: int) -> None:
        """Let a name lead to a port of this machine."""
        address = str(ipaddress.IPv4Address("93.184.216.1") + len(self._ports))
        self._ports[address] = port
        self._answers[host] = [[address]]

    def name(self, host: str, *answers: list[str]) -> None:
        """What each lookup of a name gives. The last answer stays."""
        self._answers[host] = list(answers)

    def address_of(self, host: str) -> str:
        return self._answers[host][0][0]

    def _look_up(self, host: str, port: int) -> list[str]:
        self.lookups.append(host)
        if host not in self._answers:
            raise socket.gaierror(socket.EAI_NONAME, "unknown")
        answers = self._answers[host]
        return answers.pop(0) if len(answers) > 1 else answers[0]

    def _route(self, address: str, port: int) -> tuple[str, int]:
        self.reached.append(address)
        return "127.0.0.1", self._ports.get(address, 9)  # port 9: nobody listens

    def close(self) -> None:
        for server in self._servers:
            server.close()

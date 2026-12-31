"""A short-lived passage on this machine between a database client and the server it talks to.

The PostgreSQL library opens its own connections and has no limit for what it receives: one cell of
a gigabyte, or a server that only claims to be PostgreSQL, would fill the memory of this process.
So the library talks to a port of this machine that is open for one connection, and `Relay` passes
the bytes on, over a connection that `Network` opened to a checked address. It counts what arrives
and ends both connections when it is too much or takes too long.

An encrypted connection stays encrypted from the library to the database; the relay cannot read it.
"""

from __future__ import annotations

import selectors
import socket
import threading
from types import TracebackType
from typing import Literal

from app.connections.network import CONNECT_SECONDS, Deadline

_PIECE = 64 * 1024

Problem = Literal["size", "time"]


class Relay:
    """`problem` tells afterwards why the connection was cut, if this side did it."""

    def __init__(self, server: socket.socket, deadline: Deadline, *, max_bytes: int, max_part: int) -> None:
        self.problem: Problem | None = None
        self.received = 0
        self._max_bytes, self._max_part = max_bytes, max_part
        self._part_ends = max_part
        self._server, self._deadline = server, deadline
        self._entrance = socket.create_server(("127.0.0.1", 0), backlog=1)
        self.port: int = self._entrance.getsockname()[1]
        self._thread = threading.Thread(target=self._run, name="database-relay", daemon=True)

    def __enter__(self) -> Relay:
        self._thread.start()
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> None:
        # The library has closed its side by now, which ends the thread.
        self._thread.join(timeout=5)

    def next_part(self) -> None:
        """Another request follows, and what the last one gave has been stored in a compact form.

        A library needs several times the size of an answer while it takes it apart, so an answer
        has a limit of its own.
        """
        self._part_ends = self.received + self._max_part

    def _run(self) -> None:
        with self._server, self._entrance:
            try:
                self._entrance.settimeout(max(self._deadline.left(CONNECT_SECONDS), 0.001))
                client, _ = self._entrance.accept()
                self._entrance.close()
                with client:
                    self._pass_on(client)
            except TimeoutError:
                self.problem = self.problem or "time"
            except OSError:
                pass  # one side is gone; the library finds out on its own

    def _pass_on(self, client: socket.socket) -> None:
        with selectors.DefaultSelector() as waiting:
            waiting.register(client, selectors.EVENT_READ, self._server)
            waiting.register(self._server, selectors.EVENT_READ, client)
            while True:
                left = self._deadline.left()
                if left <= 0:
                    raise TimeoutError
                for key, _ in waiting.select(left):
                    source, sink = key.fileobj, key.data
                    assert isinstance(source, socket.socket)
                    data = source.recv(_PIECE)
                    if not data:
                        return
                    if source is self._server:
                        self.received += len(data)
                        if self.received > min(self._max_bytes, self._part_ends):
                            self.problem = "size"
                            return
                    sink.settimeout(max(self._deadline.left(), 0.001))
                    sink.sendall(data)

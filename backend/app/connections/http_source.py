"""Files from web addresses."""

from __future__ import annotations

import base64
import re
from collections.abc import Mapping
from email.message import Message
from pathlib import PurePosixPath
from urllib.parse import unquote

import httpx

from app.connections.base import FetchedFile
from app.connections.details import BasicLogin, BearerLogin, Details, HttpDetails
from app.connections.http_client import Broken, Reply, host_of, parse_url, request
from app.connections.network import INTERNET, Network
from app.utils.file_validation import OLE_MAGIC, ZIP_MAGIC, safe_display_name
from app.workflows.errors import StepError, TransientError

FETCH_SECONDS = 120.0
MAX_NAME = 150  # a longer name would lose its ending where it is shortened for display
_TEXT_FORMATS = (".csv", ".tsv", ".txt")
_WEB_PAGE = re.compile(rb"\s*(?:<!doctype\s+html|<html|<head|<\?xml[^>]*>\s*<!doctype\s+html)", re.IGNORECASE)
_BOMS = (b"\xef\xbb\xbf", b"\xff\xfe", b"\xfe\xff")


def fetch_file(
    url: str, details: Details | None, *, max_bytes: int, network: Network = INTERNET, seconds: float = FETCH_SECONDS
) -> FetchedFile:
    """A CSV or Excel file, with a name whose ending says which of the two it is."""
    address = parse_url(url)
    if details is not None and not isinstance(details, HttpDetails):
        raise StepError("This connection is not a sign-in for web addresses.")
    if details is not None and not details.belongs_to(address):
        # Quietly leaving the sign-in out would end in a puzzling "access refused".
        raise StepError(f"The connection belongs to https://{details.target} and cannot be used for this address.")

    def credentials(target: httpx.URL) -> Mapping[str, str]:
        return _login(details) if details is not None and details.belongs_to(target) else {}

    try:
        reply = request(
            "GET", address, seconds=seconds, max_bytes=max_bytes, credentials=credentials, follow=True, network=network
        )
    except Broken as exc:
        raise TransientError(str(exc)) from exc
    _check_status(reply, signed_in=details is not None)
    if not reply.content:
        raise StepError("The address gave an empty file.")
    return FetchedFile(_filename(reply, address), reply.content)


def _login(details: HttpDetails) -> Mapping[str, str]:
    login = details.login
    if isinstance(login, BearerLogin):
        return {"Authorization": f"Bearer {login.token.get_secret_value()}"}
    if isinstance(login, BasicLogin):
        pair = f"{login.user}:{login.password.get_secret_value()}".encode()
        return {"Authorization": f"Basic {base64.b64encode(pair).decode('ascii')}"}
    return {login.name: login.value.get_secret_value()}


def _check_status(reply: Reply, *, signed_in: bool) -> None:
    status, host = reply.status, host_of(reply.url)
    if status == 200:
        return
    if status in (401, 403):
        advice = "Check the sign-in details of the connection." if signed_in else "It may need a connection."
        raise StepError(f"'{host}' refused access to the file (status {status}). {advice}")
    if status in (404, 410):
        raise StepError(f"'{host}' has no file at this address (status {status}).")
    if status in (408, 425, 429) or status >= 500:
        raise TransientError(f"'{host}' cannot give the file at the moment (status {status}).")
    raise StepError(f"'{host}' did not give a file (status {status}).")


def _filename(reply: Reply, asked: httpx.URL) -> str:
    """A name with the ending that fits the content.

    The ending decides how the file is read, and many addresses end in `/export?format=csv` or in
    a name that is wrong. So the first bytes decide, as they do for an upload.
    """
    name = _given_name(reply.headers) or _last_part(reply.url) or _last_part(asked) or host_of(reply.url)
    path = PurePosixPath(safe_display_name(name))
    stem = path.stem[:MAX_NAME]
    if reply.content.startswith(ZIP_MAGIC):
        return f"{stem}.xlsx"
    if reply.content.startswith(OLE_MAGIC):
        return f"{stem}.xls"
    _refuse_other_content(reply)
    return stem + (path.suffix if path.suffix.lower() in _TEXT_FORMATS else ".csv")


def _given_name(headers: httpx.Headers) -> str:
    """The name in `Content-Disposition`, in all the ways in which it can be written."""
    if "content-disposition" not in headers:
        return ""
    message = Message()
    message["Content-Disposition"] = " ".join(headers["content-disposition"].split())
    try:
        return (message.get_filename() or "").strip()
    except (TypeError, ValueError):
        return ""  # the library gives up on some headers that are not well formed


def _last_part(url: httpx.URL) -> str:
    return unquote(url.raw_path.decode("ascii").partition("?")[0].rstrip("/").rpartition("/")[2]).strip()


def _refuse_other_content(reply: Reply) -> None:
    kind = reply.headers.get("content-type", "").partition(";")[0].strip().lower()
    start = reply.content[:1000]
    if _WEB_PAGE.match(start.removeprefix(_BOMS[0])):
        raise StepError(
            "The address leads to a web page, not to a file. Use the link that downloads the file; "
            "if the page asks for a sign-in, add a connection."
        )
    if start.startswith(b"%PDF-") or kind == "application/pdf":
        raise StepError("The address leads to a PDF. Only CSV and Excel files can be read.")
    if kind.endswith("json") and start.lstrip()[:1] in (b"{", b"["):
        raise StepError("The address leads to JSON data. Only CSV and Excel files can be read.")
    if b"\0" in start and not start.startswith(_BOMS):
        raise StepError("The address does not lead to a CSV or Excel file.")

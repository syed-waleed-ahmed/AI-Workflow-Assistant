"""A limit for request bodies that holds whatever the request says about itself.

`Content-Length` is only a claim, and a chunked request has none, so the bytes are counted while they
arrive. FastAPI reads the whole body before it runs any dependency, sign-in included. An upload is
therefore also refused here when it carries no credentials at all.
"""

from __future__ import annotations

from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import get_settings
from app.core.exceptions import error_response
from app.core.security import verify_upload_ticket

# Uploads are multipart, so the request is slightly larger than the file itself.
_MULTIPART_OVERHEAD = 1024 * 1024
_JSON_BODY_LIMIT = 64 * 1024
UPLOAD_PATH = "/api/v1/datasets"


class _BodyTooLarge(HTTPException):
    """Raised where the body is read. FastAPI passes on this type, and turns any other into a 400."""

    def __init__(self, message: str):
        super().__init__(413, message)


def _missing_credentials(request: Request) -> tuple[str, str] | None:
    """Why an upload cannot be signed in, as an error code and a message. The session itself is checked later."""
    scheme, _, credential = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and credential:
        if verify_upload_ticket(credential) is None:
            return "invalid_upload_ticket", "The upload link has expired. Please try again."
    elif not request.cookies.get(get_settings().session_cookie_name):
        return "not_authenticated", "Sign in to continue."
    return None


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp):
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        settings = get_settings()
        request = Request(scope)
        is_upload = request.method == "POST" and request.url.path.rstrip("/") == UPLOAD_PATH
        limit = settings.max_upload_bytes + _MULTIPART_OVERHEAD if is_upload else _JSON_BODY_LIMIT
        message = (
            f"Files are limited to {settings.max_upload_mb} MB." if is_upload else "The request body is too large."
        )
        if is_upload and (missing := _missing_credentials(request)):
            await error_response(401, *missing)(scope, receive, send)
            return
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            await error_response(413, "payload_too_large", message)(scope, receive, send)
            return

        received = 0

        async def counted() -> Message:
            nonlocal received
            part = await receive()
            if part["type"] == "http.request":
                received += len(part.get("body", b""))
                if received > limit:
                    raise _BodyTooLarge(message)
            return part

        await self._app(scope, counted, send)

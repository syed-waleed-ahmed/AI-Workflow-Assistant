"""FastAPI application factory."""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.api.v1 import router as api_router
from app.api.v1.health import root_router as health_router
from app.core.config import Settings, get_settings
from app.core.error_tracking import configure_error_tracking
from app.core.exceptions import error_response, internal_error_response, register_exception_handlers
from app.core.logging import configure_logging, request_id_var
from app.workers.analysis_worker import worker

logger = logging.getLogger("app.request")

# Uploads are multipart, so the request is slightly larger than the file itself.
_MULTIPART_OVERHEAD = 1024 * 1024
_JSON_BODY_LIMIT = 64 * 1024
_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    if settings.worker_enabled:
        worker.start(settings.worker_concurrency)
    yield
    worker.stop()


def _reject_oversized(request: Request, settings: Settings) -> Response | None:
    """The response to a request whose declared body is too large, so that it is never read."""
    declared = request.headers.get("content-length", "")
    is_upload = request.method == "POST" and request.url.path.rstrip("/") == "/api/v1/datasets"
    limit = settings.max_upload_bytes + _MULTIPART_OVERHEAD if is_upload else _JSON_BODY_LIMIT
    if not declared.isdigit() or int(declared) <= limit:
        return None
    message = f"Files are limited to {settings.max_upload_mb} MB." if is_upload else "The request body is too large."
    return error_response(413, "payload_too_large", message)


def _add_security_headers(response: Response, path: str, *, is_production: bool) -> None:
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cross-Origin-Resource-Policy"] = "same-site"
    if is_production:
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    if not path.startswith(_DOCS_PATHS):
        # The API serves data, never pages: forbid everything a browser could load from it.
        response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
        response.headers.setdefault("Cache-Control", "no-store")


async def _request_context(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    """Give every request an id, a size limit, safe headers and one line in the log."""
    settings = get_settings()
    path = request.url.path
    request_id = uuid.uuid4().hex
    token = request_id_var.set(request_id)
    started = time.perf_counter()
    status_code = 500
    try:
        try:
            response = _reject_oversized(request, settings) or await call_next(request)
        except Exception:
            # Handled here rather than in an exception handler so the response still gets the
            # request id and security headers. The stack trace goes to the log only.
            logger.exception("unhandled error", extra={"method": request.method, "path": path})
            response = internal_error_response()
        status_code = response.status_code
        response.headers["X-Request-ID"] = request_id
        _add_security_headers(response, path, is_production=settings.is_production)
        return response
    finally:
        if path not in ("/health", "/api/v1/health"):
            logger.info(
                "request",
                extra={
                    "method": request.method,
                    "path": path,
                    "status": status_code,
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    "user_id": getattr(request.state, "user_id", None),
                },
            )
        request_id_var.reset(token)


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level)
    configure_error_tracking(settings)

    app = FastAPI(
        title="AI Workflow Assistant API",
        version=__version__,
        summary="Upload datasets, run AI-planned analyses computed with pandas, and export verified reports.",
        lifespan=lifespan,
    )
    register_exception_handlers(app)
    app.middleware("http")(_request_context)
    # Browsers reach the API through the frontend's same-origin proxy, so CORS is only needed
    # for direct file uploads, which authenticate with an upload ticket instead of cookies.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
        max_age=600,
    )
    app.include_router(health_router)
    app.include_router(api_router)
    return app


app = create_app()

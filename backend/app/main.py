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
from app.connections.encryption import report_unusable_keys
from app.core.body_limit import BodyLimitMiddleware
from app.core.config import get_settings
from app.core.error_tracking import configure_error_tracking
from app.core.exceptions import internal_error_response, register_exception_handlers
from app.core.logging import configure_logging, request_id_var, without_hook_token
from app.workers.analysis_worker import worker
from app.workers.assistant_worker import assistant_worker
from app.workers.workflow_worker import workflow_worker

logger = logging.getLogger("app.request")

_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")


def _other_job() -> bool:
    """What the thread of the analysis worker does between two turns: a person waits for the assistant,
    so its request goes before a step of a workflow."""
    return assistant_worker.process_next() or workflow_worker.process_heavy()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    if settings.workflows_enabled:
        report_unusable_keys()
    if settings.worker_enabled:
        if settings.workflows_enabled:
            worker.other_job = _other_job if settings.assistant_enabled else workflow_worker.process_heavy
            worker.on_turn_ended = workflow_worker.wake
            workflow_worker.wake_heavy_lane = worker.notify
            workflow_worker.start()
        worker.start(settings.worker_concurrency)
    yield
    workflow_worker.stop()
    worker.stop()
    assistant_worker.stop()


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
    """Give every request an id, safe headers and one line in the log."""
    settings = get_settings()
    path = request.url.path
    logged_path = without_hook_token(path)
    request_id = uuid.uuid4().hex
    token = request_id_var.set(request_id)
    started = time.perf_counter()
    status_code = 500
    try:
        try:
            response = await call_next(request)
        except Exception:
            # Handled here rather than in an exception handler so the response still gets the
            # request id and security headers. The stack trace goes to the log only.
            logger.exception("unhandled error", extra={"method": request.method, "path": logged_path})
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
                    "path": logged_path,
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
    app.add_middleware(BodyLimitMiddleware)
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

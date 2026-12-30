"""Structured JSON logging with request and analysis correlation ids."""

from __future__ import annotations

import json
import logging
import re
import sys
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)
analysis_id_var: ContextVar[str | None] = ContextVar("analysis_id", default=None)

_RESERVED = set(logging.makeLogRecord({}).__dict__) | {"message", "asctime"}
# Values under these keys are redacted, whoever passes them.
_SENSITIVE_KEY = re.compile(r"password|token|secret|authorization|cookie|api_?key|ticket", re.IGNORECASE)
# How many tokens a model call used is a number to watch, not a credential.
_TOKEN_COUNT = re.compile(r"(^|_)tokens$", re.IGNORECASE)
# The address of a webhook trigger ends in a token, and whoever has it can ask for a run.
_HOOK_ADDRESS = re.compile(r"(/api/v1/hooks/)[^/?#]+")


def without_hook_token(address: str) -> str:
    """A path or a URL as it may be written down: without the token of a webhook trigger."""
    return _HOOK_ADDRESS.sub(r"\1[redacted]", address)


def _is_secret(key: str, value: Any) -> bool:
    return _SENSITIVE_KEY.search(key) is not None and not (_TOKEN_COUNT.search(key) and isinstance(value, int))


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if request_id := request_id_var.get():
            payload["request_id"] = request_id
        if analysis_id := analysis_id_var.get():
            payload["analysis_id"] = analysis_id
        for key, value in record.__dict__.items():
            if key in _RESERVED or key.startswith("_"):
                continue
            payload[key] = "[redacted]" if _is_secret(key, value) else value
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    # Uvicorn's access log is replaced by the request middleware, which adds ids and timings.
    logging.getLogger("uvicorn.access").disabled = True
    for noisy in ("httpx", "httpcore", "botocore", "boto3", "urllib3", "groq"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

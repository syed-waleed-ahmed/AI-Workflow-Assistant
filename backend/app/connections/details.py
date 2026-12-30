"""The sign-in details of each kind of connection."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict


class Details(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["http", "postgresql", "slack", "webhook", "email"]

    @property
    def target(self) -> str:
        """Where it leads, in words that may be shown and stored. Never a secret."""
        raise NotImplementedError

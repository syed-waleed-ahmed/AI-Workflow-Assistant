"""How a step can go wrong. The type decides what the engine does next; the text is for the user."""

from __future__ import annotations


class StepError(ValueError):
    """The step cannot give a result, and trying again would not help."""


class TransientError(RuntimeError):
    """Nothing happened, and trying again may help: a service that is away, or a full queue."""


class OutcomeUnknown(RuntimeError):
    """The message may have arrived or not. It is never sent again without asking."""

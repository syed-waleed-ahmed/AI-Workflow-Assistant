"""The order of steps, shared by validation and planning."""

from __future__ import annotations

from collections.abc import Iterable, Mapping

from app.workflows.definition import Step


def parents(steps: Iterable[Step]) -> dict[str, list[str]]:
    """The steps that each step waits for. Names of steps that do not exist are left out.

    Of two steps with the same id the first one counts; validation refuses such a definition.
    """
    known: dict[str, Step] = {}
    for step in steps:
        known.setdefault(step.id, step)
    return {
        name: list(dict.fromkeys(need.step for need in step.needs if need.step in known))
        for name, step in known.items()
    }


def ancestors(links: Mapping[str, Iterable[str]]) -> dict[str, frozenset[str]]:
    """Everything that comes before each step, directly or not. A step in a loop comes before itself."""
    found: dict[str, frozenset[str]] = {}
    for start in links:
        seen: set[str] = set()
        todo = list(links[start])
        while todo:
            current = todo.pop()
            if current not in seen:
                seen.add(current)
                todo.extend(links[current])
        found[start] = frozenset(seen)
    return found


def in_order(steps: Iterable[Step]) -> list[Step]:
    """The steps with every step after all those it waits for.

    Raises `ValueError` when there is no such order: validation refuses these definitions, so the
    caller has skipped it.
    """
    steps = list(steps)
    placed: set[str] = set()
    ordered: list[Step] = []
    waiting = steps
    while waiting:
        ready = [step for step in waiting if all(need.step in placed for need in step.needs)]
        if not ready:
            raise ValueError(f"Steps wait for each other or for a step that does not exist: {waiting[0].id}")
        ordered += ready
        placed.update(step.id for step in ready)
        waiting = [step for step in waiting if step.id not in placed]
    return ordered

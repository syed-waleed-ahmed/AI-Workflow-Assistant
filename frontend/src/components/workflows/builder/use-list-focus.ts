"use client";

import { useEffect, useRef } from "react";

type Wanted = { kind: "removed" | "added" } | { kind: "moved"; to: number; act: "up" | "down" };

const FIELDS = "input, select, textarea, button";

/**
 * Keeps the focus where the person works in a list of rows: in a row that was just added, with a
 * row that was moved, and on a neighbour when the row that had the focus is removed. Without it
 * the focus would drop to the start of the page each time.
 *
 * The rows carry `data-row={name}`. Their buttons carry `data-act` with `${name}-remove`,
 * `${name}-up` and `${name}-down`, and the control that adds a row `${name}-add`. The first
 * field of a row is the first one inside `data-row-body`, or the first one of the row.
 *
 * Returns the ref for the element around the list, and what to call before a change.
 */
export function useListFocus<Box extends HTMLElement = HTMLDivElement>(name: string) {
  const box = useRef<Box>(null);
  const wanted = useRef<Wanted | null>(null);

  const rows = () => [
    ...(box.current?.querySelectorAll<HTMLElement>(`[data-row="${name}"]`) ?? []),
  ];
  const act = (within: ParentNode | null | undefined, what: string) =>
    within?.querySelector<HTMLElement>(`[data-act="${name}-${what}"]`) ?? null;

  /** Puts the focus in the last row, on its first field. */
  const focusLast = () => {
    const row = rows().at(-1);
    const body = row?.querySelector<HTMLElement>("[data-row-body]") ?? row;
    body?.querySelector<HTMLElement>(FIELDS)?.focus();
  };

  // After every change of the list: what happened in the click before decides where the focus is.
  useEffect(() => {
    const request = wanted.current;
    wanted.current = null;
    if (!request || !box.current) return;
    if (request.kind === "added") {
      focusLast();
    } else if (request.kind === "moved") {
      act(rows()[request.to], request.act)?.focus();
    } else if (!box.current.contains(document.activeElement)) {
      // Otherwise the row that took the place of the removed one has the focus already.
      (act(rows().at(-1), "remove") ?? act(box.current, "add"))?.focus();
    }
  });

  const told = {
    focusLast,
    /** A row is added at the end. */
    added: () => {
      wanted.current = { kind: "added" };
    },
    /** The row at `from` moves by `by` places. */
    moved: (from: number, by: number) => {
      wanted.current = { kind: "moved", to: from + by, act: by < 0 ? "up" : "down" };
    },
    removed: () => {
      wanted.current = { kind: "removed" };
    },
  };
  return [box, told] as const;
}

"use client";

import { useCallback, useId, useState } from "react";

/** Briefly marks the record a cross-reference landed on. Skipped for reduced motion. */
function markLanding(element: HTMLElement) {
  if (typeof element.animate !== "function") return;
  const tint = getComputedStyle(element).getPropertyValue("--accent-soft").trim();
  if (!tint) return;
  element.animate([{ backgroundColor: tint }, { backgroundColor: "transparent" }], {
    duration: 1400,
    easing: "ease-out",
  });
}

/**
 * Which evidence records are expanded, and `open`, which follows a citation: it expands the
 * record, scrolls to it and moves the focus there.
 */
export function useEvidenceRecords(ids: readonly string[]) {
  const domPrefix = useId();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const allExpanded = ids.length > 0 && expanded.size === ids.length;

  const domId = useCallback((id: string) => `${domPrefix}evidence-${id}`, [domPrefix]);

  const open = useCallback(
    (id: string) => {
      setExpanded((current) => (current.has(id) ? current : new Set(current).add(id)));
      // Wait for the panel to render before moving to it.
      requestAnimationFrame(() => {
        const element = document.getElementById(domId(id));
        if (!element) return;
        const reduceMotion =
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        element.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        document.getElementById(`${domId(id)}-trigger`)?.focus({ preventScroll: true });
        if (!reduceMotion) markLanding(element);
      });
    },
    [domId],
  );

  const toggle = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = () => setExpanded(allExpanded ? new Set() : new Set(ids));

  return { domId, expanded, allExpanded, open, toggle, toggleAll };
}

export type EvidenceRecords = ReturnType<typeof useEvidenceRecords>;

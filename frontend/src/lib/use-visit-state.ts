"use client";

import { useEffect, useState } from "react";

/**
 * State that belongs to one visit of a page. Pages stay mounted after the person has moved on, so
 * this goes back to its start then, and nobody returns to a message about something that is over.
 */
export function useVisitState<T>(initial: T) {
  const [value, setValue] = useState(initial);
  useEffect(() => () => setValue(() => initial), [initial]);
  return [value, setValue] as const;
}

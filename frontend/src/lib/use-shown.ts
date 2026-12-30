"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Whether the component is on screen. Pages stay mounted after the person has moved on, so
 * something that finishes late has to ask before it takes them to another page.
 */
export function useShown(): RefObject<boolean> {
  const shown = useRef(false);
  useLayoutEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
}

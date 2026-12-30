"use client";

import { useEffect } from "react";

/** Kinds of input in which the browser takes typing back by itself. */
const TYPED = new Set([
  "text",
  "search",
  "url",
  "email",
  "password",
  "tel",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

/** Whether the keys belong to a text that is being typed. */
function inText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true;
  return target instanceof HTMLInputElement && TYPED.has(target.type);
}

/** What is open on top of the page keeps the keys to itself. */
const ON_TOP = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Ctrl+Z takes the last change of the workflow back and Ctrl+Shift+Z (or Ctrl+Y) brings it
 * again, with Cmd on a Mac. Inside a text field the keys stay with the browser, which takes the
 * typing back there.
 */
export function useUndoKeys(undo: () => void, redo: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const back = key === "z" && !event.shiftKey;
      const again = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey);
      if (!back && !again) return;
      const target = event.target;
      if (inText(target) || (target instanceof Element && target.closest(ON_TOP))) return;
      event.preventDefault();
      if (back) undo();
      else redo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo, redo]);
}

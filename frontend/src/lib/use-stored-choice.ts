import { useCallback, useSyncExternalStore } from "react";

const CHANGED = "awa:stored-choice";
/** What was chosen in this visit and could not be stored: the browser does not let every page. */
const unstored = new Map<string, string>();

function subscribe(notify: () => void): () => void {
  window.addEventListener(CHANGED, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(CHANGED, notify);
    window.removeEventListener("storage", notify);
  };
}

function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * One of a few values that the browser remembers between visits, such as the view of a page. The
 * server HTML and the first render over it use `initial`.
 */
export function useStoredChoice<T extends string>(
  key: string,
  values: readonly T[],
  initial: T,
): [T, (next: T) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      const found = unstored.get(key) ?? stored(key);
      return values.includes(found as T) ? (found as T) : initial;
    },
    () => initial,
  );
  const choose = useCallback(
    (next: T) => {
      try {
        window.localStorage.setItem(key, next);
        // What the browser stores is the one truth from now on, also when another tab changes it.
        unstored.delete(key);
      } catch {
        // Private windows and full storage: the choice then lasts for this visit.
        unstored.set(key, next);
      }
      window.dispatchEvent(new Event(CHANGED));
    },
    [key],
  );
  return [value, choose];
}

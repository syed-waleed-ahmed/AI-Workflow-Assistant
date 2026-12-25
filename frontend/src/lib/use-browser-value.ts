import { useSyncExternalStore } from "react";

const subscribe = () => () => undefined;

/**
 * A value that only the browser knows, such as a cookie or the time zone. The server HTML and
 * the first render over it use `onServer`, so the two always agree.
 */
export function useBrowserValue<T>(read: () => T, onServer: T): T {
  return useSyncExternalStore(subscribe, read, () => onServer);
}

/** False on the server and while hydrating, true once the component is running in the browser. */
export function useHydrated(): boolean {
  return useBrowserValue(() => true, false);
}

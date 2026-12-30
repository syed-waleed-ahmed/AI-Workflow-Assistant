import { useSyncExternalStore } from "react";
import { vi } from "vitest";

/** The router stub returned by the mocked `useRouter`; tests assert on these calls. */
export const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
};

const ADDRESS_CHANGED = "test:address-changed";
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (...args) => {
  replaceState(...args);
  window.dispatchEvent(new Event(ADDRESS_CHANGED));
};

/** Follows the address like the app router does, including `history.replaceState`. */
export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(
    (notify) => {
      window.addEventListener(ADDRESS_CHANGED, notify);
      return () => window.removeEventListener(ADDRESS_CHANGED, notify);
    },
    () => window.location.search,
  );
  return new URLSearchParams(search);
}

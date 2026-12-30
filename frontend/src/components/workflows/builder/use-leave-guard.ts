"use client";

import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api/client";
import type { DraftSaver } from "@/lib/workflows/draft-saver";

/** A link that was followed while the last changes could not be saved. */
export interface Blocked {
  href: string;
  /** Why they could not be saved. */
  reason: string;
}

/** The address a click on a link of this app leads to. Null: the browser handles the click. */
function destination(event: MouseEvent): string | null {
  const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  if (event.defaultPrevented || event.button !== 0 || modified) return null;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement)) return null;
  if (link.target === "_blank" || link.hasAttribute("download")) return null;
  const url = new URL(link.href, window.location.href);
  const here = window.location;
  if (url.origin !== here.origin) return null;
  if (url.pathname === here.pathname && url.search === here.search) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Keeps changes from being lost when the person leaves the builder.
 *
 * A link of the app is followed after the draft is saved, and when that fails the person is
 * asked first. Closing or reloading the tab with unsaved changes asks through the browser. Ways
 * out that cannot be held back, such as the back button, save in the background and say so when
 * that fails.
 */
export function useLeaveGuard(saver: DraftSaver, name: string, href: string) {
  const router = useRouter();
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  // The name changes with every key, and a change of it must not look like leaving the page.
  const label = useRef(name);
  // Whoever has just chosen to leave without saving does not need to be told again.
  const warned = useRef(false);
  useEffect(() => {
    label.current = name;
  }, [name]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (saver.isDirty) event.preventDefault();
    };
    const follow = (event: MouseEvent) => {
      if (!saver.isDirty) return;
      const target = destination(event);
      if (target === null) return;
      event.preventDefault();
      saver.flush().then(
        () => router.push(target),
        (error: unknown) => setBlocked({ href: target, reason: errorMessage(error) }),
      );
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", follow, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", follow, true);
    };
  }, [saver, router]);

  // The page is hidden or gone: what is left is saved without waiting for the usual pause.
  useLayoutEffect(
    () => () => {
      const silent = warned.current;
      warned.current = false;
      if (!saver.isDirty) return;
      saver.flush().catch((error: unknown) => {
        if (silent) return;
        toast.error(`The last changes to “${label.current}” were not saved.`, {
          description: errorMessage(error),
          action: { label: "Open", onClick: () => router.push(href) },
        });
      });
    },
    [saver, router, href],
  );

  return {
    blocked,
    stay: () => setBlocked(null),
    leave: () => {
      if (!blocked) return;
      warned.current = true;
      setBlocked(null);
      router.push(blocked.href);
    },
  };
}

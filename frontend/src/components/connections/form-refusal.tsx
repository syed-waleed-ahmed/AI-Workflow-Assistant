"use client";

import { useEffect, useRef } from "react";
import type { UseFormReturn } from "react-hook-form";
import { InlineError } from "@/components/common/states";
import { refusalOf, type ConnectionField, type ConnectionValues } from "@/lib/connections/form";
import { isNotSetUp } from "@/lib/query/connection-hooks";
import { NotSetUpNotice } from "./notice";

/** What the API said about a form as a whole. */
export interface Said {
  text: string;
  /** The server has no key to encrypt with. Nothing that was typed is wrong then. */
  notSetUp: boolean;
}

/**
 * Puts what the API said at the fields that it named, the cursor into the first of them, and
 * returns what belongs above the form.
 */
export function showRefusal(
  form: UseFormReturn<ConnectionValues>,
  error: unknown,
  shown: readonly ConnectionField[],
  fallback: string,
): Said | null {
  const refusal = refusalOf(error, shown, fallback);
  let first = true;
  for (const field of shown) {
    const message = refusal.fields[field];
    if (!message) continue;
    form.setError(field, { type: "server", message }, { shouldFocus: first });
    first = false;
  }
  return refusal.general ? { text: refusal.general, notSetUp: isNotSetUp(error) } : null;
}

/** Above the form, and brought into view: the form may be longer than the window. */
export function FormRefusal({ said }: { said: Said }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A statement, and nothing returned: a browser may answer a scroll with a promise, and React
    // would take that for the clean-up of this effect and fail when it calls it.
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [said]);
  return (
    <div ref={ref}>
      {said.notSetUp ? (
        <div role="alert">
          <NotSetUpNotice said={said.text}>
            Nothing is wrong with what you typed, and nothing of it was stored.
          </NotSetUpNotice>
        </div>
      ) : (
        <InlineError>{said.text}</InlineError>
      )}
    </div>
  );
}

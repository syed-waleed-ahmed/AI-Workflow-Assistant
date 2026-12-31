"use client";

import {
  Check,
  CircleAlert,
  CircleDashed,
  Loader2,
  Pencil,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import type { Connection } from "@/lib/api/types";
import { KIND_INFO } from "@/lib/connections/kinds";
import { formatRelative } from "@/lib/format";
import { useTestConnection } from "@/lib/query/connection-hooks";
import { cn } from "@/lib/utils";
import { KIND_ICONS } from "./kind-icons";

interface Look {
  label: string;
  tone: BadgeTone;
  icon: LucideIcon;
}

/** How the last try went. "Worked", not "works": it says what was found then. */
function lookOf(connection: Connection): Look {
  if (connection.tested_at === null) {
    return { label: "Not tried out yet", tone: "outline", icon: CircleDashed };
  }
  if (connection.test_error === null) return { label: "Worked", tone: "success", icon: Check };
  return { label: "Failed", tone: "danger", icon: CircleAlert };
}

/** When it was last tried out, as a number: the same moment may be written in two ways. */
function momentOf(connection: Connection): number | null {
  return connection.tested_at === null ? null : Date.parse(connection.tested_at);
}

interface ConnectionRowProps {
  connection: Connection;
  now: number;
  /** The id of the sentence that says what trying out does, for the button that does it. */
  aboutTrying: string;
  /** Both get the button that was pressed, so that the focus can return to it. */
  onChange: (button: HTMLElement) => void;
  onDelete: (button: HTMLElement) => void;
}

/** One connection of the list: what it is, where it leads, how the last try went, and what to do. */
export function ConnectionRow({
  connection,
  now,
  aboutTrying,
  onChange,
  onDelete,
}: ConnectionRowProps) {
  const test = useTestConnection();
  // What a try said belongs to the visit in which it was made. The row keeps how it went.
  const { reset } = test;
  useEffect(() => reset, [reset]);

  const KindIcon = KIND_ICONS[connection.kind];
  const { label, tone, icon: StateIcon } = lookOf(connection);
  // The answer of this visit, while the row still shows the try that it came from: not after
  // another try or new details. A connection that got new details while it was tried out comes
  // back as never tried, and what was found then was about the details before.
  const tried = test.data ? momentOf(test.data.connection) : null;
  const answer = test.data && tried !== null && tried === momentOf(connection) ? test.data : null;

  let message: { text: string; failed: boolean } | null = null;
  if (test.isPending) {
    message = { text: "Trying it out…", failed: false };
  } else if (test.isError) {
    const text = errorMessage(test.error, "It could not be tried out. Please try again.");
    message = { text, failed: true };
  } else if (answer) {
    message = { text: answer.message, failed: !answer.ok };
  } else if (connection.test_error !== null) {
    message = { text: connection.test_error, failed: true };
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-4 py-3 sm:flex-nowrap sm:px-5">
      <div className="min-w-0 flex-1 basis-full space-y-1 sm:basis-auto">
        <h2 className="text-sm leading-6 font-medium wrap-break-word">{connection.name}</h2>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5 text-muted-foreground">
          <Badge tone="neutral">
            <KindIcon aria-hidden="true" />
            {KIND_INFO[connection.kind].label}
          </Badge>
          <span className="min-w-0 wrap-break-word">{connection.summary}</span>
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
          <Badge tone={tone}>
            <StateIcon aria-hidden="true" />
            {label}
          </Badge>
          {connection.tested_at === null ? null : (
            <span>
              Tried out{" "}
              <time dateTime={connection.tested_at}>
                {formatRelative(connection.tested_at, now)}
              </time>
            </span>
          )}
        </p>
        {/* Always there, so that a screen reader says what a try found. The time above ticks, so it stays outside. */}
        <p
          role="status"
          className={cn(
            "text-sm leading-6 wrap-break-word",
            message?.failed ? "text-destructive-text" : "text-muted-foreground",
          )}
        >
          {message?.text}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          aria-label={`Try it out: ${connection.name}`}
          aria-describedby={aboutTrying}
          // Busy, not disabled: a disabled button drops the focus, and with it the place of
          // whoever uses the keyboard. The answer appears next to this button.
          aria-disabled={test.isPending || undefined}
          aria-busy={test.isPending || undefined}
          onClick={() => {
            if (!test.isPending) test.mutate(connection.id);
          }}
        >
          {test.isPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
          Try it out
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Change: ${connection.name}`}
          onClick={(event) => onChange(event.currentTarget)}
        >
          <Pencil aria-hidden="true" />
          Change
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete connection: ${connection.name}`}
          className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive-text"
          onClick={(event) => onDelete(event.currentTarget)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}

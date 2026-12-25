import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One ruled row of the settings page: what the setting is on the left, its controls on the right.
 * Rows are told apart by the rule between them, not by boxes.
 */
export function SettingsSection({
  id,
  title,
  description,
  children,
  danger = false,
}: {
  id: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      aria-labelledby={id}
      className="grid gap-x-10 gap-y-4 border-t border-border pt-6 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]"
    >
      <div className="space-y-1">
        <h2
          id={id}
          className={cn("text-base leading-6 font-semibold", danger && "text-destructive-text")}
        >
          {title}
        </h2>
        <p className="text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

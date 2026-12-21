import { cn } from "@/lib/utils";

/** The logomark: a tick on a ledger rule, the mark a checked figure gets. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-primary",
        className,
      )}
    >
      <svg viewBox="0 0 32 32" fill="none" className="size-full">
        <path
          d="M9 14.5 13.5 19 23 9.5"
          className="stroke-primary-foreground"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M8 24h16"
          className="stroke-primary-foreground"
          strokeOpacity="0.6"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 text-sm font-semibold tracking-tight",
        className,
      )}
    >
      <LogoMark />
      <span>AI Workflow Assistant</span>
    </span>
  );
}

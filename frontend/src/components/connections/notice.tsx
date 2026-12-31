import { Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface NoticeProps {
  /** Amber for something to weigh before going on, plain for something to know. */
  tone?: "warning" | "plain";
  children: ReactNode;
  className?: string;
}

/** A few sentences that belong to a form or a list, set apart from it. */
export function Notice({ tone = "plain", children, className }: NoticeProps) {
  const Icon = tone === "warning" ? TriangleAlert : Info;
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md px-3 py-2 text-sm leading-5",
        tone === "warning"
          ? "bg-warning-soft text-warning-text"
          : "border border-border bg-surface text-foreground",
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1 wrap-break-word">{children}</div>
    </div>
  );
}

/**
 * For a server that has no key to encrypt sign-in details with. `said` is the sentence of the API;
 * what follows says who can change it, because the person at the form often cannot.
 */
export function NotSetUpNotice({ said, children }: { said: string; children?: ReactNode }) {
  return (
    <Notice tone="warning">
      <p className="font-medium">{said}</p>
      <p>
        Whoever runs this server has to give it a key for encrypting sign-in details: the setting{" "}
        <code className="font-mono text-[13px]">CREDENTIALS_KEYS</code>. {children}
      </p>
    </Notice>
  );
}

import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";
import { BackLink } from "./links";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Link back to the parent list. */
  back?: { href: string; label: string };
  actions?: ReactNode;
  /** Lets the page put the focus on its title when what had the focus is gone. */
  titleRef?: Ref<HTMLHeadingElement>;
}

export function PageHeader({ title, description, back, actions, titleRef }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-3">
      {back ? <BackLink href={back.href}>{back.label}</BackLink> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className="text-xl leading-7 font-semibold tracking-tight wrap-break-word"
          >
            {title}
          </h1>
          {description ? (
            <div className="max-w-2xl text-sm leading-6 text-muted-foreground">{description}</div>
          ) : null}
        </div>
        {actions ? (
          <div data-print="hide" className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}

export function PageContainer({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8",
        className,
      )}
    >
      {children}
    </div>
  );
}

"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { Logo } from "@/components/brand/logo";
import { ClientOnly } from "@/components/common/client-only";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useUsage } from "@/lib/query/hooks";
import { useApprovals, useWorkflowsEnabled } from "@/lib/query/workflow-hooks";
import { analysisBlocked, usageLevel } from "@/lib/usage";
import { useHydrated } from "@/lib/use-browser-value";
import { cn } from "@/lib/utils";
import { APPROVALS, isCurrent, navGroups, type NavItem } from "./nav-items";

/** How many approvals wait, as a number to see and as words to hear. */
function WaitingCount() {
  const waiting = useApprovals().data?.total ?? 0;
  if (waiting === 0) return null;
  return (
    <>
      <span
        aria-hidden="true"
        className="tabular ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-primary px-1.5 text-xs font-semibold text-primary-foreground"
      >
        {waiting}
      </span>
      <span className="sr-only">, {waiting} waiting</span>
    </>
  );
}

interface NavListProps {
  items: readonly NavItem[];
  pathname: string | null;
  onNavigate?: () => void;
}

function NavList({ items, pathname, onNavigate }: NavListProps) {
  return (
    <ul className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
      {items.map((item) => {
        const active = isCurrent(item, pathname);
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                active
                  ? "bg-accent-soft font-semibold text-accent-text before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              {item.label}
              {item.href === APPROVALS ? <WaitingCount /> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function NavGroups({ pathname, onNavigate }: Omit<NavListProps, "items">) {
  // The server HTML does not know the account, so what depends on it follows in the browser.
  const enabled = useWorkflowsEnabled();
  const workflows = useHydrated() && enabled;
  return (
    <div className="divide-y divide-border">
      {navGroups(workflows).map((items) => (
        <NavList key={items[0]?.href} items={items} pathname={pathname} onNavigate={onNavigate} />
      ))}
    </div>
  );
}

function ActiveNavGroups({ onNavigate }: { onNavigate?: () => void }) {
  return <NavGroups pathname={usePathname()} onNavigate={onNavigate} />;
}

/** The current path is only known per request, so the highlighted item streams in. */
function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Suspense fallback={<NavGroups pathname={null} onNavigate={onNavigate} />}>
      <ActiveNavGroups onNavigate={onNavigate} />
    </Suspense>
  );
}

function SidebarUsage() {
  const usage = useUsage();
  if (!usage.data) return null;
  const { analyses_today: used, daily_analysis_limit: limit } = usage.data;
  const { percent, tone } = usageLevel(used, limit);
  const blocked = analysisBlocked(usage.data);
  return (
    <div className="space-y-2 rounded-md border border-border bg-background p-3">
      <p className="flex items-baseline justify-between text-xs">
        <span className="text-muted-foreground">Analyses (24h)</span>
        <span className="tabular font-medium">
          {used} of {limit}
        </span>
      </p>
      <Progress
        value={percent}
        tone={tone}
        aria-label={`Analyses used in the last 24 hours: ${used} of ${limit}`}
      />
      {blocked ? <p className="text-xs leading-5 text-warning-text">{blocked}</p> : null}
    </div>
  );
}

/** The content of the sidebar, which narrow screens show in a drawer. */
export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col gap-4 p-3">
      <Link href="/app" onClick={onNavigate} className="flex h-9 items-center rounded-md px-1.5">
        <Logo />
      </Link>
      <Button asChild size="sm" className="w-full">
        <Link href="/app/analyses/new" onClick={onNavigate}>
          <Plus aria-hidden="true" />
          New analysis
        </Link>
      </Button>
      <nav aria-label="Main" className="flex-1 overflow-y-auto">
        <Navigation onNavigate={onNavigate} />
      </nav>
      <ClientOnly>
        <SidebarUsage />
      </ClientOnly>
    </div>
  );
}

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
import { analysisBlocked, usageLevel } from "@/lib/usage";
import { cn } from "@/lib/utils";
import { isCurrent, NAV_ITEMS } from "./nav-items";

function NavList({ pathname, onNavigate }: { pathname: string | null; onNavigate?: () => void }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {NAV_ITEMS.map((item) => {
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
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ActiveNavList({ onNavigate }: { onNavigate?: () => void }) {
  return <NavList pathname={usePathname()} onNavigate={onNavigate} />;
}

/** The current path is only known per request, so the highlighted item streams in. */
function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Suspense fallback={<NavList pathname={null} onNavigate={onNavigate} />}>
      <ActiveNavList onNavigate={onNavigate} />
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

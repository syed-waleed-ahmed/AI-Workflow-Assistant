import {
  Cable,
  ChartColumn,
  CircleCheckBig,
  Database,
  LayoutDashboard,
  ListChecks,
  MessagesSquare,
  Settings,
  SlidersHorizontal,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Matches only the exact path (the dashboard), not everything below it. */
  exact?: boolean;
  /** Other sections that belong to this item, such as a report opened from an analysis. */
  also?: readonly string[];
}

export const APPROVALS = "/app/approvals";

const DASHBOARD: NavItem = {
  href: "/app",
  label: "Dashboard",
  icon: LayoutDashboard,
  exact: true,
};
const DATA: readonly NavItem[] = [
  { href: "/app/datasets", label: "Datasets", icon: Database },
  { href: "/app/analyses", label: "Analyses", icon: MessagesSquare, also: ["/app/reports"] },
  // What the analyst keeps to. Beside the analyses, because that is where one is chosen.
  { href: "/app/setups", label: "Set-ups", icon: SlidersHorizontal },
];
/** What the account did day by day. The limits of the account are on the settings page. */
const USAGE: NavItem = { href: "/app/usage", label: "Usage", icon: ChartColumn };
const SETTINGS: NavItem = { href: "/app/settings", label: "Settings", icon: Settings };
const AUTOMATION: readonly NavItem[] = [
  { href: "/app/workflows", label: "Workflows", icon: Workflow },
  { href: "/app/runs", label: "Runs", icon: ListChecks },
  { href: APPROVALS, label: "Approvals", icon: CircleCheckBig },
];

/** What workflows read from and send to. Without workflows nothing uses a connection. */
const CONNECTIONS: NavItem = { href: "/app/connections", label: "Connections", icon: Cable };

/** The sections of the app, in the groups and the order in which the navigation lists them. */
export function navGroups(workflows: boolean): readonly (readonly NavItem[])[] {
  return workflows
    ? [[DASHBOARD], AUTOMATION, DATA, [CONNECTIONS], [USAGE, SETTINGS]]
    : [[DASHBOARD, ...DATA, USAGE, SETTINGS]];
}

/** Whether the page at `pathname` belongs to this section. */
export function isCurrent(item: NavItem, pathname: string | null): boolean {
  if (!pathname) return false;
  if (item.exact) return pathname === item.href;
  return [item.href, ...(item.also ?? [])].some(
    (href) => pathname === href || pathname.startsWith(`${href}/`),
  );
}

import { Database, LayoutDashboard, MessagesSquare, Settings, type LucideIcon } from "lucide-react";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Matches only the exact path (the dashboard), not everything below it. */
  exact?: boolean;
  /** Other sections that belong to this item, such as a report opened from an analysis. */
  also?: readonly string[];
}

/** The sections of the app, in the order the sidebar and the command palette list them. */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/app", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/app/datasets", label: "Datasets", icon: Database },
  { href: "/app/analyses", label: "Analyses", icon: MessagesSquare, also: ["/app/reports"] },
  { href: "/app/settings", label: "Settings", icon: Settings },
];

/** Whether the page at `pathname` belongs to this section. */
export function isCurrent(item: NavItem, pathname: string | null): boolean {
  if (!pathname) return false;
  if (item.exact) return pathname === item.href;
  return [item.href, ...(item.also ?? [])].some(
    (href) => pathname === href || pathname.startsWith(`${href}/`),
  );
}

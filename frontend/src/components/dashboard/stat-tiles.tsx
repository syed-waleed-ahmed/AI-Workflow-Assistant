import Link from "next/link";

interface Stat {
  label: string;
  value: string;
  href: string;
}

/** Headline counts for a returning user as one ruled row, each leading to where they live. */
export function StatTiles({ stats }: { stats: readonly Stat[] }) {
  return (
    <ul className="grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border">
      {stats.map((stat) => (
        <li key={stat.label} className="min-w-0">
          <Link
            href={stat.href}
            aria-label={`${stat.label}: ${stat.value}`}
            className="flex h-full min-w-0 flex-col gap-0.5 px-3 py-3 transition-colors hover:bg-surface focus-visible:-outline-offset-2 sm:px-5"
          >
            <span className="truncate text-sm leading-5 text-muted-foreground">{stat.label}</span>
            <span className="tabular text-xl leading-7 font-semibold tracking-tight sm:text-2xl sm:leading-8">
              {stat.value}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

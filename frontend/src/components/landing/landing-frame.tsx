import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { LandingAuthLinks } from "./landing-auth-links";

const SECTION_LINKS = [
  { href: "#how-it-works", label: "How it works" },
  { href: "#features", label: "Features" },
] as const;

const NAV_LINK = "rounded-sm transition-colors hover:text-foreground";

function SectionLinks() {
  return SECTION_LINKS.map((link) => (
    <a key={link.href} href={link.href} className={NAV_LINK}>
      {link.label}
    </a>
  ));
}

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
        <Link href="/" className="rounded-md" aria-label="AI Workflow Assistant home">
          <Logo className="[&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
        </Link>
        <nav
          aria-label="Sections"
          className="ml-4 hidden items-center gap-5 text-sm text-muted-foreground md:flex"
        >
          <SectionLinks />
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <ThemeToggle />
          <LandingAuthLinks />
        </div>
      </div>
    </header>
  );
}

export function LandingFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <Logo className="text-foreground" />
        <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
          <SectionLinks />
          <Link href="/login" className={NAV_LINK}>
            Sign in
          </Link>
          <Link href="/register" className={NAV_LINK}>
            Create an account
          </Link>
        </nav>
      </div>
    </footer>
  );
}

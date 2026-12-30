"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { SkipLink } from "@/components/common/links";
import { RefreshNotice } from "@/components/common/refresh-notice";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { CommandMenu } from "./command-menu";
import { Sidebar } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";
import { UserMenu } from "./user-menu";

/** The signed-in frame: sidebar on wide screens, a drawer on narrow ones, and a top bar. */
export function AppShell({ children }: { children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <div className="flex min-h-dvh flex-1">
      <SkipLink />

      <aside
        data-print="hide"
        className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-border bg-surface lg:block"
      >
        <Sidebar />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header
          data-print="hide"
          className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4 sm:px-6"
        >
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="lg:hidden"
                aria-label="Open navigation"
              >
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent>
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              <SheetDescription className="sr-only">
                Move between the sections of the app.
              </SheetDescription>
              <Sidebar onNavigate={() => setDrawerOpen(false)} />
            </SheetContent>
          </Sheet>
          <Link
            href="/app"
            className="rounded-md lg:hidden"
            aria-label="AI Workflow Assistant dashboard"
          >
            <Logo className="[&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
          </Link>
          {/* Pushed right next to the account controls on narrow screens, where the logo leads. */}
          <CommandMenu className="ml-auto lg:ml-0 lg:w-72" />
          <div className="flex items-center gap-1.5 lg:ml-auto">
            <ThemeToggle />
            <UserMenu />
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          <RefreshNotice />
          {children}
        </main>
      </div>
    </div>
  );
}

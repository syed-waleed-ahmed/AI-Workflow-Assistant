"use client";

import { CircleUser, LogOut, Settings } from "lucide-react";
import Link from "next/link";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMe } from "@/lib/query/hooks";
import { useSignOut } from "./use-sign-out";

/** Who is signed in, the settings and signing out. */
export function UserMenu() {
  const me = useMe();
  const { signOut, pending } = useSignOut();
  const initials = (me.data?.name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {initials ? (
            <span
              aria-hidden="true"
              className="flex size-7 items-center justify-center rounded-full border border-primary bg-accent-soft text-xs font-semibold text-accent-text"
            >
              {initials}
            </span>
          ) : (
            <CircleUser className="size-5" aria-hidden="true" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {me.data ? (
          <>
            <DropdownMenuLabel className="space-y-0.5">
              <span className="block truncate text-sm font-medium text-foreground">
                {me.data.name}
              </span>
              <span className="block truncate font-normal">{me.data.email}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem asChild>
          <Link href="/app/settings">
            <Settings aria-hidden="true" />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={signOut} disabled={pending}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

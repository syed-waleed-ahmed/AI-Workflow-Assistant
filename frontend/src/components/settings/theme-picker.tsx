"use client";

import { useTheme } from "next-themes";
import { THEME_OPTIONS } from "@/components/layout/theme-toggle";
import { useHydrated } from "@/lib/use-browser-value";

export function ThemePicker() {
  const { theme, setTheme } = useTheme();
  // The stored preference is only known in the browser; avoid a server/client mismatch.
  const hydrated = useHydrated();
  const current = hydrated ? (theme ?? "system") : null;
  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="grid max-w-md grid-cols-3 gap-2">
        {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
          <label
            key={value}
            className="flex cursor-pointer flex-col items-center gap-2 rounded-md border border-input px-3 py-3 text-sm transition-colors hover:bg-surface has-checked:border-primary has-checked:bg-accent-soft has-checked:font-semibold has-checked:text-accent-text has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
          >
            <input
              type="radio"
              name="theme"
              value={value}
              checked={current === value}
              onChange={() => setTheme(value)}
              className="sr-only"
            />
            <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

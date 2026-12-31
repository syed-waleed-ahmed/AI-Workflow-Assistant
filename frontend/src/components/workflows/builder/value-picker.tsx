"use client";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { formatCell } from "@/lib/format";
import { STEP_INFO } from "@/lib/workflows/steps";
import type { ValueGroup, ValueOption } from "@/lib/workflows/values";

interface ValuePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the step can use, nearest step first. */
  groups: readonly ValueGroup[];
  onChoose: (option: ValueOption) => void;
  /** Prevent its default to put the focus somewhere else than on what opened the picker. */
  onCloseAutoFocus?: (event: Event) => void;
}

/** Lists the values of the steps that run before this one, with what each was in the last run. */
export function ValuePicker({
  open,
  onOpenChange,
  groups,
  onChoose,
  onCloseAutoFocus,
}: ValuePickerProps) {
  const examples = groups.some((group) =>
    group.options.some((option) => option.example !== undefined),
  );
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Choose a value"
      description="The values of the steps that run before this one, nearest step first."
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <CommandInput placeholder="Search the values of earlier steps" />
      <CommandList>
        <CommandEmpty>No value matches.</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup
            key={group.step.id}
            heading={`${group.step.name} · ${STEP_INFO[group.step.type].label}`}
          >
            {group.options.map((option) => (
              <CommandItem
                key={option.path}
                value={`${group.step.name} ${option.label} ${option.path}`}
                onSelect={() => {
                  onChoose(option);
                  onOpenChange(false);
                }}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {option.example === undefined ? null : (
                  <span className="tabular ml-auto max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                    {formatCell(option.example)}
                  </span>
                )}
              </CommandItem>
            ))}
            {group.needsRun ? (
              <p className="px-2.5 py-1.5 text-xs leading-5 text-muted-foreground">
                Its values are known once it has run. Run a test, and they are listed here.
              </p>
            ) : null}
          </CommandGroup>
        ))}
      </CommandList>
      {examples ? (
        <p className="border-t border-border px-4 py-2 text-xs leading-5 text-muted-foreground">
          On the right: what the value was in the last run.
        </p>
      ) : null}
    </CommandDialog>
  );
}

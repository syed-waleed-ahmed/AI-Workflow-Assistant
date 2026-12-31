"use client";

import { useRef, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { StepType } from "@/lib/api/types";
import { STEP_INFO, STEP_TYPES } from "@/lib/workflows/steps";

interface AddStepMenuProps {
  /** Where the step is added, as the menu says it: "After Sales". */
  heading: string;
  /** The button that opens the menu. */
  children: ReactNode;
  onAdd: (type: StepType) => void;
  /** Called when the menu has closed after a step was added, to put the focus on the new step. */
  onAdded: () => void;
}

/** The kinds of step to choose from, each with what it does. */
export function AddStepMenu({ heading, children, onAdd, onAdded }: AddStepMenuProps) {
  const added = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={8}
        className="w-96 max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={(event) => {
          if (!added.current) return;
          added.current = false;
          event.preventDefault();
          onAdded();
        }}
      >
        <DropdownMenuLabel>{heading}</DropdownMenuLabel>
        {STEP_TYPES.map((type) => (
          <DropdownMenuItem
            key={type}
            className="flex-col items-start gap-0 py-1.5"
            onSelect={() => {
              added.current = true;
              onAdd(type);
            }}
          >
            <span className="font-medium">{STEP_INFO[type].label}</span>
            <span className="text-xs leading-5 text-muted-foreground">
              {STEP_INFO[type].description}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

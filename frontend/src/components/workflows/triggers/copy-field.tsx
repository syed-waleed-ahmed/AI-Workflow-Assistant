"use client";

import { Check, Copy } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface CopyFieldProps {
  label: string;
  value: string;
  /** What the button copies, as the button names it: "the address". */
  noun: string;
  note: ReactNode;
  autoFocus?: boolean;
}

/** A text that is shown once, to be copied: selected when it gets the focus, with a button. */
export function CopyField({ label, value, noun, note, autoFocus = false }: CopyFieldProps) {
  const id = useId();
  const [copied, setCopied] = useState<boolean | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        readOnly
        autoFocus={autoFocus}
        rows={2}
        value={value}
        spellCheck={false}
        onFocus={(event) => event.currentTarget.select()}
        aria-describedby={`${id}-note`}
        className="min-h-0 resize-none font-mono text-[13px] break-all"
      />
      <p id={`${id}-note`} className="text-xs leading-5 text-muted-foreground">
        {note}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          Copy {noun}
        </Button>
        <p role="status" className="text-sm leading-5 text-muted-foreground">
          {copied === null
            ? null
            : copied
              ? "Copied."
              : "It could not be copied. Select the text and copy it yourself."}
        </p>
      </div>
    </div>
  );
}

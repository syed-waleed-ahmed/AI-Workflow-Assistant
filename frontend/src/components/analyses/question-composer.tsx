"use client";

import { ArrowUp } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { MAX_QUESTION_LENGTH, questionSchema } from "@/lib/validation";
import { cn } from "@/lib/utils";

interface QuestionComposerProps {
  /** Called with the cleaned question. Reject to keep the text in the box. */
  onSubmit: (question: string) => Promise<unknown>;
  label: string;
  placeholder?: string;
  submitLabel?: string;
  pending?: boolean;
  /** Why nothing can be sent now. The question can still be written. */
  blockedReason?: string | null;
  suggestions?: readonly string[];
  suggestionsLabel?: string;
  /** Keeps suggestions on one scrollable line, for a composer pinned to the bottom of the page. */
  compactSuggestions?: boolean;
  rows?: number;
  autoFocus?: boolean;
}

/** A question box with validation, Enter-to-send, and optional suggested questions. */
export function QuestionComposer({
  onSubmit,
  label,
  placeholder = "Ask a question about this dataset…",
  submitLabel = "Ask",
  pending = false,
  blockedReason = null,
  suggestions = [],
  suggestionsLabel = "Suggested questions (selecting one sends it)",
  compactSuggestions = false,
  rows = 2,
  autoFocus = false,
}: QuestionComposerProps) {
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const blocked = pending || blockedReason !== null;

  /** Sends the text of the box, or a suggestion, which leaves a draft in the box alone. */
  const submit = async (text: string, suggested = false) => {
    if (blocked) return;
    const parsed = questionSchema.safeParse(text);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a question.");
      return;
    }
    setError(null);
    // A button loses the keyboard focus when it is disabled; the box takes it over.
    const byKeyboard = document.activeElement?.matches(":focus-visible") ?? false;
    try {
      await onSubmit(parsed.data);
      if (!suggested) setValue("");
    } catch {
      // The caller reports the failure; the text stays so it can be sent again.
    }
    if (byKeyboard && document.activeElement === document.body) boxRef.current?.focus();
  };

  const onFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit(value);
    }
  };

  const remaining = MAX_QUESTION_LENGTH - value.length;
  const describedBy = `${id}-${error ? "error" : "blocked"} ${id}-hint`;

  return (
    <div className="flex flex-col gap-3">
      {suggestions.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground" id={`${id}-suggestions`}>
            {suggestionsLabel}
          </p>
          <ul
            className={cn("flex gap-2", compactSuggestions ? "overflow-x-auto pb-1" : "flex-wrap")}
            aria-labelledby={`${id}-suggestions`}
          >
            {suggestions.map((suggestion) => (
              <li key={suggestion} className={compactSuggestions ? "shrink-0" : "max-w-full"}>
                <button
                  type="button"
                  disabled={blocked}
                  onClick={() => void submit(suggestion, true)}
                  title={compactSuggestions ? suggestion : undefined}
                  className={cn(
                    "rounded-md border border-border bg-background px-3 py-1.5 text-left text-sm leading-5 text-foreground transition-colors hover:border-primary hover:bg-accent-soft disabled:pointer-events-none disabled:opacity-50",
                    compactSuggestions ? "block max-w-[min(22rem,75vw)] truncate" : "max-w-full",
                  )}
                >
                  {suggestion}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form onSubmit={onFormSubmit} noValidate className="flex flex-col gap-1.5">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <div className="flex items-end gap-2 rounded-lg border border-input bg-background p-2 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-ring">
          <Textarea
            id={id}
            ref={boxRef}
            value={value}
            rows={rows}
            autoFocus={autoFocus}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder={placeholder}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={onKeyDown}
            className="max-h-48 min-h-10 flex-1 resize-none border-0 px-2 py-1.5 shadow-none focus-visible:outline-none"
          />
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="submit"
              size="sm"
              loading={pending}
              disabled={blocked || value.trim().length === 0}
            >
              {pending ? null : <ArrowUp aria-hidden="true" />}
              {submitLabel}
            </Button>
          </div>
        </div>
        <div className="flex items-start justify-between gap-3 px-1 text-xs leading-5">
          {error ? (
            <p id={`${id}-error`} role="alert" className="font-medium text-destructive-text">
              {error}
            </p>
          ) : (
            <p id={`${id}-blocked`} className="text-warning-text">
              {blockedReason}
            </p>
          )}
          <p id={`${id}-hint`} className="shrink-0 text-muted-foreground">
            {remaining <= 200 ? (
              <span className="tabular">{remaining} characters left</span>
            ) : (
              "Enter sends, Shift+Enter starts a new line"
            )}
          </p>
        </div>
      </form>
    </div>
  );
}

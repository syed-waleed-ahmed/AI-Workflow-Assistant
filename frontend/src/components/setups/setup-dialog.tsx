"use client";

import { useId, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { Field, fieldDescribedBy } from "@/components/common/form-field";
import { InlineError } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AnalystSetup } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { useSaveSetup, useSetupOptions } from "@/lib/query/setup-hooks";
import {
  limitCheck,
  refusalOf,
  requestOf,
  saysSomething,
  valuesOf,
  type SetupValues,
} from "@/lib/setups/form";

const TYPED = ["name", "instructions", "maxRounds", "maxToolCalls"] as const;
/** Until the server has said its own. It refuses a longer text in any case. */
const USUAL_LENGTH = 1200;

interface ToolsProps {
  id: string;
  /** The names of the chosen tools, or null when the analyst may use every tool. */
  chosen: readonly string[] | null;
  onChange: (chosen: readonly string[] | null) => void;
  /** What the form or the API said about the choice. */
  said: string | null;
}

/** Every tool, or only the ones that are ticked. */
function Tools({ id, chosen, onChange, said }: ToolsProps) {
  const options = useSetupOptions();
  const toggle = (name: string, on: boolean) => {
    const before = chosen ?? [];
    onChange(on ? [...before, name] : before.filter((item) => item !== name));
  };
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={said ? `${id}-said` : undefined}>
      <legend className="mb-1.5 text-sm leading-5 font-medium">Tools</legend>
      <div className="flex items-center gap-2">
        <input
          id={`${id}-all`}
          type="radio"
          name={`${id}-which`}
          className="size-4 shrink-0 accent-primary"
          checked={chosen === null}
          onChange={() => onChange(null)}
        />
        <Label htmlFor={`${id}-all`}>Every tool</Label>
      </div>
      <div className="flex items-center gap-2">
        <input
          id={`${id}-some`}
          type="radio"
          name={`${id}-which`}
          className="size-4 shrink-0 accent-primary"
          checked={chosen !== null}
          onChange={() => onChange([])}
        />
        <Label htmlFor={`${id}-some`}>Only the tools I tick</Label>
      </div>
      {chosen === null ? null : options.data ? (
        <ul className="flex flex-col gap-2 rounded-md border border-border p-3">
          {options.data.tools.map((tool) => (
            <li key={tool.name} className="flex items-start gap-2">
              <input
                id={`${id}-${tool.name}`}
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-primary"
                checked={chosen.includes(tool.name)}
                aria-describedby={`${id}-${tool.name}-about`}
                onChange={(event) => toggle(tool.name, event.target.checked)}
              />
              <span className="min-w-0">
                <Label htmlFor={`${id}-${tool.name}`}>{tool.title}</Label>
                <span
                  id={`${id}-${tool.name}-about`}
                  className="block text-xs leading-5 text-muted-foreground"
                >
                  {tool.description}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : options.isError ? (
        <p className="text-sm leading-6 text-muted-foreground">
          The tools of this server could not be loaded.{" "}
          <Button variant="link" onClick={() => void options.refetch()}>
            Try again
          </Button>
        </p>
      ) : (
        <p className="text-sm leading-6 text-muted-foreground">Loading the tools…</p>
      )}
      {said ? (
        <p
          id={`${id}-said`}
          role="alert"
          className="text-xs leading-5 font-medium text-destructive-text"
        >
          {said}
        </p>
      ) : null}
    </fieldset>
  );
}

interface SetupDialogProps {
  /** The set-up to change, or null for a new one. */
  setup: AnalystSetup | null;
  onClose: () => void;
  /** Lets the page put the focus somewhere else when what opened the dialog is gone. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * The form of a set-up, for a new one and for one that exists: both send the set-up as a whole.
 * It is on the page only while it is open, so nothing that was typed outlives it.
 */
export function SetupDialog({ setup, onClose, onCloseAutoFocus }: SetupDialogProps) {
  const id = useId();
  const options = useSetupOptions().data;
  const save = useSaveSetup(setup?.id ?? null);
  const form = useForm<SetupValues>({ defaultValues: valuesOf(setup) });
  const [tools, setTools] = useState<readonly string[] | null>(setup?.tools ?? null);
  const [said, setSaid] = useState<string | null>(null);
  const [toolsSaid, setToolsSaid] = useState<string | null>(null);
  const typed = useWatch({ control: form.control, name: "instructions" }).trim().length;
  const longest = options?.instructions_max ?? USUAL_LENGTH;
  const errors = form.formState.errors;

  const submit = form.handleSubmit((values) => {
    setSaid(null);
    setToolsSaid(null);
    if (tools !== null && tools.length === 0) {
      setToolsSaid("Tick at least one tool, or allow every tool.");
      return;
    }
    const request = requestOf(values, tools);
    if (!saysSomething(request)) {
      setSaid("A set-up needs instructions, a choice of tools or a limit.");
      return;
    }
    save.mutate(request, {
      onSuccess: () => {
        toast.success(setup ? "Set-up saved" : "Set-up created");
        onClose();
      },
      onError: (error) => {
        const refusal = refusalOf(error, "The set-up could not be saved. Please try again.");
        let first = true;
        for (const field of TYPED) {
          const message = refusal.fields[field];
          if (!message) continue;
          form.setError(field, { type: "server", message }, { shouldFocus: first });
          first = false;
        }
        setToolsSaid(refusal.fields.tools ?? null);
        setSaid(refusal.general);
      },
    });
  });

  const control = (name: (typeof TYPED)[number], hint: boolean) => ({
    id: `${id}-${name}`,
    "aria-invalid": errors[name] ? (true as const) : undefined,
    "aria-describedby": fieldDescribedBy(`${id}-${name}`, errors[name]?.message, hint),
    autoComplete: "off",
  });
  const serverLimit = (most: number | undefined) =>
    most === undefined
      ? "Leave empty for the limit of this server."
      : `Leave empty for the limit of this server, which is ${most}.`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        // A click next to a form with a text in it must not lose the text.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{setup ? "Change set-up" : "New set-up"}</DialogTitle>
            <DialogDescription>
              {setup
                ? "Analyses that were started with this set-up keep the copy they took. The change holds for analyses that start from now on."
                : "What the analyst keeps to in every analysis that you start with this set-up."}
            </DialogDescription>
          </DialogHeader>
          {said ? <InlineError>{said}</InlineError> : null}
          <Field
            id={`${id}-name`}
            label="Name"
            error={errors.name?.message}
            hint="You choose the set-up by this name. For example: Monthly sales review."
          >
            <Input
              {...control("name", true)}
              autoFocus
              maxLength={80}
              {...form.register("name", {
                validate: (value) => value.trim() !== "" || "Enter a name.",
              })}
            />
          </Field>
          <Field
            id={`${id}-instructions`}
            label="Instructions"
            error={errors.instructions?.message}
            hint={
              <>
                What your terms mean, what to look at, and who the report is for. For example:
                “Revenue means the column net_amount. Compare each month with the one before. Write
                for a sales manager.” They do not change where figures come from: every number is
                still computed from your data and checked.{" "}
                <span className="tabular">
                  {formatInteger(typed)} of {formatInteger(longest)} characters.
                </span>
              </>
            }
          >
            <Textarea
              {...control("instructions", true)}
              rows={6}
              {...form.register("instructions", {
                validate: (value) =>
                  value.trim().length <= longest ||
                  `Instructions have at most ${formatInteger(longest)} characters.`,
              })}
            />
          </Field>
          <Tools
            id={`${id}-tools`}
            chosen={tools}
            said={toolsSaid}
            onChange={(chosen) => {
              setToolsSaid(null);
              setTools(chosen);
            }}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={`${id}-maxRounds`}
              label="Rounds of computations, at most"
              error={errors.maxRounds?.message}
              hint={`In a round the analyst asks for computations and reads their results. ${serverLimit(options?.max_rounds)}`}
            >
              <Input
                {...control("maxRounds", true)}
                inputMode="numeric"
                {...form.register("maxRounds", {
                  validate: limitCheck(options?.max_rounds, "rounds"),
                })}
              />
            </Field>
            <Field
              id={`${id}-maxToolCalls`}
              label="Computations, at most"
              error={errors.maxToolCalls?.message}
              hint={`Every table or figure that a tool works out is one. ${serverLimit(options?.max_tool_calls)}`}
            >
              <Input
                {...control("maxToolCalls", true)}
                inputMode="numeric"
                {...form.register("maxToolCalls", {
                  validate: limitCheck(options?.max_tool_calls, "computations"),
                })}
              />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {setup ? "Save set-up" : "Create set-up"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

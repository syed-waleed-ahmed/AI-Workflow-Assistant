"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useId, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { Field, fieldDescribedBy } from "@/components/common/form-field";
import { TextLink } from "@/components/common/links";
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
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api/client";
import type { WorkflowTemplate } from "@/lib/api/types";
import { useCreateWorkflow, useWorkflowTemplates } from "@/lib/query/workflow-hooks";
import { workflowNameSchema, type WorkflowNameValues } from "@/lib/validation";
import { STEP_INFO, stepsOf } from "@/lib/workflows/steps";

interface NewWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** What is left to do in a workflow made from this template, in the words of the API. */
function leftToSet(template: WorkflowTemplate): string {
  const open = template.problems.errors ?? [];
  const analyses = stepsOf(template.definition).some((step) => step.type === "analyse");
  const first =
    open.length === 0
      ? "It can be published as it is."
      : `Before it can be published: ${open.map((problem) => problem.message).join(" ")}`;
  return analyses
    ? `${first} Every run counts as one analysis of your daily allowance, in a test too.`
    : first;
}

/** The datasets that the templates read, by the name they look for. */
function datasetsOf(templates: readonly WorkflowTemplate[]): string[] {
  const names = templates.flatMap((template) =>
    stepsOf(template.definition).flatMap((step) =>
      step.type === "get_data" && step.config.source === "newest_dataset" ? [step.config.name] : [],
    ),
  );
  return [...new Set(names.filter((name): name is string => Boolean(name)))];
}

interface StartOptionProps {
  group: string;
  checked: boolean;
  onChoose: () => void;
  title: string;
  description: string;
  children?: ReactNode;
}

/**
 * One thing to start from. Its title is the name of the choice and the rest describes it, so a
 * screen reader says the short name first instead of the whole card.
 */
function StartOption({ group, checked, onChoose, title, description, children }: StartOptionProps) {
  const id = useId();
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 has-checked:border-ring has-checked:bg-accent-soft">
      <input
        type="radio"
        name={group}
        checked={checked}
        onChange={onChoose}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-about`}
        className="mt-1 accent-(--primary)"
      />
      <span className="min-w-0">
        <span id={`${id}-title`} className="block text-sm leading-5 font-medium">
          {title}
        </span>{" "}
        <span id={`${id}-about`} className="block">
          <span className="block text-sm leading-5 text-muted-foreground">{description}</span>{" "}
          {children}
        </span>
      </span>
    </label>
  );
}

/** Asks for a name and what to start from, creates the workflow and opens it. */
export function NewWorkflowDialog({ open, onOpenChange }: NewWorkflowDialogProps) {
  const router = useRouter();
  const group = useId();
  const create = useCreateWorkflow();
  const templates = useWorkflowTemplates(open);
  const [startId, setStartId] = useState<string | null>(null);
  const form = useForm<WorkflowNameValues>({
    resolver: zodResolver(workflowNameSchema),
    defaultValues: { name: "" },
  });
  const error = form.formState.errors.name?.message;
  const items = templates.data?.items ?? [];
  const chosen = items.find((item) => item.id === startId) ?? null;
  const datasets = datasetsOf(items);

  const close = () => {
    create.reset();
    form.reset();
    setStartId(null);
    onOpenChange(false);
  };
  const choose = (template: WorkflowTemplate | null) => {
    // The name follows the choice until the person has written one of their own.
    const name = form.getValues("name").trim();
    if (name === "" || items.some((item) => item.name === name)) {
      form.setValue("name", template?.name ?? "", { shouldValidate: form.formState.isSubmitted });
    }
    setStartId(template?.id ?? null);
  };
  const submit = form.handleSubmit(({ name }) =>
    create.mutate(
      chosen ? { name, description: chosen.description, definition: chosen.definition } : { name },
      {
        onSuccess: (workflow) => {
          close();
          router.push(`/app/workflows/${workflow.id}`);
        },
      },
    ),
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else if (!create.isPending) close();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>New workflow</DialogTitle>
          <DialogDescription>
            Give it a name and choose what it starts from. It is a draft, and nothing runs until you
            publish it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <Field id="workflow-name" label="Name" error={error}>
            <Input
              id="workflow-name"
              autoComplete="off"
              placeholder="For example: weekly sales check"
              aria-invalid={error ? true : undefined}
              aria-describedby={fieldDescribedBy("workflow-name", error)}
              {...form.register("name")}
            />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm leading-none font-medium">Start from</legend>
            <StartOption
              group={group}
              checked={chosen === null}
              onChoose={() => choose(null)}
              title="An empty workflow"
              description="No steps yet. You add them one by one."
            />
            {items.map((template) => (
              <StartOption
                key={template.id}
                group={group}
                checked={chosen?.id === template.id}
                onChoose={() => choose(template)}
                title={template.name}
                description={template.description}
              >
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                  Steps:{" "}
                  {stepsOf(template.definition)
                    .map((step) => STEP_INFO[step.type].label)
                    .join(", ")}
                  . {leftToSet(template)}
                </span>
              </StartOption>
            ))}
            {templates.isPending ? (
              <p role="status" className="text-sm text-muted-foreground">
                Loading the templates…
              </p>
            ) : null}
            {templates.isError ? (
              <p className="text-sm text-muted-foreground">
                The templates could not be loaded. You can start with an empty workflow.
              </p>
            ) : null}
          </fieldset>
          {datasets.length > 0 ? (
            <p className="text-sm leading-6 text-muted-foreground">
              A template reads the newest dataset named {datasets.join(" or ")}. That is the sample:
              load it on <TextLink href="/app/datasets">Datasets</TextLink> with “Try the sample
              dataset”, or choose your own dataset in the first step.
            </p>
          ) : null}
          {create.isError ? (
            <InlineError>
              {errorMessage(create.error, "The workflow could not be created.")}
            </InlineError>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

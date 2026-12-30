"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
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
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api/client";
import { useCreateWorkflow } from "@/lib/query/workflow-hooks";
import { workflowNameSchema, type WorkflowNameValues } from "@/lib/validation";

interface NewWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Asks for a name, creates the workflow and opens it. */
export function NewWorkflowDialog({ open, onOpenChange }: NewWorkflowDialogProps) {
  const router = useRouter();
  const create = useCreateWorkflow();
  const form = useForm<WorkflowNameValues>({
    resolver: zodResolver(workflowNameSchema),
    defaultValues: { name: "" },
  });
  const error = form.formState.errors.name?.message;

  const close = () => {
    create.reset();
    form.reset();
    onOpenChange(false);
  };
  const submit = form.handleSubmit(({ name }) =>
    create.mutate(
      { name },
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
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New workflow</DialogTitle>
          <DialogDescription>
            Give it a name. It starts as a draft without steps, and nothing runs until you publish
            it.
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

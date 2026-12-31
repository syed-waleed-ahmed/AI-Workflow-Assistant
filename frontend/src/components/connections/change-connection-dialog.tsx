"use client";

import { useId, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Connection } from "@/lib/api/types";
import {
  detailsOf,
  emptyValues,
  fieldsOf,
  type ConnectionField,
  type ConnectionValues,
} from "@/lib/connections/form";
import { KIND_INFO } from "@/lib/connections/kinds";
import { useChangeConnection } from "@/lib/query/connection-hooks";
import { DetailsFields, NameField } from "./connection-fields";
import { FormRefusal, showRefusal, type Said } from "./form-refusal";
import { Notice } from "./notice";
import { SigningSecret } from "./signing-secret";

interface ChangeConnectionDialogProps {
  connection: Connection;
  onClose: () => void;
  /** Lets the page put the focus somewhere else when what opened the dialog is gone. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * A new name, new details, or both. The stored details never come back from the API, so there is
 * nothing to edit: new ones are typed into an empty form and replace the old ones as a whole.
 */
export function ChangeConnectionDialog({
  connection,
  onClose,
  onCloseAutoFocus,
}: ChangeConnectionDialogProps) {
  const id = useId();
  const { kind } = connection;
  const change = useChangeConnection();
  const form = useForm<ConnectionValues>({ defaultValues: emptyValues(kind, connection.name) });
  const [replacing, setReplacing] = useState(false);
  // After "Keep the stored details", the button that brings the form back gets the focus.
  const [kept, setKept] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const saved = change.data;
  const secret = saved?.signing_secret ?? null;

  const keepStored = () => {
    // Nothing of what was typed for the new details stays in the form.
    for (const field of Object.keys(emptyValues(kind)) as ConnectionField[]) {
      if (field !== "name") form.resetField(field);
    }
    setReplacing(false);
    setKept(true);
  };

  const submit = form.handleSubmit((values) => {
    const name = values.name.trim();
    const renamed = name !== connection.name;
    if (!renamed && !replacing) {
      onClose();
      return;
    }
    setSaid(null);
    change.mutate(
      {
        id: connection.id,
        ...(renamed ? { name } : {}),
        ...(replacing ? { details: detailsOf(kind, values) } : {}),
      },
      {
        onSuccess: (answer) => {
          if (answer.signing_secret) return;
          toast.success("Connection changed");
          onClose();
        },
        onError: (error) =>
          setSaid(
            showRefusal(
              form,
              error,
              ["name", ...(replacing ? fieldsOf(kind, form.getValues("login")) : [])],
              "The connection could not be changed. Please try again.",
            ),
          ),
      },
    );
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !change.isPending) onClose();
      }}
    >
      <DialogContent
        hideClose={secret !== null}
        onCloseAutoFocus={onCloseAutoFocus}
        // A form with secrets, or a secret that is shown once: a click next to it must not lose them.
        onInteractOutside={
          replacing || secret !== null ? (event) => event.preventDefault() : undefined
        }
        onEscapeKeyDown={secret === null ? undefined : (event) => event.preventDefault()}
      >
        {saved && secret !== null ? (
          <SigningSecret name={saved.name} secret={secret} replaced onDone={onClose} />
        ) : (
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Change connection</DialogTitle>
              <DialogDescription>
                {KIND_INFO[kind].label}: {connection.summary}
              </DialogDescription>
            </DialogHeader>
            {said ? <FormRefusal said={said} /> : null}
            <NameField form={form} id={id} />
            <div
              role="group"
              aria-labelledby={`${id}-details`}
              className="flex flex-col gap-4 border-t border-border pt-4"
            >
              <h3 id={`${id}-details`} className="text-sm leading-5 font-medium">
                {replacing ? "New details" : "Details"}
              </h3>
              {replacing ? (
                <>
                  <Notice>
                    <p>
                      New details replace the stored ones as a whole: nothing of them is kept. Fill
                      in every field again, with every secret.
                    </p>
                    {kind === "webhook" ? (
                      <p>
                        To keep the signing secret that your receiver knows, enter it again. Left
                        empty, the server makes a new one.
                      </p>
                    ) : null}
                  </Notice>
                  <DetailsFields kind={kind} form={form} id={id} autoFocus />
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={keepStored}
                    disabled={change.isPending}
                  >
                    Keep the stored details
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-sm leading-5 text-muted-foreground">
                    The stored details stay as they are. They are never shown, so they can only be
                    replaced as a whole.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    autoFocus={kept}
                    onClick={() => setReplacing(true)}
                    disabled={change.isPending}
                  >
                    Enter new details
                  </Button>
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={change.isPending}>
                Cancel
              </Button>
              <Button type="submit" loading={change.isPending}>
                Save changes
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { ArrowLeft } from "lucide-react";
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
import type { ConnectionKind } from "@/lib/api/types";
import { detailsOf, emptyValues, fieldsOf, type ConnectionValues } from "@/lib/connections/form";
import { KIND_INFO, KINDS } from "@/lib/connections/kinds";
import { useConnectionsNotSetUp, useCreateConnection } from "@/lib/query/connection-hooks";
import { DetailsFields, NameField } from "./connection-fields";
import { FormRefusal, showRefusal, type Said } from "./form-refusal";
import { KIND_ICONS } from "./kind-icons";
import { NotSetUpNotice } from "./notice";
import { SigningSecret } from "./signing-secret";

type Create = ReturnType<typeof useCreateConnection>;

interface KindStepProps {
  /** The kind whose form was left: its button gets the focus back. */
  left: ConnectionKind | null;
  onChoose: (kind: ConnectionKind) => void;
}

function KindStep({ left, onChoose }: KindStepProps) {
  const notSetUp = useConnectionsNotSetUp();
  return (
    <>
      <DialogHeader>
        <DialogTitle>New connection</DialogTitle>
        <DialogDescription>
          Choose what a workflow should reach. The sign-in details that you enter next are stored
          encrypted and are never shown again.
        </DialogDescription>
      </DialogHeader>
      {notSetUp ? (
        <NotSetUpNotice said={notSetUp}>
          Until then a new connection cannot be saved.
        </NotSetUpNotice>
      ) : null}
      <ul className="flex flex-col gap-2">
        {KINDS.map((kind) => {
          const Icon = KIND_ICONS[kind];
          return (
            <li key={kind}>
              <button
                type="button"
                autoFocus={kind === left}
                onClick={() => onChoose(kind)}
                className="flex w-full items-start gap-3 rounded-md border border-border bg-background px-3 py-2.5 text-left transition-colors hover:border-input hover:bg-surface"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm leading-5 font-medium">
                    {KIND_INFO[kind].label}
                  </span>{" "}
                  <span className="block text-sm leading-5 text-muted-foreground">
                    {KIND_INFO[kind].description}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

interface FormStepProps {
  kind: ConnectionKind;
  create: Create;
  onBack: () => void;
  /** Saved, and the server made no secret that has to be shown. */
  onSaved: () => void;
}

function FormStep({ kind, create, onBack, onSaved }: FormStepProps) {
  const id = useId();
  const form = useForm<ConnectionValues>({ defaultValues: emptyValues(kind) });
  const [said, setSaid] = useState<Said | null>(null);

  const submit = form.handleSubmit((values) => {
    setSaid(null);
    create.mutate(
      { name: values.name.trim(), details: detailsOf(kind, values) },
      {
        onSuccess: (saved) => {
          if (!saved.signing_secret) onSaved();
        },
        onError: (error) =>
          setSaid(
            showRefusal(
              form,
              error,
              ["name", ...fieldsOf(kind, form.getValues("login"))],
              "The connection could not be saved. Please try again.",
            ),
          ),
      },
    );
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>New connection: {KIND_INFO[kind].label}</DialogTitle>
        <DialogDescription>{KIND_INFO[kind].needs}</DialogDescription>
      </DialogHeader>
      {said ? <FormRefusal said={said} /> : null}
      <NameField form={form} id={id} autoFocus />
      <DetailsFields kind={kind} form={form} id={id} />
      <DialogFooter>
        <Button variant="outline" onClick={onBack} disabled={create.isPending}>
          <ArrowLeft aria-hidden="true" />
          Another kind
        </Button>
        <Button type="submit" loading={create.isPending}>
          Save connection
        </Button>
      </DialogFooter>
    </form>
  );
}

interface NewConnectionDialogProps {
  onClose: () => void;
  /** Lets the page put the focus somewhere else when what opened the dialog is gone. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * Asks for the kind, then for the details of that kind. It is on the page only while it is open:
 * what was typed, and a signing secret that the server made, are gone with it.
 */
export function NewConnectionDialog({ onClose, onCloseAutoFocus }: NewConnectionDialogProps) {
  const create = useCreateConnection();
  const [kind, setKind] = useState<ConnectionKind | null>(null);
  const [left, setLeft] = useState<ConnectionKind | null>(null);
  const saved = create.data;
  const secret = saved?.signing_secret ?? null;
  // A form with secrets, or a secret that is shown once: a click next to it must not lose them.
  const guarded = kind !== null || secret !== null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !create.isPending) onClose();
      }}
    >
      <DialogContent
        hideClose={secret !== null}
        onCloseAutoFocus={onCloseAutoFocus}
        onInteractOutside={guarded ? (event) => event.preventDefault() : undefined}
        onEscapeKeyDown={secret === null ? undefined : (event) => event.preventDefault()}
      >
        {saved && secret !== null ? (
          <SigningSecret name={saved.name} secret={secret} onDone={onClose} />
        ) : kind === null ? (
          <KindStep left={left} onChoose={setKind} />
        ) : (
          <FormStep
            kind={kind}
            create={create}
            onBack={() => {
              // Also forgets what the last try sent.
              create.reset();
              setLeft(kind);
              setKind(null);
            }}
            onSaved={() => {
              toast.success("Connection saved");
              onClose();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

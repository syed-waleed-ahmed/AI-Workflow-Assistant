"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Field, fieldDescribedBy, PasswordInput } from "@/components/common/form-field";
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
import { errorMessage } from "@/lib/api/client";
import { hardNavigate } from "@/lib/navigation";
import { useDeleteAccount } from "@/lib/query/hooks";
import { deleteAccountSchema, type DeleteAccountValues } from "@/lib/validation";

/** The button that deletes the account, behind a dialog that asks for the password. */
export function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const remove = useDeleteAccount();
  const form = useForm<DeleteAccountValues>({
    resolver: zodResolver(deleteAccountSchema),
    defaultValues: { password: "" },
  });
  const error = form.formState.errors.password?.message;

  const submit = form.handleSubmit((values) => {
    remove.mutate(values, { onSuccess: () => hardNavigate("/") });
  });
  const pending = remove.isPending || remove.isSuccess;

  return (
    <>
      <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
        Delete account
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          if (!next) {
            form.reset();
            remove.reset();
          }
          setOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              This permanently deletes your account together with all of your datasets, analyses and
              reports. It cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            <Field id="delete-password" label="Confirm with your password" error={error}>
              <PasswordInput
                id="delete-password"
                autoComplete="current-password"
                aria-invalid={error ? true : undefined}
                aria-describedby={fieldDescribedBy("delete-password", error)}
                {...form.register("password")}
              />
            </Field>
            {remove.isError ? (
              <InlineError>
                {errorMessage(remove.error, "Your account could not be deleted.")}
              </InlineError>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" loading={pending}>
                Delete account permanently
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

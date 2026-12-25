"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Field, fieldDescribedBy, PasswordInput } from "@/components/common/form-field";
import { InlineError } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import { useChangePassword } from "@/lib/query/hooks";
import {
  changePasswordSchema,
  MIN_PASSWORD_LENGTH,
  type ChangePasswordValues,
} from "@/lib/validation";

export function PasswordForm() {
  const change = useChangePassword();
  const form = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { current_password: "", new_password: "", confirm_password: "" },
  });
  const { errors } = form.formState;
  const hint = `At least ${MIN_PASSWORD_LENGTH} characters. Mix letters, numbers or symbols.`;

  const submit = form.handleSubmit((values) => {
    change.mutate(
      { current_password: values.current_password, new_password: values.new_password },
      {
        onSuccess: () => {
          toast.success("Password changed");
          form.reset();
        },
      },
    );
  });

  return (
    <form onSubmit={submit} noValidate className="flex max-w-md flex-col gap-4">
      <Field
        id="current-password"
        label="Current password"
        error={errors.current_password?.message}
      >
        <PasswordInput
          id="current-password"
          autoComplete="current-password"
          aria-invalid={errors.current_password ? true : undefined}
          aria-describedby={fieldDescribedBy("current-password", errors.current_password?.message)}
          {...form.register("current_password")}
        />
      </Field>
      <Field
        id="new-password"
        label="New password"
        error={errors.new_password?.message}
        hint={hint}
      >
        <PasswordInput
          id="new-password"
          autoComplete="new-password"
          aria-invalid={errors.new_password ? true : undefined}
          aria-describedby={fieldDescribedBy("new-password", errors.new_password?.message, hint)}
          {...form.register("new_password")}
        />
      </Field>
      <Field
        id="confirm-password"
        label="Repeat new password"
        error={errors.confirm_password?.message}
      >
        <PasswordInput
          id="confirm-password"
          autoComplete="new-password"
          aria-invalid={errors.confirm_password ? true : undefined}
          aria-describedby={fieldDescribedBy("confirm-password", errors.confirm_password?.message)}
          {...form.register("confirm_password")}
        />
      </Field>
      {change.isError ? (
        <InlineError>
          {errorMessage(change.error, "Your password could not be changed.")}
        </InlineError>
      ) : null}
      <div>
        <Button type="submit" size="sm" loading={change.isPending}>
          Change password
        </Button>
      </div>
    </form>
  );
}

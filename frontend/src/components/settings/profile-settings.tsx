"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Field, fieldDescribedBy } from "@/components/common/form-field";
import { ErrorState, InlineError } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { User } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { useMe, useUpdateProfile } from "@/lib/query/hooks";
import { profileSchema, type ProfileValues } from "@/lib/validation";

function ProfileForm({ user }: { user: User }) {
  const update = useUpdateProfile();
  const form = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    values: { name: user.name },
  });
  const error = form.formState.errors.name?.message;

  const submit = form.handleSubmit((values) => {
    update.mutate(values, { onSuccess: () => toast.success("Profile updated") });
  });

  return (
    <form onSubmit={submit} noValidate className="flex max-w-md flex-col gap-4">
      <Field id="profile-name" label="Name" error={error}>
        <Input
          id="profile-name"
          autoComplete="name"
          aria-invalid={error ? true : undefined}
          aria-describedby={fieldDescribedBy("profile-name", error)}
          {...form.register("name")}
        />
      </Field>
      <Field
        id="profile-email"
        label="Email"
        hint="Your email address is your sign-in and cannot be changed here."
      >
        <Input
          id="profile-email"
          value={user.email}
          readOnly
          aria-describedby="profile-email-hint"
        />
      </Field>
      {update.isError ? (
        <InlineError>
          {errorMessage(update.error, "Your profile could not be updated.")}
        </InlineError>
      ) : null}
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          size="sm"
          loading={update.isPending}
          disabled={!form.formState.isDirty}
        >
          Save changes
        </Button>
        <p className="text-sm text-muted-foreground">Member since {formatDate(user.created_at)}</p>
      </div>
    </form>
  );
}

/** The name and the sign-in address of the account. */
export function ProfileSettings() {
  const me = useMe();
  if (me.isPending) {
    return (
      <LoadingRegion label="Loading your profile" className="max-w-md space-y-4">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-8 w-32" />
      </LoadingRegion>
    );
  }
  if (me.isLoadingError) {
    return (
      <ErrorState
        error={me.error}
        title="Your profile could not be loaded"
        onRetry={() => void me.refetch()}
        retrying={me.isFetching}
        className="py-6"
      />
    );
  }
  return <ProfileForm user={me.data} />;
}

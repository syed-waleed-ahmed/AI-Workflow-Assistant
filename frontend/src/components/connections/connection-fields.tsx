"use client";

import type { ComponentProps, ReactNode } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Field, fieldDescribedBy, PasswordInput } from "@/components/common/form-field";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import type { ConnectionKind } from "@/lib/api/types";
import {
  addressesOf,
  isAllowedPort,
  isPort,
  type ConnectionField,
  type ConnectionValues,
} from "@/lib/connections/form";
import { Notice } from "./notice";
import { SignatureCheck } from "./signing-secret";

type Form = UseFormReturn<ConnectionValues>;
type Check = (value: string) => true | string;

/** Refuses a field that is empty or holds only spaces, with a sentence that says what to enter. */
const filled =
  (message: string): Check =>
  (value) =>
    value.trim() !== "" || message;

/** For a password, which may consist of spaces. */
const given =
  (message: string): Check =>
  (value) =>
    value !== "" || message;

interface Shared {
  form: Form;
  /** Start of the ids of the fields. A page that is kept in the background has its own. */
  id: string;
}

interface BoxProps extends Shared {
  name: ConnectionField;
  label: string;
  hint?: ReactNode;
  /** Says what to enter when the field cannot go out as it is. The API checks everything else. */
  check?: Check;
  /** A secret is typed into a password field. This names it on the button that shows it. */
  secret?: string;
  /** Several lines. */
  lines?: boolean;
  /** For words of a person, which a phone may correct, unlike a name of a server or a key. */
  words?: boolean;
  placeholder?: string;
  inputMode?: ComponentProps<"input">["inputMode"];
  autoFocus?: boolean;
}

/** One field with its label, hint and message, wired to the form. */
function Box({ form, id, name, label, hint, check, secret, lines, words, ...rest }: BoxProps) {
  const fieldId = `${id}-${name}`;
  const error = form.formState.errors[name]?.message;
  const control = {
    id: fieldId,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": fieldDescribedBy(fieldId, error, hint),
    ...(words ? {} : { autoCapitalize: "none", autoCorrect: "off", spellCheck: false }),
    ...rest,
    ...form.register(name, { validate: check }),
  };
  return (
    <Field id={fieldId} label={label} error={error} hint={hint}>
      {secret ? (
        // Not "off": a browser fills its saved password for this site into such a field anyway.
        <PasswordInput noun={secret} autoComplete="new-password" {...control} />
      ) : lines ? (
        <Textarea rows={3} autoComplete="off" {...control} />
      ) : (
        <Input autoComplete="off" {...control} />
      )}
    </Field>
  );
}

/** The name of a connection: the first field of every form. */
export function NameField({ form, id, autoFocus }: Shared & { autoFocus?: boolean }) {
  return (
    <Box
      form={form}
      id={id}
      name="name"
      label="Name"
      words
      autoFocus={autoFocus}
      hint="Your workflows and this list show it. For example: Sales database."
      check={filled("Enter a name.")}
    />
  );
}

interface ServerProps extends Shared {
  hint: string;
  example: string;
  usualPort: string;
  autoFocus?: boolean;
}

function ServerAndPort({ form, id, hint, example, usualPort, autoFocus }: ServerProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
      <Box
        form={form}
        id={id}
        name="host"
        label="Server"
        placeholder={example}
        autoFocus={autoFocus}
        hint={hint}
        check={filled("Enter the name of the server.")}
      />
      <Box
        form={form}
        id={id}
        name="port"
        label="Port"
        inputMode="numeric"
        check={(value) =>
          !isPort(value)
            ? `Enter the port as a number, such as ${usualPort}.`
            : isAllowedPort(value) ||
              "This port cannot be used. Allowed are 80, 443 and all from 1024."
        }
      />
    </div>
  );
}

const LOGINS: Record<ConnectionValues["login"], { label: string; hint: string }> = {
  bearer: {
    label: "Token",
    hint: "The server gets it in the Authorization header, as a bearer token. Most services that give out a token mean this.",
  },
  basic: {
    label: "User name and password",
    hint: "The server gets them as a basic sign-in, the kind that a browser asks for in a small window.",
  },
  header: {
    label: "Value in a header of its own",
    hint: "The server gets the value in a header that it names itself, such as X-API-Key.",
  },
};

function HttpFields({ form, id, autoFocus }: FieldsProps) {
  const login = useWatch({ control: form.control, name: "login" });
  const loginId = `${id}-login`;
  return (
    <>
      <ServerAndPort
        form={form}
        id={id}
        autoFocus={autoFocus}
        example="files.example.com"
        usualPort="443"
        hint="Only its name, without https:// and without a path. The address of a file goes into the step that gets it."
      />
      <Field id={loginId} label="Sign-in" hint={LOGINS[login].hint}>
        <NativeSelect
          id={loginId}
          aria-describedby={fieldDescribedBy(loginId, undefined, LOGINS[login].hint)}
          {...form.register("login")}
        >
          {Object.entries(LOGINS).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {login === "bearer" ? (
        <Box
          form={form}
          id={id}
          name="token"
          label="Token"
          secret="token"
          check={filled("Enter the token.")}
        />
      ) : null}
      {login === "basic" ? (
        <>
          <Box
            form={form}
            id={id}
            name="user"
            label="User name"
            check={filled("Enter the user name.")}
          />
          <Box
            form={form}
            id={id}
            name="password"
            label="Password"
            secret="password"
            hint="May stay empty when the server asks for none."
          />
        </>
      ) : null}
      {login === "header" ? (
        <>
          <Box
            form={form}
            id={id}
            name="header_name"
            label="Name of the header"
            placeholder="X-API-Key"
            check={filled("Enter the name of the header.")}
          />
          <Box
            form={form}
            id={id}
            name="header_value"
            label="Value of the header"
            secret="value"
            check={filled("Enter the value of the header.")}
          />
        </>
      ) : null}
    </>
  );
}

const ENCRYPTION: Record<ConnectionValues["tls"], { label: string; hint: string | null }> = {
  verified: {
    label: "Encrypted, and the server is checked",
    hint: "Nobody on the way can read along, and the server has to prove its name with a certificate from a public authority.",
  },
  encrypted: {
    label: "Encrypted",
    hint: "Nobody on the way can read along. Whether the server is the right one is not checked. Most hosted databases offer this.",
  },
  off: { label: "Off", hint: null },
};

function PostgresFields({ form, id, autoFocus }: FieldsProps) {
  const tls = useWatch({ control: form.control, name: "tls" });
  const tlsId = `${id}-tls`;
  const hint = ENCRYPTION[tls].hint;
  return (
    <>
      <ServerAndPort
        form={form}
        id={id}
        autoFocus={autoFocus}
        example="db.example.com"
        usualPort="5432"
        hint="Only its name. The database has to be reachable from the internet."
      />
      <Box
        form={form}
        id={id}
        name="database"
        label="Database"
        check={filled("Enter the name of the database.")}
      />
      <Box
        form={form}
        id={id}
        name="user"
        label="User"
        hint="A user that can only read is best: one with SELECT on the tables that you need and nothing else. A workflow can read whatever this user can."
        check={filled("Enter the user.")}
      />
      <Box
        form={form}
        id={id}
        name="password"
        label="Password"
        secret="password"
        check={given("Enter the password.")}
      />
      <Field id={tlsId} label="Encryption" hint={hint}>
        <NativeSelect
          id={tlsId}
          aria-describedby={[fieldDescribedBy(tlsId, undefined, hint), `${tlsId}-warning`]
            .filter(Boolean)
            .join(" ")}
          {...form.register("tls")}
        >
          {Object.entries(ENCRYPTION).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
        {/* Always there, so that a screen reader says the warning when it appears. */}
        <div id={`${tlsId}-warning`} role="status">
          {tls === "off" ? (
            <Notice tone="warning">
              <p>
                Without encryption, anybody on the way between this server and the database can read
                the data, and the password is only weakly protected. Choose it only for a database
                that cannot encrypt.
              </p>
            </Notice>
          ) : null}
        </div>
      </Field>
    </>
  );
}

function SlackFields({ form, id, autoFocus }: FieldsProps) {
  return (
    <>
      <Box
        form={form}
        id={id}
        name="url"
        label="Address of the incoming webhook"
        secret="address"
        autoFocus={autoFocus}
        hint="Slack gives it out when you add an incoming webhook for a channel. It starts with https://hooks.slack.com/services/. Whoever has it can post there, so it is kept like a password."
        check={filled("Enter the address of the incoming webhook.")}
      />
      <Box
        form={form}
        id={id}
        name="label"
        label="Channel"
        words
        placeholder="#sales"
        hint="Its name, so that lists can say where the messages go. The address alone decides the channel."
        check={filled("Enter the name of the channel.")}
      />
    </>
  );
}

function WebhookFields({ form, id, autoFocus }: FieldsProps) {
  return (
    <>
      <Box
        form={form}
        id={id}
        name="url"
        label="Address"
        secret="address"
        autoFocus={autoFocus}
        hint="It starts with https://. Lists show only the name of its server, because the rest of such an address is often a secret itself."
        check={filled("Enter the address.")}
      />
      <Box
        form={form}
        id={id}
        name="signing_secret"
        label="Signing secret"
        secret="signing secret"
        hint="Optional. Leave it empty, and the server makes one and shows it to you once, right after you save. The receiver needs it to check that a message comes from here."
      />
      <details className="text-sm leading-6">
        <summary className="w-fit rounded-sm underline decoration-input underline-offset-4 hover:decoration-current">
          How the receiver checks a message
        </summary>
        <div className="mt-1.5">
          <SignatureCheck />
        </div>
      </details>
    </>
  );
}

function EmailFields({ form, id, autoFocus }: FieldsProps) {
  return (
    <>
      <Box
        form={form}
        id={id}
        name="api_key"
        label="API key of Resend"
        secret="API key"
        autoFocus={autoFocus}
        hint="From your Resend account. A key that may only send is enough, and the safest."
        check={filled("Enter the API key.")}
      />
      <Box
        form={form}
        id={id}
        name="sender"
        label="Sender"
        inputMode="email"
        placeholder="reports@example.com"
        hint="The address that the messages come from. Its domain has to be verified in Resend."
        check={filled("Enter the address of the sender.")}
      />
      <Box
        form={form}
        id={id}
        name="recipients"
        label="Recipients"
        lines
        hint="One address per line, or with commas between them. Messages go to these addresses and to nobody else."
        check={(value) => addressesOf(value).length > 0 || "Enter at least one address."}
      />
    </>
  );
}

interface FieldsProps extends Shared {
  /** Puts the cursor into the first field when the fields appear. */
  autoFocus?: boolean;
}

const FIELDS: Record<ConnectionKind, (props: FieldsProps) => ReactNode> = {
  http: HttpFields,
  postgresql: PostgresFields,
  slack: SlackFields,
  webhook: WebhookFields,
  email: EmailFields,
};

/** The fields of one kind of connection: exactly what the API takes for it. */
export function DetailsFields({ kind, ...props }: FieldsProps & { kind: ConnectionKind }) {
  const Fields = FIELDS[kind];
  return <Fields {...props} />;
}

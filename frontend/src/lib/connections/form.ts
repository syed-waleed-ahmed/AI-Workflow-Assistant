import { ApiError, errorMessage } from "@/lib/api/client";
import type { ConnectionDetails, ConnectionKind, DetailsOf } from "@/lib/api/types";

type Login = DetailsOf<"http">["login"];

/**
 * What the form of a connection holds, as it was typed. One shape for all kinds: a form shows the
 * fields of its kind, and only those are sent.
 */
export interface ConnectionValues {
  name: string;
  host: string;
  port: string;
  login: Login["type"];
  token: string;
  user: string;
  password: string;
  header_name: string;
  header_value: string;
  database: string;
  tls: DetailsOf<"postgresql">["tls"];
  url: string;
  label: string;
  signing_secret: string;
  api_key: string;
  sender: string;
  recipients: string;
}

export type ConnectionField = keyof ConnectionValues;

/** A form before anything is typed. Nothing that is stored is ever put into one, except the name. */
export function emptyValues(kind: ConnectionKind, name = ""): ConnectionValues {
  return {
    name,
    host: "",
    port: kind === "postgresql" ? "5432" : "443",
    login: "bearer",
    token: "",
    user: "",
    password: "",
    header_name: "",
    header_value: "",
    database: "",
    tls: "encrypted",
    url: "",
    label: "",
    signing_secret: "",
    api_key: "",
    sender: "",
    recipients: "",
  };
}

const LOGIN_FIELDS: Record<Login["type"], ConnectionField[]> = {
  bearer: ["token"],
  basic: ["user", "password"],
  header: ["header_name", "header_value"],
};

/** The fields that the form of a kind shows, in their order on screen, without the name. */
export function fieldsOf(kind: ConnectionKind, login: Login["type"]): ConnectionField[] {
  switch (kind) {
    case "http":
      return ["host", "port", "login", ...LOGIN_FIELDS[login]];
    case "postgresql":
      return ["host", "port", "database", "user", "password", "tls"];
    case "slack":
      return ["url", "label"];
    case "webhook":
      return ["url", "signing_secret"];
    case "email":
      return ["api_key", "sender", "recipients"];
  }
}

/** Whether the text is a port that a server can have. */
export function isPort(text: string): boolean {
  const port = text.trim();
  return /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;
}

/** Addresses typed one per line, or with commas, semicolons or spaces between them. */
export function addressesOf(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}

function loginOf(values: ConnectionValues): Login {
  switch (values.login) {
    case "bearer":
      return { type: "bearer", token: values.token };
    case "basic":
      return { type: "basic", user: values.user.trim(), password: values.password };
    case "header":
      return { type: "header", name: values.header_name.trim(), value: values.header_value };
  }
}

/**
 * The details as the API takes them. Names and addresses lose the spaces around them. A secret
 * goes out exactly as it was typed: the API knows which ones may lose a line break at their end,
 * and a password is not among them.
 */
export function detailsOf(kind: ConnectionKind, values: ConnectionValues): ConnectionDetails {
  switch (kind) {
    case "http":
      return {
        kind,
        host: values.host.trim(),
        port: Number(values.port),
        login: loginOf(values),
      };
    case "postgresql":
      return {
        kind,
        host: values.host.trim(),
        port: Number(values.port),
        database: values.database.trim(),
        user: values.user.trim(),
        password: values.password,
        tls: values.tls,
      };
    case "slack":
      return { kind, url: values.url, label: values.label.trim() };
    case "webhook":
      // Left empty, the server makes one and shows it once.
      return values.signing_secret.trim()
        ? { kind, url: values.url, signing_secret: values.signing_secret }
        : { kind, url: values.url };
    case "email":
      return {
        kind,
        api_key: values.api_key,
        sender: values.sender.trim(),
        recipients: addressesOf(values.recipients),
      };
  }
}

const PLAIN_FIELDS: readonly ConnectionField[] = [
  "host",
  "port",
  "database",
  "user",
  "password",
  "tls",
  "url",
  "label",
  "signing_secret",
  "api_key",
  "sender",
  "recipients",
];

const LOGIN_PLACES: Record<string, ConnectionField> = {
  "bearer.token": "token",
  "basic.user": "user",
  "basic.password": "password",
  "header.name": "header_name",
  "header.value": "header_value",
};

/**
 * The field of the form that a place in a request belongs to. The API names places like
 * `details.postgresql.host` and `details.http.login.header.value`.
 */
export function fieldOf(place: string): ConnectionField | null {
  if (place === "name") return "name";
  const [first, , field, ...below] = place.split(".");
  if (first !== "details" || field === undefined) return null;
  if (field === "login") return LOGIN_PLACES[below.join(".")] ?? null;
  return PLAIN_FIELDS.find((name) => name === field) ?? null;
}

export interface Refusal {
  /** What the API said about single fields of the form. */
  fields: Partial<Record<ConnectionField, string>>;
  /** What it said about the request as a whole, or about something that the form does not show. */
  general: string | null;
}

function saidAboutPlaces(error: unknown): { field: string; message: string }[] {
  if (!(error instanceof ApiError) || error.code !== "validation_error") return [];
  if (!Array.isArray(error.details)) return [];
  const said: { field: string; message: string }[] = [];
  for (const item of error.details as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const { field, message } = item as { field?: unknown; message?: unknown };
    if (typeof field === "string" && typeof message === "string") said.push({ field, message });
  }
  return said;
}

/**
 * Why the API did not take a form, sorted by where each sentence belongs: at a field that is on
 * screen, or above the form.
 */
export function refusalOf(
  error: unknown,
  shown: readonly ConnectionField[],
  fallback: string,
): Refusal {
  const fields: Refusal["fields"] = {};
  const others: string[] = [];
  for (const { field: place, message } of saidAboutPlaces(error)) {
    const field = fieldOf(place);
    if (field && shown.includes(field)) {
      const before = fields[field];
      fields[field] = before ? `${before} ${message}` : message;
    } else if (!others.includes(message)) {
      others.push(message);
    }
  }
  if (others.length > 0) return { fields, general: others.join(" ") };
  if (Object.keys(fields).length > 0) return { fields, general: null };
  return { fields, general: errorMessage(error, fallback) };
}

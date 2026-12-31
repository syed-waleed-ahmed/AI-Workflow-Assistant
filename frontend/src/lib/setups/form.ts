import { errorMessage, saidAboutPlaces } from "@/lib/api/client";
import type { AnalystSetup, SetupOptions, SetupRequest } from "@/lib/api/types";

/** The fields of the form that are typed. The choice of tools is kept beside them. */
export interface SetupValues {
  name: string;
  instructions: string;
  /** Empty for the limit of the server. */
  maxRounds: string;
  maxToolCalls: string;
}

export type SetupField = keyof SetupValues;

/** Where the API's name of a place belongs in the form. */
const FIELD_OF: Record<string, SetupField | "tools"> = {
  name: "name",
  instructions: "instructions",
  tools: "tools",
  max_rounds: "maxRounds",
  max_tool_calls: "maxToolCalls",
};

export function valuesOf(setup: AnalystSetup | null): SetupValues {
  return {
    name: setup?.name ?? "",
    instructions: setup?.instructions ?? "",
    maxRounds: setup?.max_rounds ? String(setup.max_rounds) : "",
    maxToolCalls: setup?.max_tool_calls ? String(setup.max_tool_calls) : "",
  };
}

const number = (text: string): number | null => (text.trim() === "" ? null : Number(text));

/** What is sent. `tools` is null when the analyst may use every tool. */
export function requestOf(values: SetupValues, tools: readonly string[] | null): SetupRequest {
  return {
    name: values.name.trim(),
    instructions: values.instructions.trim(),
    tools: tools === null ? null : [...tools],
    max_rounds: number(values.maxRounds),
    max_tool_calls: number(values.maxToolCalls),
  };
}

/** Whether a set-up tells the analyst anything. The API refuses one that does not. */
export function saysSomething(request: SetupRequest): boolean {
  return Boolean(
    request.instructions || request.tools || request.max_rounds || request.max_tool_calls,
  );
}

/**
 * Says what to enter when a limit cannot be sent as it is, or true. Empty means the limit of the
 * server, and a set-up can only ask for less than that.
 */
export function limitCheck(most: number | undefined, noun: string) {
  return (text: string): true | string => {
    if (text.trim() === "") return true;
    const value = Number(text);
    if (!Number.isInteger(value) || value < 1) return "Enter a whole number from 1, or nothing.";
    if (most !== undefined && value > most) return `This server allows at most ${most} ${noun}.`;
    return true;
  };
}

export interface Refusal {
  fields: Partial<Record<SetupField | "tools", string>>;
  /** What belongs above the form, or null when every sentence found its field. */
  general: string | null;
}

/** Why the API did not take the form, sorted by where each sentence belongs. */
export function refusalOf(error: unknown, fallback: string): Refusal {
  const fields: Refusal["fields"] = {};
  const others: string[] = [];
  for (const { field: place, message } of saidAboutPlaces(error)) {
    const field = FIELD_OF[place];
    if (field) fields[field] = fields[field] ? `${fields[field]} ${message}` : message;
    else if (!others.includes(message)) others.push(message);
  }
  if (others.length > 0) return { fields, general: others.join(" ") };
  if (Object.keys(fields).length > 0) return { fields, general: null };
  return { fields, general: errorMessage(error, fallback) };
}

/** One line that says what a set-up limits, for a list. Empty when it limits nothing. */
export function limitsInWords(
  setup: {
    tools?: readonly string[] | null;
    max_rounds?: number | null;
    max_tool_calls?: number | null;
  },
  options?: SetupOptions,
): string {
  const parts: string[] = [];
  if (setup.tools) {
    const all = options?.tools.length;
    parts.push(all ? `${setup.tools.length} of ${all} tools` : `${setup.tools.length} tools`);
  }
  if (setup.max_rounds) {
    parts.push(setup.max_rounds === 1 ? "1 round" : `${setup.max_rounds} rounds`);
  }
  if (setup.max_tool_calls) {
    parts.push(
      setup.max_tool_calls === 1 ? "1 computation" : `${setup.max_tool_calls} computations`,
    );
  }
  return parts.join(" · ");
}

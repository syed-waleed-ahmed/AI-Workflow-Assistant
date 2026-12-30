import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { ConnectionsView } from "@/components/connections/connections-view";
import type { Connection, ConnectionKind } from "@/lib/api/types";
import { connection, TRIED_AT } from "./connection-fixtures";
import { user as account } from "./fixtures";
import {
  errorResponse,
  jsonResponse,
  mockApi,
  renderWithClient,
  type RecordedCall,
  type Route,
} from "./utils";

interface State {
  items: Connection[];
}
type Routes = Record<string, Route>;
type Answer = (call: RecordedCall) => Response;

const gone = () => errorResponse(404, "not_found", "Connection not found.");

/** Stores a connection like the API: the newest first, and a signing secret only in this answer. */
export function stores(state: State, signingSecret: string | null = null): Answer {
  return ({ body }) => {
    const { name, details } = body as { name: string; details: { kind: ConnectionKind } };
    const made = connection(details.kind, { id: `new-${state.items.length + 1}`, name });
    state.items = [made, ...state.items];
    return jsonResponse({ ...made, signing_secret: signingSecret }, 201);
  };
}

/** Changes a connection like the API: with new details it counts as never tried out. */
export function changes(state: State, id: string, signingSecret: string | null = null): Answer {
  return ({ body }) => {
    const { name, details } = body as { name?: string; details?: object };
    const before = state.items.find((item) => item.id === id);
    if (!before) return gone();
    const after = {
      ...before,
      ...(name ? { name } : {}),
      ...(details ? { tested_at: null, test_error: null } : {}),
    };
    state.items = state.items.map((item) => (item.id === id ? after : item));
    return jsonResponse({ ...after, signing_secret: signingSecret });
  };
}

/** Tries a connection out like the API, with the result that the test wants. */
export function tries(state: State, id: string, ok: boolean, message: string): Answer {
  return () => {
    const before = state.items.find((item) => item.id === id);
    if (!before) return gone();
    const after = { ...before, tested_at: TRIED_AT, test_error: ok ? null : message };
    state.items = state.items.map((item) => (item.id === id ? after : item));
    return jsonResponse({ ok, message, connection: after });
  };
}

/** An API with the connections of one account. Routes that a test adds may change them. */
export function serve(first: Connection[], more: Routes | ((state: State) => Routes) = {}) {
  const state: State = { items: first };
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/connections": () =>
      jsonResponse({ items: state.items, total: state.items.length }),
    "POST /api/v1/connections": stores(state),
    ...(typeof more === "function" ? more(state) : more),
  });
  const sent = (method: string) => api.calls.filter((call) => call.method === method);
  return { state, api, sent };
}

export const page = (
  <main>
    <ConnectionsView />
  </main>
);

export const show = () => renderWithClient(page);

/**
 * A click next to an open dialog. The dialog waits for the whole click before it closes, and
 * the page behind it takes no pointer, so the events are sent one by one.
 */
export function clickOutside(): void {
  fireEvent.pointerDown(document.body);
  fireEvent.mouseDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.mouseUp(document.body);
  fireEvent.click(document.body);
}

/** Puts a text into a field in one go, in place of what it held. */
export async function fill(
  user: UserEvent,
  scope: HTMLElement,
  label: string,
  text: string,
): Promise<void> {
  const field = within(scope).getByLabelText(label);
  await user.clear(field);
  await user.click(field);
  await user.paste(text);
}

/** The labels of the fields of a form, in their order, and those among them that hide what is typed. */
export function fieldsIn(scope: HTMLElement): { labels: string[]; hidden: string[] } {
  const controls = Array.from(
    scope.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input, select, textarea",
    ),
  );
  const labelOf = (control: (typeof controls)[number]) => control.labels?.[0]?.textContent ?? "";
  return {
    labels: controls.map(labelOf),
    hidden: controls.filter((control) => control.type === "password").map(labelOf),
  };
}

/**
 * Everything that could still hold a secret: what the page shows, what its fields contain, and
 * what the cache keeps of lists, requests and answers.
 */
export function everythingHeld(client: QueryClient): string {
  const fields = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
    (field) => field.value,
  );
  const queries = client.getQueryCache().getAll();
  const mutations = client.getMutationCache().getAll();
  return JSON.stringify({
    page: document.documentElement.innerHTML,
    fields,
    queries: queries.map((query) => query.state),
    mutations: mutations.map((mutation) => mutation.state),
  });
}

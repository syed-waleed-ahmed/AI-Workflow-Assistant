import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { toast, Toaster } from "sonner";
import { afterEach } from "vitest";
import { TriggersButton } from "@/components/workflows/triggers/triggers-button";
import type { NewTrigger, Schedule, Trigger, TriggerChanges } from "@/lib/api/types";
import {
  createTestQueryClient,
  emptyResponse,
  errorResponse,
  jsonResponse,
  mockApi,
  type Route,
} from "./utils";
import { RUN_ID, WORKFLOW_ID } from "./workflow-fixtures";

export const TRIGGERS_PATH = `/api/v1/workflows/${WORKFLOW_ID}/triggers`;
export const triggerPath = (id: string) => `/api/v1/triggers/${id}`;

/** What the API returns once for a new webhook, and once more after "New address". */
export const HOOK_ADDRESS = "/api/v1/hooks/made-up-token-of-a-webhook-7Hq2";
export const HOOK_SECRET = "made-up-signing-secret-of-a-webhook";
export const NEW_HOOK_ADDRESS = "/api/v1/hooks/made-up-token-after-a-change-Zk81";
export const NEW_HOOK_SECRET = "made-up-signing-secret-after-a-change";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const two = (value: number) => String(value).padStart(2, "0");

/** A schedule in words, as the API writes it. */
export function inWords(schedule: Schedule): string {
  const zone = `(${schedule.timezone})`;
  if (schedule.frequency === "hourly") return `every hour at :${two(schedule.minute)} ${zone}`;
  const time = `${two(schedule.hour ?? 0)}:${two(schedule.minute)}`;
  if (schedule.weekday != null) return `every ${WEEKDAYS[schedule.weekday]} at ${time} ${zone}`;
  if (schedule.day != null) return `on day ${schedule.day} of every month at ${time} ${zone}`;
  return `every day at ${time} ${zone}`;
}

export const MONDAYS: Schedule = {
  frequency: "weekly",
  minute: 0,
  hour: 9,
  weekday: 0,
  timezone: "Europe/Rome",
};

const scheduled = (schedule: Schedule) => ({
  schedule,
  schedule_text: inWords(schedule),
  next_at: "2027-01-04T08:00:00Z",
});

const OF_KIND: Record<Trigger["kind"], Partial<Trigger>> = {
  schedule: scheduled(MONDAYS),
  webhook: { require_signature: true, address_hint: "x7Qd" },
  dataset: { dataset_name: "Sales" },
};

/** A trigger that is switched on and has not started a run. Its id names its kind. */
export function trigger(kind: Trigger["kind"], overrides: Partial<Trigger> = {}): Trigger {
  return {
    id: `t0000000-0000-4000-8000-${kind.padEnd(12, "0").slice(0, 12)}`,
    workflow_id: WORKFLOW_ID,
    kind,
    enabled: true,
    created_at: "2026-12-20T09:00:00Z",
    note: null,
    schedule: null,
    schedule_text: null,
    next_at: null,
    dataset_name: null,
    require_signature: null,
    address_hint: null,
    last_run: null,
    schedules_exact: true,
    ...OF_KIND[kind],
    ...overrides,
  };
}

export const lastRun = (status: NonNullable<Trigger["last_run"]>["status"] = "succeeded") => ({
  id: RUN_ID,
  status,
  created_at: "2026-12-30T08:00:00Z",
});

/** What a request for a new trigger sets, as the API stores it. */
function stored(request: NewTrigger): Partial<Trigger> {
  if (request.kind === "schedule") return scheduled(request.schedule);
  if (request.kind === "dataset") return { dataset_name: request.dataset_name };
  return { require_signature: request.require_signature, address_hint: HOOK_ADDRESS.slice(-4) };
}

function changed(before: Trigger, changes: TriggerChanges): Trigger {
  const after = { ...before };
  if (changes.schedule) Object.assign(after, scheduled(changes.schedule));
  if (changes.dataset_name) after.dataset_name = changes.dataset_name;
  if (changes.require_signature != null) after.require_signature = changes.require_signature;
  if (changes.enabled != null) {
    // Switching it on again takes the note away, and a schedule that is off has no next time.
    if (changes.enabled && !before.enabled) after.note = null;
    after.enabled = changes.enabled;
    if (after.kind === "schedule" && !after.enabled) after.next_at = null;
  }
  return after;
}

/**
 * An API with the triggers of one workflow that behaves like the real one where the dialog
 * depends on it: a new trigger goes to the end of the list, and the address and the signing
 * secret of a webhook are in the answer that makes them and in no other.
 */
export function serveTriggers(first: Trigger[] = [], more: Record<string, Route> = {}) {
  const state = { items: first, made: 0 };
  const gone = () => errorResponse(404, "not_found", "Trigger not found.");
  const find = (id: string) => state.items.find((item) => item.id === id);
  const put = (after: Trigger) => {
    state.items = state.items.map((item) => (item.id === after.id ? after : item));
  };
  const routes: Record<string, Route> = {
    [`GET ${TRIGGERS_PATH}`]: () => jsonResponse({ items: state.items }),
    [`POST ${TRIGGERS_PATH}`]: ({ body }) => {
      const request = body as NewTrigger;
      state.made += 1;
      const made = trigger(request.kind, { id: `new-${state.made}`, ...stored(request) });
      state.items = [...state.items, made];
      const secrets =
        request.kind === "webhook" ? { address: HOOK_ADDRESS, signing_secret: HOOK_SECRET } : {};
      return jsonResponse({ ...made, ...secrets }, 201);
    },
  };
  // A route is found by its whole path, so every trigger that a test can reach has its own.
  for (const id of [...first.map((item) => item.id), "new-1", "new-2"]) {
    routes[`PATCH ${triggerPath(id)}`] = ({ body }) => {
      const before = find(id);
      if (!before) return gone();
      const after = changed(before, body as TriggerChanges);
      put(after);
      return jsonResponse(after);
    };
    routes[`DELETE ${triggerPath(id)}`] = () => {
      if (!find(id)) return gone();
      state.items = state.items.filter((item) => item.id !== id);
      return emptyResponse();
    };
    routes[`POST ${triggerPath(id)}/rotate`] = () => {
      const before = find(id);
      if (!before) return gone();
      const after = { ...before, address_hint: NEW_HOOK_ADDRESS.slice(-4) };
      put(after);
      return jsonResponse({ ...after, address: NEW_HOOK_ADDRESS, signing_secret: NEW_HOOK_SECRET });
    };
  }
  const api = mockApi({ ...routes, ...more });
  /** The requests with this method, oldest first. */
  const sent = (method: string) => api.calls.filter((call) => call.method === method);
  return { state, api, sent };
}

interface Shown {
  published?: boolean;
  datasetNames?: readonly string[];
}

/** The button of the builder that opens the triggers, with the place where messages appear. */
export function showTriggers(
  { published = true, datasetNames = [] }: Shown = {},
  client: QueryClient = createTestQueryClient(),
) {
  const view = render(
    <QueryClientProvider client={client}>
      <main>
        <TriggersButton
          workflowId={WORKFLOW_ID}
          published={published}
          datasetNames={datasetNames}
        />
      </main>
      <Toaster />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

afterEach(() => {
  // Messages are kept outside React, and a page that opens shows those that are still up.
  act(() => {
    toast.dismiss();
  });
});

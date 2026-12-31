import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { Activity, useCallback, useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { afterEach, vi } from "vitest";
import type { StepScope } from "@/components/workflows/builder/scope";
import { StepSettings } from "@/components/workflows/builder/step-settings";
import { WorkflowBuilder } from "@/components/workflows/workflow-builder";
import type { WorkflowChanges } from "@/lib/api/endpoints";
import type {
  Connection,
  Problem,
  Run,
  StepOutput,
  ToolList,
  Trigger,
  Workflow,
  WorkflowDefinition,
  WorkflowProblems,
  WorkflowStep,
} from "@/lib/api/types";
import type { SourceColumns } from "@/lib/workflows/columns";
import { listProblems } from "@/lib/workflows/problems";
import { dataset, datasetSummary, usage, user as account } from "./fixtures";
import {
  createTestQueryClient,
  errorResponse,
  jsonResponse,
  mockApi,
  renderWithClient,
  type RecordedCall,
  type Route,
} from "./utils";
import {
  definition,
  run,
  RUN_ID,
  runSummary,
  WORKFLOW_ID,
  workflowSummary,
} from "./workflow-fixtures";
import toolsJson from "./workflow-tools.json";

/** The calculations of a compute step, as `GET /workflows/tools` of the API describes them. */
export const tools = toolsJson as ToolList;

export const TEST_RUN_ID = "88888888-8888-4888-8888-888888888888";
export const NEW_RUN_ID = "99999999-9999-4999-8999-999999999999";
export const PATH = `/api/v1/workflows/${WORKFLOW_ID}`;
export const CHANGED_ELSEWHERE =
  "This workflow was changed in another tab or window. Reload it to see the latest version.";

const NO_PROBLEMS: WorkflowProblems = { errors: [], warnings: [] };

/** The workflow of the fixtures: published as version 2, and nothing changed since. */
export function workflow(overrides: Partial<Workflow> = {}): Workflow {
  return { ...workflowSummary(), definition, problems: NO_PROBLEMS, ...overrides };
}

/** A workflow with these steps, one after another unless they say what they wait for. */
export function workflowOf(steps: WorkflowStep[], overrides: Partial<Workflow> = {}): Workflow {
  return workflow({ definition: { format: 1, steps }, ...overrides });
}

export function problem(
  step: string | null,
  field: string | null,
  message: string,
  code: Problem["code"] = "missing_setting",
): Problem {
  return { code, step, field, message };
}

export function connection(
  kind: Connection["kind"],
  overrides: Partial<Connection> = {},
): Connection {
  return {
    id: `c0000000-0000-4000-8000-${kind.padEnd(12, "0").slice(0, 12)}`,
    name: `My ${kind}`,
    kind,
    summary: "",
    tested_at: null,
    test_error: null,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:00:00Z",
    ...overrides,
  };
}

interface State {
  /** The workflow as the API has it. */
  workflow: Workflow;
  /** What the API finds in a definition when it is saved. */
  check: (definition: WorkflowDefinition) => WorkflowProblems;
  /** The newest run of the workflow, if it has run. */
  run: Run | null;
  connections: Connection[];
  /** The triggers of the workflow, the oldest first. */
  triggers: Trigger[];
  /** What the API answers to a save instead of storing it. Null: it stores. */
  refusal: Response | null;
}

/**
 * An API with one workflow that behaves like the real one where the builder depends on it: a
 * save needs the newest revision and returns the next one with the problems of what was saved,
 * and steps that were saved are unpublished changes until they are published.
 */
export function serveBuilder(first: Workflow = workflow(), overrides: Record<string, Route> = {}) {
  const state: State = {
    workflow: first,
    check: () => state.workflow.problems,
    run: null,
    connections: [],
    triggers: [],
    refusal: null,
  };
  const refused = () => errorResponse(409, "workflow_changed", CHANGED_ELSEWHERE);
  const started = (changes: Partial<Run>) =>
    jsonResponse(
      run([], {
        status: "running",
        finished_at: null,
        definition: state.workflow.definition,
        ...changes,
      }),
    );
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/users/me/usage": usage,
    "GET /api/v1/connections": () =>
      jsonResponse({ items: state.connections, total: state.connections.length }),
    "GET /api/v1/datasets": { items: [datasetSummary], total: 1 },
    "GET /api/v1/setups": { items: [], total: 0 },
    [`GET /api/v1/datasets/${datasetSummary.id}`]: dataset,
    "GET /api/v1/workflows/tools": tools,
    "GET /api/v1/runs": () =>
      jsonResponse(
        state.run
          ? { items: [runSummary({ id: state.run.id, status: state.run.status })], total: 1 }
          : { items: [], total: 0 },
      ),
    [`GET /api/v1/runs/${RUN_ID}`]: () =>
      state.run ? jsonResponse(state.run) : errorResponse(404, "not_found", "Run not found."),
    [`GET ${PATH}`]: () => jsonResponse(state.workflow),
    [`GET ${PATH}/triggers`]: () => jsonResponse({ items: state.triggers }),
    [`PATCH ${PATH}`]: ({ body }) => {
      if (state.refusal) return state.refusal.clone();
      const changes = body as WorkflowChanges;
      const current = state.workflow;
      if (changes.revision !== current.revision) return refused();
      const saved = changes.definition ?? current.definition;
      state.workflow = {
        ...current,
        name: changes.name ?? current.name,
        description: changes.description ?? current.description,
        definition: saved,
        revision: current.revision + 1,
        has_unpublished_changes:
          current.has_unpublished_changes || changes.definition !== undefined,
        problems: state.check(saved),
      };
      return jsonResponse(state.workflow);
    },
    [`POST ${PATH}/publish`]: ({ body }) => {
      const current = state.workflow;
      if ((body as { revision: number }).revision !== current.revision) return refused();
      state.workflow = {
        ...current,
        published_version: (current.published_version ?? 0) + 1,
        has_unpublished_changes: false,
      };
      return jsonResponse(state.workflow);
    },
    [`POST ${PATH}/test`]: () => started({ id: TEST_RUN_ID, is_test: true, version: null }),
    [`POST ${PATH}/runs`]: () =>
      started({ id: NEW_RUN_ID, version: state.workflow.published_version }),
    ...overrides,
  });
  /** The requests with this method, oldest first. */
  const sent = (method: string, path?: string): RecordedCall[] =>
    api.calls.filter(
      (call) => call.method === method && (path === undefined || call.path === path),
    );
  /** What was saved, oldest first. */
  const saves = () => sent("PATCH", PATH).map((call) => call.body as WorkflowChanges);
  return { state, api, sent, saves };
}

export type Served = ReturnType<typeof serveBuilder>;

/**
 * The builder as its page shows it, with the place where its messages appear. A page that is
 * left stays in the document, hidden, and the messages belong to all pages.
 */
export function showBuilder(client: QueryClient = createTestQueryClient()) {
  const page = (mode: "visible" | "hidden") => (
    <QueryClientProvider client={client}>
      <Activity mode={mode}>
        <main>
          <WorkflowBuilder id={WORKFLOW_ID} />
        </main>
      </Activity>
      <Toaster />
    </QueryClientProvider>
  );
  const view = render(page("visible"));
  return {
    ...view,
    client,
    /** The person goes to another page of the app. */
    leave: () => view.rerender(page("hidden")),
    /** And comes back to this one. */
    comeBack: () => view.rerender(page("visible")),
  };
}

interface StepOptions {
  /** What the API found in the saved draft. */
  problems?: Partial<WorkflowProblems>;
  /** The results of the last run, by the id of the step. */
  outputs?: Record<string, StepOutput>;
  /** The columns of the steps that get data, by the id of the step. */
  columns?: Record<string, readonly string[]>;
  /** Whether the settings stand beside the list of steps. */
  beside?: boolean;
}

/**
 * The settings of one step on their own, with the steps kept as the builder keeps them. For what
 * a form shows and stores. The API is the one of `serveBuilder`.
 */
export function showStep(steps: readonly WorkflowStep[], id: string, options: StepOptions = {}) {
  const latest = { steps };
  /** What each change said it was typing in, oldest first. Undefined: a change of its own. */
  const fields: (string | undefined)[] = [];
  const onTest = vi.fn();
  const onRemove = vi.fn();
  const problems = listProblems({ ...NO_PROBLEMS, ...options.problems });
  const outputs = new Map(Object.entries(options.outputs ?? {}));
  const sources: SourceColumns = new Map(Object.entries(options.columns ?? {}));

  function Shown() {
    const [list, setList] = useState(steps);
    useEffect(() => {
      latest.steps = list;
    }, [list]);
    const change = useCallback<StepScope["change"]>((update, field) => {
      fields.push(field);
      setList((current) => current.map((step) => (step.id === id ? update(step) : step)));
    }, []);
    const step = list.find((item) => item.id === id);
    if (!step) throw new Error(`No step ${id}`);
    return (
      <StepSettings
        steps={list}
        step={step}
        problems={problems}
        outputs={outputs}
        sources={sources}
        beside={options.beside ?? true}
        onChange={change}
        onTest={onTest}
        testing={false}
        onRemove={onRemove}
      />
    );
  }

  const view = renderWithClient(
    <main>
      <Shown />
    </main>,
  );
  /** The step as it is now. */
  const step = (): WorkflowStep => {
    const found = latest.steps.find((item) => item.id === id);
    if (!found) throw new Error(`No step ${id}`);
    return found;
  };
  return { ...view, step, config: () => step().config, fields, onTest, onRemove };
}

const matchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = matchMedia;
  // Messages are kept outside React, and a page that opens shows those that are still up.
  act(() => {
    toast.dismiss();
  });
});

function answerMedia(matches: boolean): void {
  window.matchMedia = (query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  });
}

/** A window wide enough for the settings of a step to stand beside the list of steps. */
export const wideScreen = () => answerMedia(true);

/** A window as narrow as a phone: the settings of a step open inside the list. */
export const narrowScreen = () => answerMedia(false);

/** The list of steps, once the workflow is there. */
export const outline = () => screen.findByRole("region", { name: "Steps" });

/** The buttons of the steps in the list, in its order. Each opens the settings of its step. */
async function stepButtons(): Promise<HTMLElement[]> {
  const list = await outline();
  return within(list)
    .getAllByRole("button")
    .filter((button) => button.dataset.step !== undefined);
}

/** The name of the step that a button of the list stands for: the first line of the button. */
const nameOn = (button: HTMLElement) => button.querySelector("span > span")?.textContent ?? "";

/** The button of a step in the list, found by the name of the step. */
export async function stepButton(name: string): Promise<HTMLElement> {
  const found = (await stepButtons()).find((button) => nameOn(button) === name);
  if (!found) throw new Error(`No step called ${name} in the list`);
  return found;
}

/** The names of the steps in the list, in its order. */
export const stepNames = async (): Promise<string[]> => (await stepButtons()).map(nameOn);

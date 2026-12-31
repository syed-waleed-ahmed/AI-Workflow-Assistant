import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { WorkflowSummary } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import {
  emptyResponse,
  errorResponse,
  jsonResponse,
  mockApi,
  renderWithClient,
  type Route,
} from "@/test/utils";
import { RUN_ID, waitingRun, WORKFLOW_ID, workflowSummary } from "@/test/workflow-fixtures";
import { WorkflowsView } from "./workflows-view";

const published = workflowSummary({ has_unpublished_changes: true });
const draft = workflowSummary({
  id: "draft",
  name: "Stock check",
  description: "",
  published_version: null,
  has_unpublished_changes: true,
  last_run: null,
});

function serve(first: WorkflowSummary[], overrides: Record<string, Route> = {}) {
  const state = { items: first };
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/approvals": { items: [], total: 0 },
    "GET /api/v1/workflows": () => jsonResponse({ items: state.items, total: state.items.length }),
    "GET /api/v1/workflows/templates": { items: [] },
    ...overrides,
  });
  const sent = (method: string) => api.calls.filter((call) => call.method === method);
  return { state, api, sent };
}

const show = () =>
  renderWithClient(
    <main>
      <WorkflowsView />
    </main>,
  );

beforeEach(() => router.push.mockReset());

describe("WorkflowsView", () => {
  it("shows what each workflow is, which version runs and how the last run went", async () => {
    serve([published, draft]);
    const { container } = show();

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole("link", { name: "Weekly sales check" })).toHaveAttribute(
      "href",
      `/app/workflows/${WORKFLOW_ID}`,
    );
    expect(rows[0]).toHaveTextContent("Tells sales when revenue drops.");
    expect(rows[0]).toHaveTextContent("Version 2");
    expect(rows[0]).toHaveTextContent("Unpublished changes");
    expect(within(rows[0]!).getByRole("link", { name: /Last run.*Completed/ })).toHaveAttribute(
      "href",
      `/app/runs/${RUN_ID}`,
    );

    // A draft has nothing that could run, and "unpublished changes" would say the same twice.
    expect(within(rows[1]!).getByText("Draft")).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent("Not run yet");
    expect(rows[1]).not.toHaveTextContent("Unpublished changes");
    expect(within(rows[1]!).queryByRole("button", { name: /^Run/ })).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("runs the published version and opens the run", async () => {
    const user = userEvent.setup();
    const { sent } = serve([published], {
      [`POST /api/v1/workflows/${WORKFLOW_ID}/runs`]: jsonResponse(waitingRun(), 202),
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Run: Weekly sales check" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/app/runs/${RUN_ID}`));
    expect(sent("POST")).toHaveLength(1);
  });

  it("starts one run, also when somebody clicks again before the page has changed", async () => {
    const user = userEvent.setup();
    const { sent } = serve([published], {
      [`POST /api/v1/workflows/${WORKFLOW_ID}/runs`]: () => jsonResponse(waitingRun(), 202),
    });
    let arrive = () => {};
    router.push.mockReturnValueOnce(new Promise<void>((resolve) => (arrive = resolve)));
    show();
    const button = await screen.findByRole("button", { name: "Run: Weekly sales check" });
    await user.click(button);
    await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
    // The run has started. Its page is still on its way, and the list is still here.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(sent("POST")).toHaveLength(1);

    await act(async () => arrive());
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("deletes after a confirmation that says what stays, and puts the focus on the page", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve([published, draft], {
      [`DELETE /api/v1/workflows/${WORKFLOW_ID}`]: () => {
        state.items = [draft];
        return emptyResponse();
      },
    });
    show();
    const button = await screen.findByRole("button", {
      name: "Delete workflow: Weekly sales check",
    });
    await user.click(button);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this workflow?" });
    expect(dialog).toHaveTextContent("Weekly sales check");
    expect(dialog).toHaveTextContent("Analyses and reports that it made stay.");
    expect(await axe(dialog)).toHaveNoViolations();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(button).toHaveFocus());
    expect(sent("DELETE")).toHaveLength(0);

    await user.click(button);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete workflow",
      }),
    );
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(sent("DELETE")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Workflows" })).toHaveFocus(),
    );
  });

  it("keeps the workflow when the API refuses to delete it", async () => {
    const user = userEvent.setup();
    serve([published], {
      [`DELETE /api/v1/workflows/${WORKFLOW_ID}`]: errorResponse(
        409,
        "run_active",
        "Cancel the runs of this workflow before deleting it.",
      ),
    });
    show();
    const button = await screen.findByRole("button", {
      name: "Delete workflow: Weekly sales check",
    });
    await user.click(button);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete workflow",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("creates a workflow with a name and opens it", async () => {
    const user = userEvent.setup();
    const { sent } = serve([], {
      "POST /api/v1/workflows": ({ body }) =>
        jsonResponse(
          {
            ...draft,
            id: "new",
            name: (body as { name: string }).name,
            definition: { format: 1, steps: [] },
            problems: { ok: false, errors: [], warnings: [] },
          },
          201,
        ),
    });
    const { container } = show();
    expect(await screen.findByRole("heading", { name: "No workflows yet" })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // The empty list offers it once, not twice.
    const button = screen.getByRole("button", { name: "New workflow" });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "New workflow" });
    expect(await axe(dialog)).toHaveNoViolations();
    expect(within(dialog).getByLabelText("Name")).toHaveFocus();

    // An empty name is refused here, next to the field.
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("Enter a name.")).toBeInTheDocument();
    expect(sent("POST")).toHaveLength(0);

    await user.type(within(dialog).getByLabelText("Name"), "  Stock check {Enter}");
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/workflows/new"));
    expect(sent("POST")[0]?.body).toEqual({ name: "Stock check" });
  });

  it("keeps the dialog open with the reason when the API refuses a new workflow", async () => {
    const user = userEvent.setup();
    serve([published], {
      "POST /api/v1/workflows": errorResponse(
        429,
        "workflow_limit_reached",
        "You have reached the limit of 50 workflows. Delete one to create another.",
      ),
    });
    show();
    const button = await screen.findByRole("button", { name: "New workflow" });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "New workflow" });
    await user.type(within(dialog).getByLabelText("Name"), "One more{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "You have reached the limit of 50 workflows.",
    );
    expect(router.push).not.toHaveBeenCalled();

    // Closed and opened again, it starts from an empty field without the old message.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(button).toHaveFocus());
    await user.click(button);
    const again = await screen.findByRole("dialog", { name: "New workflow" });
    expect(within(again).getByLabelText("Name")).toHaveValue("");
    expect(within(again).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("steps back to the last page when the only workflow on it is deleted", async () => {
    const user = userEvent.setup();
    let total = 21;
    const { sent } = serve([], {
      "GET /api/v1/workflows": ({ query }) => {
        const offset = Number(query.get("offset"));
        const items = offset === 0 ? [draft] : total > 20 ? [published] : [];
        return jsonResponse({ items, total });
      },
      [`DELETE /api/v1/workflows/${WORKFLOW_ID}`]: () => {
        total = 20;
        return emptyResponse();
      },
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Next" }));
    await user.click(
      await screen.findByRole("button", { name: "Delete workflow: Weekly sales check" }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete workflow",
      }),
    );
    await waitFor(() => expect(sent("DELETE")).toHaveLength(1));
    expect(await screen.findByRole("link", { name: "Stock check" })).toBeInTheDocument();
    expect(screen.queryByText("No workflows yet")).not.toBeInTheDocument();
  });

  it("shows an error with another try when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve([], {
      "GET /api/v1/workflows": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [published], total: 1 }),
    });
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your workflows could not be loaded");
    fails = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
  });
});

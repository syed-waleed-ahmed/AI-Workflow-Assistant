import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { errorResponse, jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { RUN_ID, runSummary, WORKFLOW_ID, workflowSummary } from "@/test/workflow-fixtures";
import { RunsView } from "./runs-view";

const OTHER_WORKFLOW = "88888888-8888-4888-8888-888888888888";
const EMPTY = { items: [], total: 0 };

function serve(overrides: Record<string, Route> = {}) {
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/workflows": {
      items: [workflowSummary(), workflowSummary({ id: OTHER_WORKFLOW, name: "Stock check" })],
      total: 2,
    },
    "GET /api/v1/runs": {
      items: [
        runSummary(),
        runSummary({
          id: "run-2",
          is_test: true,
          version: null,
          trigger: "test",
          status: "failed",
        }),
      ],
      total: 2,
    },
    ...overrides,
  });
  /** The query of the newest request for runs. */
  const asked = () => api.calls.filter((call) => call.path === "/api/v1/runs").at(-1)?.query;
  return { api, asked };
}

const show = () =>
  renderWithClient(
    <main>
      <RunsView />
    </main>,
  );

beforeEach(() => window.history.replaceState(null, "", "/app/runs"));

describe("RunsView", () => {
  it("lists each run with its state, version, trigger and duration", async () => {
    const { asked } = serve();
    const { container } = show();

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole("link", { name: /Weekly sales check/ })).toHaveAttribute(
      "href",
      `/app/runs/${RUN_ID}`,
    );
    expect(rows[0]).toHaveTextContent(/Completed.*Version 2.*Started by hand.*1m 15s/);
    expect(rows[1]).toHaveTextContent(/Failed.*Test/);
    expect(rows[1]).not.toHaveTextContent("Version");
    expect(asked()?.get("status")).toBeNull();
    expect(asked()?.get("workflow_id")).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("keeps the filters in the address and sends them", async () => {
    const user = userEvent.setup();
    const { asked } = serve();
    show();
    await screen.findAllByRole("listitem");

    await user.selectOptions(screen.getByLabelText("State"), "Failed");
    expect(window.location.search).toBe("?status=failed");
    await waitFor(() => expect(asked()?.get("status")).toBe("failed"));

    await user.selectOptions(screen.getByLabelText("Workflow"), "Stock check");
    expect(window.location.search).toBe(`?status=failed&workflow=${OTHER_WORKFLOW}`);
    await waitFor(() => expect(asked()?.get("workflow_id")).toBe(OTHER_WORKFLOW));

    await user.selectOptions(screen.getByLabelText("State"), "All states");
    expect(window.location.search).toBe(`?workflow=${OTHER_WORKFLOW}`);
  });

  it("opens with the filters of a link", async () => {
    window.history.replaceState(null, "", `/app/runs?status=waiting&workflow=${WORKFLOW_ID}`);
    const { asked } = serve();
    show();
    await waitFor(() => expect(asked()?.get("status")).toBe("waiting"));
    expect(asked()?.get("workflow_id")).toBe(WORKFLOW_ID);
    expect(screen.getByLabelText("State")).toHaveDisplayValue("Waiting");
    await waitFor(() =>
      expect(screen.getByLabelText("Workflow")).toHaveDisplayValue("Weekly sales check"),
    );
  });

  it("ignores filters that mean nothing, instead of asking the API for them", async () => {
    window.history.replaceState(null, "", "/app/runs?status=constructor&workflow=not-an-id");
    const { asked } = serve();
    show();
    await screen.findAllByRole("listitem");
    expect(asked()?.get("status")).toBeNull();
    expect(asked()?.get("workflow_id")).toBeNull();
    expect(screen.getByLabelText("State")).toHaveDisplayValue("All states");
  });

  it("says that a filter names a workflow that is not there", async () => {
    window.history.replaceState(
      null,
      "",
      "/app/runs?workflow=99999999-9999-4999-8999-999999999999",
    );
    serve({ "GET /api/v1/runs": EMPTY });
    show();
    await waitFor(() =>
      expect(screen.getByLabelText("Workflow")).toHaveDisplayValue("A workflow that is not there"),
    );
    expect(await screen.findByRole("heading", { name: "No such runs" })).toBeInTheDocument();
  });

  it("starts again on the first page when the filter changes", async () => {
    const user = userEvent.setup();
    const { asked } = serve({
      "GET /api/v1/runs": () => jsonResponse({ items: [runSummary()], total: 45 }),
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Next" }));
    await waitFor(() => expect(asked()?.get("offset")).toBe("20"));

    await user.selectOptions(screen.getByLabelText("State"), "Failed");
    await waitFor(() => expect(asked()?.get("status")).toBe("failed"));
    expect(asked()?.get("offset")).toBe("0");
  });

  it("offers a way out of an empty filter, and keeps the focus on the page", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/app/runs?status=cancelled");
    serve({
      "GET /api/v1/runs": ({ query }) =>
        jsonResponse(query.get("status") ? EMPTY : { items: [runSummary()], total: 1 }),
    });
    const { container } = show();
    const all = await screen.findByRole("button", { name: "Show all runs" });
    expect(await axe(container)).toHaveNoViolations();
    await user.click(all);
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
    expect(window.location.search).toBe("");
    expect(screen.getByRole("heading", { level: 1, name: "Runs" })).toHaveFocus();
  });

  it("points to the workflows when there has been no run", async () => {
    serve({ "GET /api/v1/runs": EMPTY });
    show();
    expect(await screen.findByRole("heading", { name: "No runs yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to workflows" })).toHaveAttribute(
      "href",
      "/app/workflows",
    );
  });

  it("shows an error with another try when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve({
      "GET /api/v1/runs": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [runSummary()], total: 1 }),
    });
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your runs could not be loaded");
    fails = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
  });
});

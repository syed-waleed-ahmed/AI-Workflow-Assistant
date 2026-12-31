import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RunSummary } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { mockApi, renderWithClient, type Route } from "@/test/utils";
import { approval, runSummary } from "@/test/workflow-fixtures";
import { WorkflowNotices } from "./workflow-notices";

const EMPTY = { items: [], total: 0 };

const serve = (overrides: Record<string, Route> = {}) =>
  mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/approvals": EMPTY,
    "GET /api/v1/runs": EMPTY,
    ...overrides,
  });

/** A run that failed so many hours ago. */
const failed = (id: string, hours: number): RunSummary =>
  runSummary({
    id,
    status: "failed",
    finished_at: new Date(Date.now() - hours * 3600 * 1000).toISOString(),
  });

const list = () => screen.findByRole("list", { name: "Workflows that need you" });

describe("WorkflowNotices", () => {
  it("names the approvals that wait and the runs that failed today, with links", async () => {
    const api = serve({
      "GET /api/v1/approvals": { items: [approval(), approval({ id: "b" })], total: 2 },
      "GET /api/v1/runs": { items: [failed("a", 1), failed("b", 23), failed("c", 25)], total: 3 },
    });
    const { container } = renderWithClient(<WorkflowNotices />);

    await list();
    expect(
      await screen.findByRole("link", { name: /2 approvals wait for your answer.*Answer/ }),
    ).toHaveAttribute("href", "/app/approvals");
    // The third one failed the day before.
    expect(
      await screen.findByRole("link", { name: /2 runs have failed in the last 24 hours/ }),
    ).toHaveAttribute("href", "/app/runs?status=failed");
    expect(api.calls.find((call) => call.path === "/api/v1/runs")?.query.get("status")).toBe(
      "failed",
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("leads to the run itself when only one failed", async () => {
    serve({ "GET /api/v1/runs": { items: [failed("only", 2)], total: 1 } });
    renderWithClient(<WorkflowNotices />);
    expect(
      await screen.findByRole("link", { name: /1 run has failed in the last 24 hours/ }),
    ).toHaveAttribute("href", "/app/runs/only");
    expect(screen.queryByText(/approval/)).not.toBeInTheDocument();
  });

  it("does not give a number as exact when the API has not listed all of them", async () => {
    serve({ "GET /api/v1/runs": { items: [failed("a", 1), failed("b", 2)], total: 130 } });
    renderWithClient(<WorkflowNotices />);
    expect(
      await screen.findByRole("link", { name: /At least 2 runs have failed in the last 24 hours/ }),
    ).toHaveAttribute("href", "/app/runs?status=failed");
  });

  it("shows nothing when there is nothing", async () => {
    const api = serve({ "GET /api/v1/runs": { items: [failed("old", 30)], total: 1 } });
    const { container } = renderWithClient(<WorkflowNotices />);
    await waitFor(() => expect(api.calls).toHaveLength(3));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("asks for nothing on a server without workflows", async () => {
    const api = serve({ "GET /api/v1/auth/me": { ...account, workflows_enabled: false } });
    const { container, client } = renderWithClient(<WorkflowNotices />);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(api.calls.map((call) => call.path)).toEqual(["/api/v1/auth/me"]);
    expect(container).toBeEmptyDOMElement();
  });
});

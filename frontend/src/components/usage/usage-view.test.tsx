import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "@/test/axe";
import { usageHistory } from "@/test/fixtures";
import { errorResponse, jsonResponse, mockApi, renderWithClient } from "@/test/utils";
import { UsageView } from "./usage-view";

const HISTORY = "GET /api/v1/users/me/usage/history";
const EXPORT = "GET /api/v1/users/me/usage/history/export";

beforeEach(() => window.history.replaceState(null, "", "/app/usage"));
afterEach(() => vi.restoreAllMocks());

/** One total of the summary row: its label, its number and what the number is made of. */
function figure(label: string): HTMLElement {
  return screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;
}

function cellsOf(table: string, row: string): string[] {
  const region = screen.getByRole("region", { name: table });
  const found = within(region).getByRole("row", { name: new RegExp(`^${row}`) });
  return within(found)
    .getAllByRole("cell")
    .map((cell) => cell.textContent ?? "");
}

describe("UsageView", () => {
  it("shows the totals of the period and what they are made of", async () => {
    mockApi({ [HISTORY]: usageHistory() });
    const { container } = renderWithClient(<UsageView />);

    await screen.findByText("Analyses", { selector: "dt" });
    expect(figure("Analyses")).toHaveTextContent("6");
    expect(figure("Analyses")).toHaveTextContent("4 completed, 1 failed, 1 cancelled");
    expect(figure("Workflow runs")).toHaveTextContent("7");
    expect(figure("Workflow runs")).toHaveTextContent(
      "4 succeeded, 1 failed, 1 cancelled, 1 in progress",
    );
    expect(figure("Requests to the AI model")).toHaveTextContent("21");
    expect(figure("Requests to the AI model")).toHaveTextContent("2 not answered");
    expect(figure("Tokens")).toHaveTextContent("70,400");
    expect(figure("Tokens")).toHaveTextContent(
      "61,000 sent, 12,500 of them from the cache; 9,400 written",
    );
    expect(screen.queryByText("Estimated cost")).not.toBeInTheDocument();
    expect(screen.getByText("Analyses and workflow runs by day")).toBeInTheDocument();
    expect(screen.getByText("Tokens by day")).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("lists the models, the workflows and the kinds of step", async () => {
    mockApi({ [HISTORY]: usageHistory() });
    renderWithClient(<UsageView />);

    await screen.findByRole("heading", { name: "Runs by workflow" });
    expect(cellsOf("Requests to the AI model, by model", "openai/gpt-oss-120b")).toEqual([
      "openai/gpt-oss-120b",
      "19",
      "2",
      "58,000",
      "12,500",
      "9,000",
      "2.3s",
    ]);
    expect(cellsOf("Requests to the AI model, by model", "openai/gpt-oss-20b").at(-1)).toBe(
      "940 ms",
    );
    expect(cellsOf("Runs by workflow", "Weekly sales report")).toEqual([
      "Weekly sales report",
      "5",
      "3",
      "1",
      "0",
      "1",
      "1m 05s",
    ]);
    // No run of it succeeded, so there is no time to give.
    expect(cellsOf("Runs by workflow", "Revenue alert").at(-1)).toBe("none");
    expect(screen.getByRole("link", { name: "Weekly sales report" })).toHaveAttribute(
      "href",
      "/app/runs?workflow=77777777-7777-4777-8777-777777777777",
    );
    expect(cellsOf("Steps by kind", "Get data")).toEqual(["Get data", "6", "1", "2", "1.8s"]);
    expect(cellsOf("Steps by kind", "Approval").at(-1)).toBe("1h 02m");
  });

  it("leaves out everything about workflows where the server has none", async () => {
    mockApi({ [HISTORY]: usageHistory({ runs: null, steps: [], workflows: [] }) });
    renderWithClient(<UsageView />);

    await screen.findByText("Analyses by day");
    expect(screen.queryByText("Workflow runs", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Runs by workflow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Steps by kind" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Runs are counted from the runs/)).not.toBeInTheDocument();
  });

  it("shows an estimate of the cost only when the server has prices", async () => {
    mockApi({
      [HISTORY]: usageHistory({
        cost: {
          amount: 0.8,
          input_per_million: 0.5,
          cached_input_per_million: 0.25,
          output_per_million: 2,
        },
      }),
    });
    renderWithClient(<UsageView />);

    await screen.findByText("Estimated cost");
    expect(figure("Estimated cost")).toHaveTextContent("$0.80");
    expect(figure("Estimated cost")).toHaveTextContent("Not a bill.");
  });

  it("says so when older runs of the period may be gone", async () => {
    const runs = { ...usageHistory().runs!, complete: false, runs_kept: 500 };
    mockApi({ [HISTORY]: usageHistory({ runs }) });
    renderWithClient(<UsageView />);

    expect(await screen.findByText(/Only your newest 500 runs are kept/)).toBeInTheDocument();
  });

  it("shows no zeros for a period in which nothing happened", async () => {
    const idle = usageHistory();
    mockApi({
      [HISTORY]: {
        ...idle,
        analyses: { ...idle.analyses, total: 0, completed: 0, failed: 0, cancelled: 0 },
        models: [],
        runs: { ...idle.runs!, total: 0 },
        steps: [],
        workflows: [],
      },
    });
    renderWithClient(<UsageView />);

    expect(
      await screen.findByRole("heading", { name: "Nothing in the last 30 days" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Analyses", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start an analysis" })).toHaveAttribute(
      "href",
      "/app/analyses/new",
    );
  });

  it("asks for the period that is chosen and keeps it in the address", async () => {
    const user = userEvent.setup();
    const api = mockApi({
      [HISTORY]: (call) => jsonResponse(usageHistory({ days: Number(call.query.get("days")) })),
    });
    renderWithClient(<UsageView />);
    await screen.findByText("Analyses", { selector: "dt" });
    expect(api.calls.at(-1)?.query.get("days")).toBe("30");

    await user.selectOptions(screen.getByLabelText("Period"), "Last 90 days");

    await waitFor(() => expect(api.calls.at(-1)?.query.get("days")).toBe("90"));
    expect(window.location.search).toBe("?days=90");

    await user.selectOptions(screen.getByLabelText("Period"), "Last 30 days");

    expect(window.location.pathname + window.location.search).toBe("/app/usage");
  });

  it("reads the period from the address, and takes the usual one for a period it does not offer", async () => {
    window.history.replaceState(null, "", "/app/usage?days=7");
    const api = mockApi({ [HISTORY]: usageHistory({ days: 7 }) });
    const first = renderWithClient(<UsageView />);
    await screen.findByText("Analyses", { selector: "dt" });
    expect(api.calls.at(-1)?.query.get("days")).toBe("7");
    expect(screen.getByLabelText("Period")).toHaveValue("7");
    first.unmount();

    window.history.replaceState(null, "", "/app/usage?days=14");
    renderWithClient(<UsageView />);
    await screen.findByText("Analyses", { selector: "dt" });
    expect(api.calls.at(-1)?.query.get("days")).toBe("30");
  });

  it("offers a new try when the history cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    mockApi({
      [HISTORY]: () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on the server.")
          : jsonResponse(usageHistory()),
    });
    renderWithClient(<UsageView />);

    expect(
      await screen.findByRole("heading", { name: "Your usage could not be loaded" }),
    ).toBeInTheDocument();
    fails = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Analyses", { selector: "dt" })).toBeInTheDocument();
  });

  it("downloads the days of the chosen period as a file", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/app/usage?days=7");
    const saved = vi.fn(() => "blob:usage");
    URL.createObjectURL = saved;
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const api = mockApi({
      [HISTORY]: usageHistory({ days: 7 }),
      [EXPORT]: new Response("day,analyses\n2026-12-31,3\n", {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="usage-2026-12-25-to-2026-12-31.csv"',
        },
      }),
    });
    renderWithClient(<UsageView />);
    await screen.findByText("Analyses", { selector: "dt" });

    await user.click(screen.getByRole("button", { name: "Export days as CSV" }));

    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const request = api.calls.find((call) => call.path.endsWith("/usage/history/export"));
    expect(request?.query.get("days")).toBe("7");
    const link = clicked.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe("usage-2026-12-25-to-2026-12-31.csv");
  });
});

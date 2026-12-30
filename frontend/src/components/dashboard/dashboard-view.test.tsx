import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { analysis, analysisSummary, datasetSummary, usage, user as account } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import { errorResponse, jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { approval } from "@/test/workflow-fixtures";
import { DashboardView } from "./dashboard-view";

const SUGGESTIONS = {
  questions: ["Which region has the highest revenue?", "How has revenue changed over time?"],
};

function mockDashboard(overrides: Record<string, Route> = {}) {
  return mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/users/me/usage": usage,
    "GET /api/v1/datasets": { items: [datasetSummary], total: 1 },
    "GET /api/v1/analyses": {
      items: [
        analysisSummary({
          id: "a-running",
          title: "Revenue growth by region",
          status: "running",
          finished_at: null,
        }),
        analysisSummary({ id: "a-done", title: "Which regions are underperforming?" }),
        analysisSummary({
          id: "a-failed",
          title: "Forecast next quarter",
          status: "failed",
          error: "The model is unavailable.",
        }),
      ],
      total: 3,
    },
    "GET /api/v1/reports": { items: [], total: 4 },
    [`GET /api/v1/datasets/${datasetSummary.id}/suggestions`]: SUGGESTIONS,
    "GET /api/v1/approvals": { items: [], total: 0 },
    "GET /api/v1/runs": { items: [], total: 0 },
    ...overrides,
  });
}

describe("DashboardView for a new user", () => {
  it("shows onboarding with the uploader instead of empty lists", async () => {
    mockDashboard({
      "GET /api/v1/users/me/usage": {
        ...usage,
        analyses_today: 0,
        datasets: 0,
        storage_used_bytes: 0,
      },
      "GET /api/v1/datasets": { items: [], total: 0 },
      "GET /api/v1/analyses": { items: [], total: 0 },
    });
    renderWithClient(<DashboardView />);

    expect(await screen.findByRole("heading", { name: "Get started" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome, Ada");
    expect(screen.getByText(/You have no datasets yet/)).toBeInTheDocument();
    // The next action is right there: upload or use the sample.
    expect(screen.getByRole("button", { name: "Choose file" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try the sample dataset" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recent analyses" })).not.toBeInTheDocument();
    expect(screen.queryByText("Start an analysis")).not.toBeInTheDocument();
    // Usage lives in the sidebar and settings, not on the dashboard.
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});

describe("DashboardView with data", () => {
  it("shows the quick start, headline counts, recent analyses with live status and datasets", async () => {
    mockDashboard();
    renderWithClient(<DashboardView />);

    expect(await screen.findByText("Start an analysis")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Get started" })).not.toBeInTheDocument();

    const recent = screen.getByRole("region", { name: "Recent analyses" });
    const rows = within(recent).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Running")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Completed")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Failed")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("The model is unavailable.")).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("link")).toHaveAttribute("href", "/app/analyses/a-running");

    const datasets = screen.getByRole("region", { name: "Datasets" });
    expect(within(datasets).getByRole("link", { name: /sample_sales\.csv/ })).toHaveAttribute(
      "href",
      `/app/datasets/${datasetSummary.id}`,
    );
    expect(within(datasets).getByText("2,400 rows × 11 columns")).toBeInTheDocument();

    // Each count leads to where those items live; reports are listed with their analyses.
    expect(await screen.findByRole("link", { name: "Reports: 4" })).toHaveAttribute(
      "href",
      "/app/analyses",
    );
    expect(screen.getByRole("link", { name: "Analyses: 3" })).toHaveAttribute(
      "href",
      "/app/analyses",
    );
    expect(screen.getByRole("link", { name: "Datasets: 1" })).toHaveAttribute(
      "href",
      "/app/datasets",
    );
  });

  it("points at the analysis that is still running", async () => {
    mockDashboard();
    renderWithClient(<DashboardView />);

    const banner = await screen.findByRole("link", {
      name: /Revenue growth by region.*View progress/,
    });
    expect(banner).toHaveAttribute("href", "/app/analyses/a-running");
  });

  it("names an approval that waits above everything else", async () => {
    mockDashboard({ "GET /api/v1/approvals": { items: [approval()], total: 1 } });
    renderWithClient(<DashboardView />);

    const notice = await screen.findByRole("link", { name: /1 approval waits for your answer/ });
    expect(notice).toHaveAttribute("href", "/app/approvals");
    const start = await screen.findByText("Start an analysis");
    expect(notice.compareDocumentPosition(start)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("starts an analysis from a suggested question and opens its workspace", async () => {
    const user = userEvent.setup();
    const created = analysis({ id: "a-new", status: "queued", title: SUGGESTIONS.questions[0] });
    const api = mockDashboard({
      "POST /api/v1/analyses": jsonResponse({ ...created, messages: [created.messages[0]] }, 202),
      "GET /api/v1/analyses/a-new/events": { status: "queued", turn: 1, error: null, events: [] },
    });
    renderWithClient(<DashboardView />);

    await user.click(await screen.findByRole("button", { name: SUGGESTIONS.questions[0] }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/analyses/a-new"));
    const post = api.calls.find((call) => call.method === "POST");
    expect(post?.body).toEqual({
      dataset_id: datasetSummary.id,
      question: SUGGESTIONS.questions[0],
    });
  });

  it("validates a typed question before sending it", async () => {
    const user = userEvent.setup();
    const api = mockDashboard();
    renderWithClient(<DashboardView />);

    const box = await screen.findByLabelText("Question about the selected dataset");
    await user.type(box, "ab{Enter}");

    expect(await screen.findByText("Ask a question of at least 3 characters.")).toBeInTheDocument();
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("sends nothing when the daily limit is reached and says why", async () => {
    mockDashboard({ "GET /api/v1/users/me/usage": { ...usage, analyses_today: 10 } });
    renderWithClient(<DashboardView />);

    const box = await screen.findByLabelText("Question about the selected dataset");
    expect(
      await screen.findByText(/You have used all 10 analyses available in a 24-hour period/),
    ).toBeInTheDocument();
    await userEvent.type(box, "Which region grew?{Enter}");
    expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: SUGGESTIONS.questions[0] }),
    ).not.toBeInTheDocument();
  });

  it("shows an error with a retry when the lists cannot be loaded", async () => {
    const user = userEvent.setup();
    let fail = true;
    mockDashboard({
      "GET /api/v1/datasets": () =>
        fail
          ? errorResponse(
              500,
              "internal_error",
              "Something went wrong on our side. Please try again.",
            )
          : jsonResponse({ items: [datasetSummary], total: 1 }),
    });
    renderWithClient(<DashboardView />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your dashboard could not be loaded");
    expect(alert).toHaveTextContent("Something went wrong on our side. Please try again.");
    expect(alert).toHaveTextContent("Request ID: req-test");

    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Start an analysis")).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    mockDashboard();
    const { container } = renderWithClient(
      <main>
        <DashboardView />
      </main>,
    );
    await screen.findByText("Start an analysis");
    await screen.findByRole("link", { name: "Reports: 4" });
    expect(await axe(container)).toHaveNoViolations();
  });
});

import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { describe, expect, it } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import type { AnalystSetup } from "@/lib/api/types";
import { analysis, datasetSummary, usage } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import { jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { NewAnalysis } from "./new-analysis";

const SALES = { ...datasetSummary, id: "d-sales", name: "sales.csv" };
const TICKETS = { ...datasetSummary, id: "d-tickets", name: "tickets.csv" };
const SUGGESTION = "How do the groups compare?";
const REVIEW: AnalystSetup = {
  id: "setup-review",
  name: "Monthly review",
  instructions: "Write for a sales manager.",
  tools: null,
  max_rounds: null,
  max_tool_calls: null,
  created_at: "2026-12-30T09:00:00Z",
  updated_at: "2026-12-30T09:00:00Z",
};
const QUALITY: AnalystSetup = {
  ...REVIEW,
  id: "setup-quality",
  name: "Quality check",
  instructions: "",
  tools: ["data_quality", "aggregate"],
  max_rounds: 1,
};
const WITH_SETUPS = { "GET /api/v1/setups": { items: [REVIEW, QUALITY], total: 2 } };

function mockPage(routes: Record<string, Route> = {}) {
  return mockApi({
    "GET /api/v1/datasets": { items: [SALES, TICKETS], total: 2 },
    "GET /api/v1/datasets/d-sales/suggestions": { questions: [SUGGESTION] },
    "GET /api/v1/datasets/d-tickets/suggestions": { questions: [SUGGESTION] },
    "GET /api/v1/users/me/usage": usage,
    "GET /api/v1/setups": { items: [], total: 0 },
    "GET /api/v1/analyses": { items: [], total: 0 },
    "POST /api/v1/analyses": jsonResponse(analysis({ id: "a-new", status: "queued" }), 202),
    [`GET /api/v1/analyses/a-new/events`]: { status: "queued", turn: 1, error: null, events: [] },
    ...routes,
  });
}

function visit(datasetId: string, setupId?: string) {
  const setup = setupId ? `&setup=${setupId}` : "";
  window.history.replaceState(null, "", `/app/analyses/new?dataset=${datasetId}${setup}`);
}

describe("NewAnalysis", () => {
  it("selects the dataset of the link each time, although the page stays mounted", async () => {
    const user = userEvent.setup();
    const api = mockPage();
    visit("d-sales");
    renderWithClient(<NewAnalysis />);
    const select = await screen.findByLabelText("Dataset");
    expect(select).toHaveValue("d-sales");

    act(() => visit("d-tickets"));
    expect(select).toHaveValue("d-tickets");

    await user.type(screen.getByLabelText("Your question"), "Which team is slowest?{Enter}");
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/analyses/a-new"));
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      dataset_id: "d-tickets",
      question: "Which team is slowest?",
    });
  });

  it("puts a dataset picked from the list into the address", async () => {
    const user = userEvent.setup();
    mockPage();
    renderWithClient(<NewAnalysis />);
    const select = await screen.findByLabelText("Dataset");
    await user.selectOptions(select, "tickets.csv");
    expect(select).toHaveValue("d-tickets");
    expect(window.location.search).toBe("?dataset=d-tickets");
  });

  it("sends a suggestion without touching the draft", async () => {
    const user = userEvent.setup();
    const api = mockPage();
    renderWithClient(<NewAnalysis />);
    const box = await screen.findByLabelText("Your question");
    await user.type(box, "Half a question");
    await user.click(await screen.findByRole("button", { name: SUGGESTION }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(api.calls.find((call) => call.method === "POST")?.body).toMatchObject({
      question: SUGGESTION,
    });
    expect(box).toHaveValue("Half a question");
  });

  it("says beforehand when the allowance all accounts share is used up", async () => {
    const user = userEvent.setup();
    const api = mockPage({
      "GET /api/v1/users/me/usage": {
        ...usage,
        analyses_available: false,
        analyses_available_at: "2026-11-14T15:20:00Z",
      },
    });
    renderWithClient(<NewAnalysis />);
    expect(
      await screen.findByText(/which all accounts share, is used up for now\. The next analysis/),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Your question"), "Which team is slowest?{Enter}");
    expect(screen.getByRole("button", { name: "Start analysis" })).toBeDisabled();
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("does not take someone who has moved on to the new analysis", async () => {
    const user = userEvent.setup();
    let answer: (response: Response) => void = () => undefined;
    mockPage({
      "POST /api/v1/analyses": () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const { client, rerender } = renderWithClient(
      <Activity mode="visible">
        <NewAnalysis />
      </Activity>,
    );
    await user.type(await screen.findByLabelText("Your question"), "Which team is slowest?{Enter}");
    // Another page is opened: this one is hidden, not removed.
    rerender(
      <QueryClientProvider client={client}>
        <Activity mode="hidden">
          <NewAnalysis />
        </Activity>
      </QueryClientProvider>,
    );
    await act(async () => {
      answer(jsonResponse(analysis({ id: "a-new", status: "queued" }), 202));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("still names a dataset that is missing", async () => {
    mockPage();
    visit("d-deleted");
    renderWithClient(<NewAnalysis />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/was not found/)).toBeInTheDocument();
    expect(screen.getByLabelText("Dataset")).toHaveValue("d-sales");
  });

  it("offers no set-up to an account that has none", async () => {
    const api = mockPage();
    visit("d-sales");
    renderWithClient(<NewAnalysis />);
    await screen.findByLabelText("Your question");
    await waitFor(() => expect(api.calls.some((call) => call.path.endsWith("/setups"))).toBe(true));
    expect(await screen.findByText(/You have used 3 of 10 analyses/)).toBeVisible();
    expect(screen.queryByLabelText("Set-up")).not.toBeInTheDocument();
    expect(screen.queryByText(/set-up/i)).not.toBeInTheDocument();
  });

  it("starts the analysis with the set-up that was picked, and keeps the choice in the address", async () => {
    const user = userEvent.setup();
    const api = mockPage(WITH_SETUPS);
    visit("d-sales");
    renderWithClient(<NewAnalysis />);
    const select = await screen.findByLabelText("Set-up");
    expect(select).toHaveValue("");
    expect(select).toHaveAccessibleDescription(/^A set-up adds what you saved/);
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["None", "Monthly review", "Quality check"]);
    expect(screen.queryByText(/instructions of the set-up are sent/)).not.toBeInTheDocument();

    await user.selectOptions(select, "Quality check");
    expect(select).toHaveValue("setup-quality");
    expect(window.location.search).toBe("?dataset=d-sales&setup=setup-quality");
    expect(select).toHaveAccessibleDescription(
      "The analysis keeps a copy of this set-up, also for follow-up questions. It is limited to 2 tools · 1 round.",
    );
    expect(
      screen.getByText(/The instructions of the set-up are sent to the model too\./),
    ).toBeVisible();

    // Another dataset keeps the set-up.
    await user.selectOptions(screen.getByLabelText("Dataset"), "tickets.csv");
    expect(window.location.search).toBe("?dataset=d-tickets&setup=setup-quality");
    expect(screen.getByLabelText("Set-up")).toHaveValue("setup-quality");

    await user.type(screen.getByLabelText("Your question"), "Which columns have gaps?{Enter}");
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/analyses/a-new"));
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      dataset_id: "d-tickets",
      question: "Which columns have gaps?",
      setup_id: "setup-quality",
    });
  });

  it("selects the set-up of the link, and starts without one after None is picked", async () => {
    const user = userEvent.setup();
    const api = mockPage(WITH_SETUPS);
    visit("d-sales", "setup-review");
    renderWithClient(<NewAnalysis />);
    const select = await screen.findByLabelText("Set-up");
    expect(select).toHaveValue("setup-review");
    expect(select).toHaveAccessibleDescription(
      "The analysis keeps a copy of this set-up, also for follow-up questions.",
    );
    expect(screen.getByRole("link", { name: "Manage set-ups" })).toHaveAttribute(
      "href",
      "/app/setups",
    );

    await user.selectOptions(select, "None");
    expect(window.location.search).toBe("?dataset=d-sales");
    await user.type(screen.getByLabelText("Your question"), "What sold best?{Enter}");
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      dataset_id: "d-sales",
      question: "What sold best?",
    });
  });

  it("says that the set-up of the link is gone, and starts without one", async () => {
    const user = userEvent.setup();
    const api = mockPage(WITH_SETUPS);
    visit("d-sales", "setup-deleted");
    renderWithClient(<NewAnalysis />);
    const select = await screen.findByLabelText("Set-up");
    expect(select).toHaveValue("");
    expect(
      await screen.findByText(
        "The set-up in the link was not found. The analysis starts without one.",
      ),
    ).toBeVisible();

    await user.type(screen.getByLabelText("Your question"), "What sold best?{Enter}");
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      dataset_id: "d-sales",
      question: "What sold best?",
    });
  });
});

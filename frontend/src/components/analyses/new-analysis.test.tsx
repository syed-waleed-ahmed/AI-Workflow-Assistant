import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { describe, expect, it } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { analysis, datasetSummary, usage } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import { jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { NewAnalysis } from "./new-analysis";

const SALES = { ...datasetSummary, id: "d-sales", name: "sales.csv" };
const TICKETS = { ...datasetSummary, id: "d-tickets", name: "tickets.csv" };
const SUGGESTION = "How do the groups compare?";

function mockPage(routes: Record<string, Route> = {}) {
  return mockApi({
    "GET /api/v1/datasets": { items: [SALES, TICKETS], total: 2 },
    "GET /api/v1/datasets/d-sales/suggestions": { questions: [SUGGESTION] },
    "GET /api/v1/datasets/d-tickets/suggestions": { questions: [SUGGESTION] },
    "GET /api/v1/users/me/usage": usage,
    "GET /api/v1/analyses": { items: [], total: 0 },
    "POST /api/v1/analyses": jsonResponse(analysis({ id: "a-new", status: "queued" }), 202),
    [`GET /api/v1/analyses/a-new/events`]: { status: "queued", turn: 1, error: null, events: [] },
    ...routes,
  });
}

function visit(datasetId: string) {
  window.history.replaceState(null, "", `/app/analyses/new?dataset=${datasetId}`);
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
});

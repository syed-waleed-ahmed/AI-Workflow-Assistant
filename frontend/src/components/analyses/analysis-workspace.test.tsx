import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RefreshNotice } from "@/components/common/refresh-notice";
import { analysis, datasetSummary, report, REPORT_ID, sampleReport } from "@/test/fixtures";
import { errorResponse, jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { AnalysisWorkspace } from "./analysis-workspace";

const ID = "22222222-2222-4222-8222-222222222222";
const SUGGESTIONS = {
  questions: ["Which regions are underperforming?", "Which channel performs best?"],
};

function mockWorkspace(routes: Record<string, Route>) {
  return mockApi({
    [`GET /api/v1/datasets/${datasetSummary.id}/suggestions`]: SUGGESTIONS,
    ...routes,
  });
}

describe("AnalysisWorkspace", () => {
  it("renders the conversation: the question, then the stored report inline", async () => {
    mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: analysis(),
      [`GET /api/v1/analyses/${ID}/events`]: {
        status: "completed",
        turn: 1,
        error: null,
        events: [],
      },
      [`GET /api/v1/reports/${REPORT_ID}`]: report,
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Which regions are underperforming?" }),
    ).toBeInTheDocument();
    const turn = screen.getByRole("region", { name: "Question 1" });
    expect(within(turn).getByText("You asked")).toBeInTheDocument();
    expect(
      await within(turn).findByRole("heading", { level: 2, name: sampleReport.title }),
    ).toBeInTheDocument();
    expect(
      within(turn).getByText("35 figures agree with the computed results"),
    ).toBeInTheDocument();
    expect(within(turn).getByRole("link", { name: "Open report" })).toHaveAttribute(
      "href",
      `/app/reports/${REPORT_ID}`,
    );

    // Finished: follow-ups are offered, minus the question already asked.
    expect(screen.getByLabelText("Ask a follow-up question")).toBeEnabled();
    expect(
      await screen.findByRole("button", { name: "Which channel performs best?" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Which regions are underperforming?" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel analysis" })).not.toBeInTheDocument();
    expect(screen.queryByText("Set-up:")).not.toBeInTheDocument();
  });

  it("names the set-up that the analysis was started with", async () => {
    mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: analysis({ setup_name: "Monthly review" }),
      [`GET /api/v1/analyses/${ID}/events`]: {
        status: "completed",
        turn: 1,
        error: null,
        events: [],
      },
      [`GET /api/v1/reports/${REPORT_ID}`]: report,
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);
    await screen.findByRole("heading", { level: 1, name: "Which regions are underperforming?" });
    expect(screen.getByText("Set-up:").parentElement).toHaveTextContent("Set-up:Monthly review");
  });

  it("shows why a run failed and retries by asking the same question again", async () => {
    const user = userEvent.setup();
    const failed = analysis({ status: "failed", error: "The AI model did not respond in time." });
    const failedDetail = { ...failed, messages: [failed.messages[0]!] };
    const requeued = { ...failedDetail, status: "queued", turn: 2, error: null };
    const api = mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: failedDetail,
      [`GET /api/v1/analyses/${ID}/events`]: {
        status: "failed",
        turn: 1,
        error: "The AI model did not respond in time.",
        events: [],
      },
      [`POST /api/v1/analyses/${ID}/messages`]: jsonResponse(requeued, 202),
      "GET /api/v1/analyses": { items: [], total: 0 },
      "GET /api/v1/users/me/usage": errorResponse(500, "internal_error", "unused"),
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The analysis failed");
    expect(alert).toHaveTextContent("The AI model did not respond in time.");

    await user.click(within(alert).getByRole("button", { name: "Ask again" }));

    await waitFor(() => {
      const post = api.calls.find((call) => call.method === "POST");
      expect(post?.body).toEqual({ question: "Which regions are underperforming?" });
    });
  });

  it("shows live progress with a cancel button while running, and blocks follow-ups", async () => {
    const user = userEvent.setup();
    const running = analysis({ status: "running", finished_at: null });
    const api = mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: { ...running, messages: [running.messages[0]!] },
      [`GET /api/v1/analyses/${ID}/events`]: {
        status: "running",
        turn: 1,
        error: null,
        events: [
          {
            id: 1,
            turn: 1,
            kind: "status",
            label: "Loading the dataset",
            detail: null,
            created_at: "2026-11-13T11:00:03Z",
          },
          {
            id: 2,
            turn: 1,
            kind: "tool",
            label: "Calculating sum of revenue by region",
            detail: { tool: "aggregate", evidence_id: "E1", state: "running" },
            created_at: "2026-11-13T11:00:09Z",
          },
        ],
      },
      [`POST /api/v1/analyses/${ID}/cancel`]: { ...running, status: "running" },
      "GET /api/v1/analyses": { items: [], total: 0 },
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);

    const activity = await screen.findByRole("list", { name: "Analysis activity" });
    expect(within(activity).getByText("Calculating sum of revenue by region")).toBeInTheDocument();
    expect(within(activity).getByText("E1")).toBeInTheDocument();
    expect(screen.getByText("Analysing your data")).toBeInTheDocument();
    const box = screen.getByLabelText("Ask a follow-up question");
    // The next question can be written, but not sent yet.
    await user.type(box, "And by channel?{Enter}");
    expect(box).toHaveValue("And by channel?");
    expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
    expect(
      screen.getByText("You can send a follow-up when this analysis finishes."),
    ).toBeInTheDocument();
    expect(api.calls.some((call) => call.path.endsWith("/messages"))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Cancel analysis" }));

    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path.endsWith("/cancel") && call.method === "POST"),
      ).toBe(true),
    );
  });

  it("explains a missing analysis instead of offering a pointless retry", async () => {
    mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: errorResponse(404, "not_found", "Analysis not found."),
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Analysis not found");
    expect(within(alert).queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(within(alert).getByRole("link", { name: "Back to analyses" })).toHaveAttribute(
      "href",
      "/app/analyses",
    );
  });

  const running = analysis({ status: "running", finished_at: null });
  const runningDetail = { ...running, messages: [running.messages[0]!] };

  it("says that progress cannot be loaded, keeps trying more slowly and recovers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = true;
    const api = mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: runningDetail,
      [`GET /api/v1/analyses/${ID}/events`]: () =>
        failing
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ status: "running", turn: 1, error: null, events: [] }),
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);

    expect(await screen.findByText(/Progress cannot be loaded right now\. The/)).toBeVisible();
    expect(screen.queryByText("Waiting for a worker to pick this up…")).not.toBeInTheDocument();
    const polls = () => api.calls.filter((call) => call.path.endsWith("/events")).length;
    const before = polls();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(polls()).toBe(before);

    failing = false;
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.getByText("Waiting for a worker to pick this up…")).toBeInTheDocument();
    expect(screen.queryByText(/Progress cannot be loaded/)).not.toBeInTheDocument();
  });

  it("stops asking and says so when the analysis was deleted elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let deleted = false;
    const gone = () => errorResponse(404, "not_found", "Analysis not found.");
    const api = mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: () => (deleted ? gone() : jsonResponse(runningDetail)),
      [`GET /api/v1/analyses/${ID}/events`]: () =>
        deleted ? gone() : jsonResponse({ status: "running", turn: 1, error: null, events: [] }),
    });
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);
    await screen.findByText("Waiting for a worker to pick this up…");

    deleted = true;
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(await screen.findByRole("alert")).toHaveTextContent("Analysis not found");
    const calls = api.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.calls).toHaveLength(calls);
  });

  it("keeps the conversation and the draft when a refresh fails", async () => {
    const user = userEvent.setup();
    let failing = false;
    mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: () =>
        failing
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse(analysis()),
      [`GET /api/v1/analyses/${ID}/events`]: {
        status: "completed",
        turn: 1,
        error: null,
        events: [],
      },
      [`GET /api/v1/reports/${REPORT_ID}`]: report,
    });
    const { client } = renderWithClient(
      <>
        <RefreshNotice />
        <AnalysisWorkspace analysisId={ID} />
      </>,
    );
    const box = await screen.findByLabelText("Ask a follow-up question");
    await user.type(box, "And by channel?");

    failing = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["analyses", "detail", ID] });
      // The page hears of the failure a moment later.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText(/This page could not be refreshed/)).toBeInTheDocument();
    expect(screen.getByLabelText("Ask a follow-up question")).toHaveValue("And by channel?");
    expect(screen.getByRole("region", { name: "Question 1" })).toBeInTheDocument();

    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByText(/This page could not be refreshed/)).not.toBeInTheDocument(),
    );
  });

  it("opens at the top, and moves to a question only when it is asked", async () => {
    const user = userEvent.setup();
    const requeued = { ...runningDetail, status: "queued", turn: 2 };
    let asked = false;
    mockWorkspace({
      [`GET /api/v1/analyses/${ID}`]: () => jsonResponse(asked ? requeued : analysis()),
      [`GET /api/v1/analyses/${ID}/events`]: () =>
        jsonResponse({
          status: asked ? "queued" : "completed",
          turn: asked ? 2 : 1,
          error: null,
          events: [],
        }),
      [`GET /api/v1/reports/${REPORT_ID}`]: report,
      [`POST /api/v1/analyses/${ID}/messages`]: () => {
        asked = true;
        return jsonResponse(requeued, 202);
      },
    });
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    renderWithClient(<AnalysisWorkspace analysisId={ID} />);
    const box = await screen.findByLabelText("Ask a follow-up question");
    await screen.findByRole("heading", { level: 2, name: sampleReport.title });
    expect(scroll).not.toHaveBeenCalled();

    await user.type(box, "And by channel?{Enter}");
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    // The keyboard stays in the box, ready for the next question.
    expect(box).toHaveFocus();
    expect(box).toHaveValue("");
  });
});

import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import { approvalsApi, runsApi } from "@/lib/api/endpoints";
import type { ApprovalList, Run, RunEvent, RunEvents, StepRun, StepStatus } from "@/lib/api/types";
import { EVENTS_PAGE, hasMoved, mergeRunEvents } from "@/lib/workflows/run-progress";
import { createTestQueryClient, renderWithClient } from "@/test/utils";
import { approval } from "@/test/workflow-fixtures";
import { queryKeys } from "./keys";
import { useCancelRun, useDecide, useRun } from "./workflow-hooks";

const RUN_ID = "33333333-3333-4333-8333-333333333333";

function step(status: StepStatus): StepRun {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    step_id: "sales",
    name: "Sales",
    type: "get_data",
    status,
    attempts: 1,
    available_at: "2026-12-30T10:00:00Z",
    started_at: "2026-12-30T10:00:00Z",
    finished_at: null,
    error: null,
    skip_reason: null,
    output: status === "succeeded" ? { summary: "1,200 rows" } : null,
    delivery: null,
    data_gone: false,
  };
}

function run(status: Run["status"], stepStatus: StepStatus): Run {
  return {
    id: RUN_ID,
    workflow_id: "55555555-5555-4555-8555-555555555555",
    workflow_name: "Weekly check",
    version: 1,
    is_test: false,
    trigger: "manual",
    status,
    cancel_requested: false,
    created_at: "2026-12-30T10:00:00Z",
    finished_at: null,
    definition: { format: 1, steps: [] },
    steps: [step(stepStatus)],
  };
}

const event = (id: number): RunEvent => ({
  id,
  step_id: null,
  level: "info",
  message: `Event ${id}`,
  created_at: "2026-12-30T10:00:00Z",
});

const answer = (of: Run, events: RunEvent[]): RunEvents => ({
  status: of.status,
  cancel_requested: of.cancel_requested,
  steps: of.steps,
  events,
});

describe("progress of a run", () => {
  it("adds only events that are new, and keeps the list as it is without any", () => {
    const active = run("running", "running");
    const first = mergeRunEvents(undefined, answer(active, [event(1), event(2)]));
    const second = mergeRunEvents(first, answer(active, [event(2), event(3)]));
    expect(second.events.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(second.lastId).toBe(3);
    expect(mergeRunEvents(second, answer(active, [])).events).toBe(second.events);
  });

  it("notices a step that is tried again", () => {
    const active = run("running", "running");
    const retried = { ...active, steps: [{ ...step("running"), attempts: 2 }] };
    expect(hasMoved(active, mergeRunEvents(undefined, answer(active, [])))).toBe(false);
    expect(hasMoved(active, mergeRunEvents(undefined, answer(retried, [])))).toBe(true);
  });
});

function RunProbe() {
  const { run: shown, events } = useRun(RUN_ID);
  const cancel = useCancelRun(RUN_ID);
  if (!shown) return <p>Loading</p>;
  return (
    <>
      <p>run {shown.status}</p>
      <p>step {shown.steps[0]?.status}</p>
      <p>result {shown.steps[0]?.output?.summary ?? "none"}</p>
      <p>events {events.length}</p>
      <button onClick={() => cancel.mutate()}>Cancel</button>
    </>
  );
}

describe("useRun", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows progress from the polls and reads the results once a step has ended", async () => {
    const active = run("running", "running");
    const done = { ...run("succeeded", "succeeded"), finished_at: "2026-12-30T10:01:00Z" };
    const get = vi.spyOn(runsApi, "get").mockResolvedValue(active);
    const events = vi.spyOn(runsApi, "events").mockResolvedValue(answer(active, [event(1)]));
    renderWithClient(<RunProbe />);
    expect(await screen.findByText("step running")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(events.mock.calls.length).toBeGreaterThan(2);
    expect(get).toHaveBeenCalledTimes(1);

    get.mockResolvedValue(done);
    events.mockResolvedValue(answer(done, [event(2)]));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await waitFor(() => expect(screen.getByText("result 1,200 rows")).toBeInTheDocument());
    expect(screen.getByText("events 2")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);

    const polls = events.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(events).toHaveBeenCalledTimes(polls);
  });

  it("reads on when there are more events than fit in one answer", async () => {
    const done = run("succeeded", "succeeded");
    vi.spyOn(runsApi, "get").mockResolvedValue(done);
    const page = Array.from({ length: EVENTS_PAGE }, (_, index) => event(index + 1));
    const events = vi
      .spyOn(runsApi, "events")
      .mockResolvedValueOnce(answer(done, page))
      .mockResolvedValueOnce(answer(done, [event(EVENTS_PAGE + 1)]));
    renderWithClient(<RunProbe />);
    expect(await screen.findByText(`events ${EVENTS_PAGE + 1}`)).toBeInTheDocument();
    expect(events.mock.calls.map((call) => call[1])).toEqual([0, EVENTS_PAGE]);
  });

  it("shows a cancelled run at once, not the state of the poll before", async () => {
    const active = run("waiting", "waiting");
    vi.spyOn(runsApi, "get").mockResolvedValue(active);
    vi.spyOn(runsApi, "events").mockResolvedValueOnce(answer(active, []));
    const cancelled = run("cancelled", "cancelled");
    vi.spyOn(runsApi, "cancel").mockResolvedValue(cancelled);
    renderWithClient(<RunProbe />);
    await screen.findByText("run waiting");
    vi.spyOn(runsApi, "events").mockReturnValue(new Promise(() => {}));
    await act(() => vi.advanceTimersByTimeAsync(10));
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("run cancelled")).toBeInTheDocument();
  });

  it("asks again when the run ended between the two first answers", async () => {
    const active = run("running", "running");
    const done = run("succeeded", "succeeded");
    let answerRun: (value: Run) => void = () => {};
    const get = vi
      .spyOn(runsApi, "get")
      .mockReturnValueOnce(new Promise((resolve) => (answerRun = resolve)));
    vi.spyOn(runsApi, "events").mockResolvedValue(answer(done, []));
    renderWithClient(<RunProbe />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    get.mockResolvedValue(done);
    // Read before the run ended, but it arrives after the events that know of the end.
    await act(async () => answerRun(active));
    expect(await screen.findByText("run running")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(await screen.findByText("run succeeded")).toBeInTheDocument();
    expect(await screen.findByText("result 1,200 rows")).toBeInTheDocument();
  });

  it("reads the approvals again when a quick run waits before the first poll", async () => {
    // Started here, so the run is known as running, and no poll has seen it that way.
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.run(RUN_ID), run("running", "running"));
    client.setQueryData<ApprovalList>(queryKeys.approvals, { items: [], total: 0 });
    const waiting = run("waiting", "waiting");
    vi.spyOn(runsApi, "get").mockResolvedValue(waiting);
    vi.spyOn(runsApi, "events").mockResolvedValue(answer(waiting, []));
    renderWithClient(<RunProbe />, client);
    expect(await screen.findByText("run waiting")).toBeInTheDocument();
    expect(client.getQueryState(queryKeys.approvals)?.isInvalidated).toBe(true);
  });

  it("lets a slow read of the results end, however many polls come meanwhile", async () => {
    const active = run("running", "running");
    const later = { ...active, steps: [{ ...step("succeeded") }] };
    const get = vi.spyOn(runsApi, "get").mockResolvedValue(active);
    const events = vi.spyOn(runsApi, "events").mockResolvedValue(answer(active, []));
    renderWithClient(<RunProbe />);
    await screen.findByText("step running");

    get.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(later), 5000)));
    events.mockResolvedValue(answer(later, []));
    await act(() => vi.advanceTimersByTimeAsync(7000));
    expect(screen.getByText("result 1,200 rows")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("reads the run again when it could not be cancelled any more", async () => {
    const active = run("running", "running");
    const get = vi.spyOn(runsApi, "get").mockResolvedValue(active);
    vi.spyOn(runsApi, "events").mockResolvedValue(answer(active, []));
    vi.spyOn(runsApi, "cancel").mockRejectedValue(
      new ApiError(409, "run_finished", "This run has already ended."),
    );
    renderWithClient(<RunProbe />);
    await screen.findByText("run running");
    const done = run("succeeded", "succeeded");
    get.mockResolvedValue(done);
    vi.spyOn(runsApi, "events").mockResolvedValue(answer(done, []));
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("run succeeded")).toBeInTheDocument();
  });
});

function DecideProbe() {
  const decide = useDecide();
  return (
    <button onClick={() => decide.mutate({ id: "a-1", runId: RUN_ID, decision: "approve" })}>
      Approve
    </button>
  );
}

describe("useDecide", () => {
  const client = () => {
    const made = createTestQueryClient();
    made.setQueryData<ApprovalList>(queryKeys.approvals, {
      items: [approval({ id: "a-1" }), approval({ id: "a-2" })],
      total: 2,
    });
    made.setQueryData<Run>(queryKeys.run(RUN_ID), run("waiting", "waiting"));
    return made;
  };

  it("takes an answered approval off the list at once", async () => {
    const decide = vi.spyOn(approvalsApi, "decide").mockResolvedValue(run("running", "running"));
    const { client: used } = renderWithClient(<DecideProbe />, client());
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(used.getQueryData<ApprovalList>(queryKeys.approvals)).toEqual({
        items: [approval({ id: "a-2" })],
        total: 1,
      }),
    );
    expect(decide).toHaveBeenCalledWith("a-1", { decision: "approve", comment: undefined });
    expect(used.getQueryData<Run>(queryKeys.run(RUN_ID))?.status).toBe("running");
  });

  it("asks for the list and the run again after a refusal", async () => {
    vi.spyOn(approvalsApi, "decide").mockRejectedValue(
      new ApiError(409, "already_decided", "This approval has already been answered or cancelled."),
    );
    const { client: used } = renderWithClient(<DecideProbe />, client());
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(used.getQueryState(queryKeys.approvals)?.isInvalidated).toBe(true));
    expect(used.getQueryState(queryKeys.run(RUN_ID))?.isInvalidated).toBe(true);
    expect(used.getQueryData<ApprovalList>(queryKeys.approvals)?.total).toBe(2);
  });
});

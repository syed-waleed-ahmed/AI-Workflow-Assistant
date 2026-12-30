import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runsApi } from "@/lib/api/endpoints";
import type { Run, RunEvent, RunEvents, StepRun, StepStatus } from "@/lib/api/types";
import { EVENTS_PAGE, hasMoved, mergeRunEvents } from "@/lib/workflows/run-progress";
import { renderWithClient } from "@/test/utils";
import { useCancelRun, useRun } from "./workflow-hooks";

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
});

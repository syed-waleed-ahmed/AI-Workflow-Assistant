import { describe, expect, it } from "vitest";
import {
  approvalWaiting,
  dropFound,
  idleStep,
  revenueDone,
  run,
  runEvent,
  salesDone,
  stepRun,
  waitingRun,
} from "@/test/workflow-fixtures";
import { triggerLabel, versionLabel } from "./labels";
import {
  branchSentence,
  endedSteps,
  failedSteps,
  isUncertain,
  runSentence,
  skipSentence,
  uncertainDeliveries,
  waitReason,
} from "./run-view";

const unknown = {
  target: "hooks.example.com",
  status: "unknown",
  detail: null,
  finished_at: null,
} as const;
const rejected = stepRun("approve", "approval", {
  status: "cancelled",
  output: { summary: "Rejected by Ada.", values: { decided_by: "Ada", comment: "" } },
});

describe("where a run stands", () => {
  it("says what a waiting run waits for", () => {
    expect(runSentence(waitingRun())).toBe("The run waits for your answer: “Approve”.");
    const analysis = stepRun("revenue", "analyse", { status: "waiting", finished_at: null });
    expect(runSentence(run([salesDone, analysis], { status: "waiting" }))).toMatch(
      /waits for the AI analyst/,
    );
    expect(endedSteps(waitingRun())).toBe(3);
  });

  it("tells a rejection, a cancelled run and a cancelled analysis apart", () => {
    const steps = [salesDone, revenueDone, dropFound, rejected];
    expect(runSentence(run(steps, { status: "cancelled" }))).toBe(
      "The run has ended: “Approve” was rejected, so nothing after it ran.",
    );
    expect(runSentence(run(steps, { status: "cancelled", cancel_requested: true }))).toMatch(
      /^The run was cancelled/,
    );
    const analysis = stepRun("revenue", "analyse", { status: "cancelled", output: null });
    expect(runSentence(run([salesDone, analysis], { status: "cancelled" }))).toBe(
      "The run has ended: “Revenue” was cancelled, so nothing after it ran.",
    );
  });

  it("does not call a message lost when nobody knows whether it arrived", () => {
    const lost = stepRun("notify", "deliver", {
      status: "failed",
      output: null,
      delivery: unknown,
    });
    const failed = run([salesDone, lost], { status: "failed" });
    expect(runSentence(failed)).toBe("The run has stopped: a message may or may not have arrived.");
    expect(uncertainDeliveries(failed)).toEqual([lost]);
    expect(failedSteps(failed)).toEqual([]);
    // Until the reason is read, neither is claimed.
    expect(runSentence(failed, true)).toBe("The run has ended.");
  });

  it("forgets the doubt about an earlier attempt once the step runs again", () => {
    expect(isUncertain(stepRun("notify", "deliver", { status: "queued", delivery: unknown }))).toBe(
      false,
    );
  });
});

describe("why a step ran or not", () => {
  it("names the branch a condition took, and what follows it", () => {
    const shown = waitingRun();
    expect(branchSentence(shown, dropFound)).toBe("Took the Yes branch: “Approve”.");
    const no = { ...dropFound, output: { summary: "", branch: "no" as const } };
    expect(branchSentence(shown, no)).toBe("Took the No branch, which has no step.");
    expect(branchSentence(shown, approvalWaiting)).toBeNull();
  });

  it("explains a skipped step by the answer, the failure or the rejection before it", () => {
    const no = { ...dropFound, output: { summary: "", branch: "no" as const } };
    const skipped = idleStep("approve", "approval", {
      status: "skipped",
      skip_reason: "branch_not_taken",
    });
    const shown = run([salesDone, revenueDone, no, skipped]);
    expect(skipSentence(shown, skipped)).toBe(
      "Did not run, because the answer of “Big drop” was No.",
    );
    const below = idleStep("notify", "deliver", {
      status: "skipped",
      skip_reason: "branch_not_taken",
    });
    expect(skipSentence(shown, below)).toMatch(/a condition before it went the other way/);
    expect(skipSentence(shown, { ...below, skip_reason: "earlier_step_failed" })).toMatch(
      /a step before it failed/,
    );
    expect(skipSentence(shown, { ...below, skip_reason: "earlier_step_cancelled" })).toMatch(
      /rejected or cancelled/,
    );
  });
});

describe("labels", () => {
  it("names versions, tests, each kind of trigger and one it does not know yet", () => {
    expect(versionLabel({ version: 3, is_test: false })).toBe("Version 3");
    expect(versionLabel({ version: null, is_test: true })).toBe("Test");
    expect(triggerLabel("manual")).toBe("Started by hand");
    expect(triggerLabel("schedule")).toBe("Started by a schedule");
    expect(triggerLabel("webhook")).toBe("Started by a webhook");
    expect(triggerLabel("dataset")).toBe("Started by an upload");
    expect(triggerLabel("new_kind")).toBe("Started by new kind");
  });
});

describe("why a queued step waits", () => {
  const revenue = idleStep("revenue", "compute", { status: "queued" });
  const about = (message: string, level: "info" | "warning" = "warning") =>
    runEvent(message, { step_id: "revenue", level });

  it("gives the reason without the name and the pause, which the page shows itself", () => {
    const events = [
      about("'Revenue': The first reason. Trying again in 12 seconds."),
      about("'Revenue': The service is away. Trying again in 78 seconds."),
      runEvent("'Sales' is done.", { step_id: "sales" }),
    ];
    expect(waitReason(revenue, events)).toEqual({
      level: "warning",
      message: "The service is away.",
    });
  });

  it("leaves every other wording as it is", () => {
    const busy = "'Revenue' waits until your other analysis has ended.";
    expect(waitReason(revenue, [about(busy, "info")])).toEqual({ level: "info", message: busy });
    expect(waitReason(revenue, [])).toBeNull();
  });
});

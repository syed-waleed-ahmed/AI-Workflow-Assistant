import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import type { WorkflowChanges } from "@/lib/api/endpoints";
import type { Workflow } from "@/lib/api/types";
import { draftOf, DraftSaver, type Draft } from "./draft-saver";

const workflow: Workflow = {
  id: "55555555-5555-4555-8555-555555555555",
  name: "Weekly check",
  description: "",
  revision: 4,
  published_version: null,
  has_unpublished_changes: true,
  created_at: "2026-12-30T10:00:00Z",
  updated_at: "2026-12-30T10:00:00Z",
  last_run: null,
  definition: { format: 1, steps: [] },
  problems: { errors: [], warnings: [] },
};
const start = draftOf(workflow);
const named = (name: string): Draft => ({ ...start, name });

/** An API that stores what it gets and counts revisions. */
function api() {
  let stored = workflow;
  return vi.fn(async ({ revision, ...changes }: WorkflowChanges) => {
    if (revision !== stored.revision) throw new ApiError(409, "conflict", "Saved elsewhere.");
    stored = { ...stored, ...changes, revision: revision + 1 };
    return stored;
  });
}

describe("DraftSaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits until typing pauses, then sends only what changed", async () => {
    const send = api();
    const saver = new DraftSaver(workflow, send);
    saver.change(named("Weekly checks"));
    await vi.advanceTimersByTimeAsync(600);
    saver.change(named("Weekly sales"));
    await vi.advanceTimersByTimeAsync(600);
    expect(send).not.toHaveBeenCalled();
    expect(saver.isDirty).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(send.mock.calls).toEqual([[{ revision: 4, name: "Weekly sales" }]]);
    expect(saver.getState()).toEqual({ kind: "saved" });
    expect(saver.isDirty).toBe(false);
  });

  it("sends one request at a time, each on top of the one before", async () => {
    const send = api();
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    const saver = new DraftSaver(workflow, async (changes) => {
      if (changes.revision === 4) await slow;
      return send(changes);
    });
    saver.change(named("One"));
    await vi.advanceTimersByTimeAsync(1000);
    saver.change(named("Two"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([changes]) => [changes.revision, changes.name])).toEqual([
      [4, "One"],
      [5, "Two"],
    ]);
    expect(saver.getState()).toEqual({ kind: "saved" });
  });

  it("saves at once before a run, and says which revision that is", async () => {
    const saver = new DraftSaver(workflow, api());
    saver.change(named("One"));
    await expect(saver.flush()).resolves.toBe(5);
    await expect(saver.flush()).resolves.toBe(5);
  });

  it("knows the revision it has saved, so that a newer one from elsewhere can be told apart", async () => {
    const saver = new DraftSaver(workflow, api());
    expect(saver.savedRevision).toBe(4);
    saver.change(named("One"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.savedRevision).toBe(5);
    saver.rebase({ ...workflow, name: "Theirs", revision: 9 }, "theirs");
    expect(saver.savedRevision).toBe(9);
    expect(saver.isDirty).toBe(false);
  });

  it("says what is saved, and tells its listeners when that changes", async () => {
    const saver = new DraftSaver(workflow, api());
    const steps = { format: 1 as const, steps: [] };
    const told = vi.fn();
    saver.subscribe(told);
    expect(saver.getStored().definition).toBe(workflow.definition);

    saver.change({ ...start, definition: steps });
    expect(saver.getStored().definition).toBe(workflow.definition);
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.getStored().definition).toBe(steps);

    // Taking over a newer version changes what is saved, while the state stays "saved".
    told.mockClear();
    const newest = { ...workflow, revision: 9 };
    saver.rebase(newest, "theirs");
    expect(saver.getStored().definition).toBe(newest.definition);
    expect(told).toHaveBeenCalled();
  });

  it("does not send an empty name, but everything else", async () => {
    const send = api();
    const saver = new DraftSaver(workflow, send);
    saver.change({ ...named(" "), description: "Every Monday" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(send.mock.calls).toEqual([[{ revision: 4, description: "Every Monday" }]]);
    expect(saver.getState()).toEqual({ kind: "saved" });
  });

  it("tries again after a lost connection, but not after a refusal", async () => {
    const send = api();
    send.mockRejectedValueOnce(new ApiError(0, "network", "No connection."));
    const saver = new DraftSaver(workflow, send);
    saver.change(named("One"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.getState()).toEqual({ kind: "failed", message: "No connection." });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saver.getState()).toEqual({ kind: "saved" });

    send.mockRejectedValueOnce(new ApiError(422, "validation_error", "Too long."));
    saver.change(named("Two"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(3);
    await expect(saver.flush()).resolves.toBe(6);
  });

  it("stops when the workflow was saved elsewhere, and goes on with the version chosen", async () => {
    const send = api();
    await send({ revision: 4, name: "Theirs" });
    const newest = { ...workflow, name: "Theirs", revision: 5 };
    const saver = new DraftSaver(workflow, send);
    saver.change(named("Ours"));
    await vi.advanceTimersByTimeAsync(1000);
    saver.change(named("Ours again"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saver.getState()).toEqual({ kind: "conflict" });
    expect(send).toHaveBeenCalledTimes(2);

    saver.rebase(newest, "ours");
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenLastCalledWith({ revision: 5, name: "Ours again" });

    const other = new DraftSaver(workflow, send);
    other.change(named("Ours"));
    other.rebase(newest, "theirs");
    expect(other.isDirty).toBe(false);
  });
});

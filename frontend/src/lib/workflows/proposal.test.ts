import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@/lib/api/types";
import { changesOf } from "./proposal";

const sales: WorkflowStep = {
  id: "sales",
  name: "Sales",
  type: "get_data",
  needs: [],
  config: { source: "newest_dataset", name: "sales" },
};
const total: WorkflowStep = {
  id: "total",
  name: "Total",
  type: "compute",
  needs: [{ step: "sales" }],
  config: { input: "sales", tool: "aggregate", args: { metrics: [] } },
};
const ask: WorkflowStep = {
  id: "ask",
  name: "Ask me",
  type: "approval",
  needs: [{ step: "total" }],
  config: { message: "Send it?" },
};

const said = (proposal: WorkflowStep[], draft: WorkflowStep[]) =>
  changesOf(proposal, draft).map(({ kind, step, parts }) => [kind, step.id, ...parts]);

describe("changesOf", () => {
  it("finds nothing when the draft has the steps of the proposal, whatever the API filled in", () => {
    const stored = { ...ask, config: { message: "Send it?", connection_id: null } } as WorkflowStep;
    expect(changesOf([sales, total, stored], [sales, total, ask])).toEqual([]);
  });

  it("names the steps a proposal adds, in its order, then those of the draft it leaves out", () => {
    expect(said([sales, total], [sales, ask])).toEqual([
      ["new", "total"],
      ["removed", "ask"],
    ]);
    expect(said([sales, total, ask], [])).toEqual([
      ["new", "sales"],
      ["new", "total"],
      ["new", "ask"],
    ]);
  });

  it("says which parts of a step are different", () => {
    const renamed = { ...total, name: "Revenue in all" };
    const moved = { ...ask, needs: [{ step: "sales" }] };
    const reworded = { ...ask, config: { message: "Go on?" } } as WorkflowStep;
    const all = { ...ask, name: "Check", needs: [], config: { message: "Go on?" } } as WorkflowStep;
    const draft = [sales, total, ask];
    expect(said([sales, renamed, ask], draft)).toEqual([["changed", "total", "its name"]]);
    expect(said([sales, total, moved], draft)).toEqual([["changed", "ask", "what it runs after"]]);
    expect(said([sales, total, reworded], draft)).toEqual([["changed", "ask", "its settings"]]);
    expect(said([sales, total, all], draft)).toEqual([
      ["changed", "ask", "its name", "what it runs after", "its settings"],
    ]);
  });

  it("shows a removed step as the draft has it", () => {
    const [change] = changesOf([sales], [sales, { ...total, name: "Total of the month" }]);
    expect(change).toMatchObject({ kind: "removed", step: { name: "Total of the month" } });
  });
});

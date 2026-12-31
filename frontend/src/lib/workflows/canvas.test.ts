import { describe, expect, it } from "vitest";
import type { StepType, WorkflowStep } from "@/lib/api/types";
import { layoutSteps, needFor, NODE_HEIGHT, NODE_WIDTH } from "./canvas";
import { connect, insertAfter } from "./graph";
import { newStep } from "./steps";

/** Adds steps one after another, each behind the one before. */
function chain(...types: StepType[]): WorkflowStep[] {
  return types.reduce<WorkflowStep[]>((steps, type) => {
    const after = steps.at(-1);
    return insertAfter(steps, newStep(type, steps, after), after);
  }, []);
}

/** Data, a condition on it, and one message for each of its answers. */
function branched(): WorkflowStep[] {
  const steps = chain("get_data", "condition");
  const condition = steps[1]!;
  const yes = newStep("deliver", steps, condition, "yes");
  const withYes = insertAfter(steps, yes, condition);
  const no = newStep("approval", withYes, condition, "no");
  return insertAfter(withYes, no, condition);
}

const at = (model: ReturnType<typeof layoutSteps>, id: string) => {
  const node = model.nodes.find((item) => item.id === id);
  if (!node) throw new Error(`No box for ${id}`);
  return node;
};

describe("layoutSteps", () => {
  it("draws nothing for a workflow without steps", () => {
    expect(layoutSteps([])).toEqual({ nodes: [], edges: [] });
  });

  it("puts a chain in one column, each step under the one it waits for", () => {
    const steps = chain("get_data", "compute", "deliver");
    const model = layoutSteps(steps);

    expect(model.nodes.map((node) => [node.id, node.number])).toEqual([
      ["data", 1],
      ["result", 2],
      ["message", 3],
    ]);
    expect(new Set(model.nodes.map((node) => node.x)).size).toBe(1);
    const tops = model.nodes.map((node) => node.y);
    expect(tops[1]! - tops[0]!).toBeGreaterThan(NODE_HEIGHT);
    expect(tops[2]! - tops[1]!).toBe(tops[1]! - tops[0]!);
    expect(model.edges).toEqual([
      { id: "data->result", source: "data", target: "result", branch: null },
      { id: "result->message", source: "result", target: "message", branch: null },
    ]);
  });

  it("puts the two answers of a condition side by side and names them", () => {
    const model = layoutSteps(branched());
    const [yes, no] = [at(model, "message"), at(model, "approval")];

    expect(yes.y).toBe(no.y);
    // "Yes" stands on the left although the step for "no" comes first in the list.
    expect(no.x - yes.x).toBeGreaterThan(NODE_WIDTH);
    expect(yes.y).toBeGreaterThan(at(model, "check").y);
    expect(model.edges.filter((edge) => edge.source === "check")).toEqual([
      { id: "check->approval", source: "check", target: "approval", branch: "no" },
      { id: "check->message", source: "check", target: "message", branch: "yes" },
    ]);
  });

  it("draws a step that waits for two others under both", () => {
    const steps = [
      ...chain("get_data"),
      newStep("get_data", chain("get_data"), undefined),
    ] as WorkflowStep[];
    const second = steps[1]!;
    const join = newStep("deliver", steps, steps[0]);
    const joined = connect([...steps, join], join.id, { step: second.id, branch: null });

    const model = layoutSteps(joined);

    expect(at(model, steps[0]!.id).y).toBe(at(model, second.id).y);
    expect(at(model, join.id).y).toBeGreaterThan(at(model, second.id).y);
    expect(model.edges.map((edge) => edge.target)).toEqual([join.id, join.id]);
  });

  it("gives the same places for the same steps", () => {
    expect(layoutSteps(branched())).toEqual(layoutSteps(branched()));
  });

  it("leaves out a way to a step that is gone, and still places steps in a circle", () => {
    const steps = chain("get_data", "compute");
    const first = { ...steps[0]!, needs: [{ step: "result", branch: null }] } as WorkflowStep;
    const lost = {
      ...steps[1]!,
      needs: [...(steps[1]!.needs ?? []), { step: "gone", branch: null }],
    };

    const model = layoutSteps([first, lost as WorkflowStep]);

    expect(model.nodes).toHaveLength(2);
    expect(model.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(
      true,
    );
    expect(model.edges.map((edge) => edge.id).sort()).toEqual(["data->result", "result->data"]);
  });
});

describe("needFor", () => {
  const steps = branched();

  it("lets a step wait for an earlier one", () => {
    expect(needFor(steps, "data", null, "message")).toEqual({ step: "data", branch: null });
  });

  it("asks a condition for the answer that the way belongs to", () => {
    expect(needFor(steps, "check", "no", "message")).toEqual({ step: "check", branch: "no" });
    expect(needFor(steps, "check", null, "message")).toBeNull();
    expect(needFor(steps, "check", "maybe", "message")).toBeNull();
  });

  it("refuses a way to itself, a circle, and steps that are not there", () => {
    expect(needFor(steps, "data", null, "data")).toBeNull();
    expect(needFor(steps, "message", null, "data")).toBeNull();
    expect(needFor(steps, "message", null, "check")).toBeNull();
    expect(needFor(steps, "gone", null, "data")).toBeNull();
    expect(needFor(steps, "data", null, "gone")).toBeNull();
    expect(needFor(steps, null, null, "data")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import type { StepType, WorkflowStep } from "@/lib/api/types";
import { definition } from "@/test/workflow-fixtures";
import {
  END_AT,
  layoutSteps,
  needFor,
  NODE_HEIGHT,
  NODE_WIDTH,
  pathThrough,
  type CanvasModel,
} from "./canvas";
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

/**
 * Data, a condition, an approval for "yes", and a last step that follows the approval and "no": the
 * way for "no" skips the row of the approval.
 */
function joined(): WorkflowStep[] {
  const steps = chain("get_data", "condition", "approval");
  const last = newStep("compute", steps, steps[2]);
  return connect(insertAfter(steps, last, steps[2]), last.id, { step: "check", branch: "no" });
}

/** The lines that run through a step other than the two they connect, as "line: step". */
function throughSteps(model: CanvasModel): string[] {
  return model.edges.flatMap((edge) =>
    edge.points.slice(1).flatMap((to, index) => {
      const from = edge.points[index]!;
      const [left, right] = [Math.min(from.x, to.x), Math.max(from.x, to.x)];
      const [top, bottom] = [Math.min(from.y, to.y), Math.max(from.y, to.y)];
      return model.nodes
        .filter((node) => node.id !== edge.source && node.id !== edge.target)
        .filter(
          (node) =>
            right > node.x &&
            left < node.x + NODE_WIDTH &&
            bottom > node.y &&
            top < node.y + NODE_HEIGHT,
        )
        .map((node) => `${edge.id}: ${node.id}`);
    }),
  );
}

const lineOf = (model: CanvasModel, id: string) => {
  const edge = model.edges.find((item) => item.id === id);
  if (!edge) throw new Error(`No line ${id}`);
  return edge;
};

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
    expect(model.edges).toMatchObject([
      { id: "data->result", source: "data", target: "result", branch: null },
      { id: "result->message", source: "result", target: "message", branch: null },
    ]);
    // Straight down, from the middle of one step to the middle of the next.
    const first = at(model, "data");
    expect(lineOf(model, "data->result").points).toEqual([
      { x: first.x + NODE_WIDTH / 2, y: first.y + NODE_HEIGHT },
      { x: first.x + NODE_WIDTH / 2, y: at(model, "result").y },
    ]);
  });

  it("puts the two answers of a condition side by side and names them", () => {
    const model = layoutSteps(branched());
    const [yes, no] = [at(model, "message"), at(model, "approval")];

    expect(yes.y).toBe(no.y);
    // "Yes" stands on the left although the step for "no" comes first in the list.
    expect(no.x - yes.x).toBeGreaterThan(NODE_WIDTH);
    expect(yes.y).toBeGreaterThan(at(model, "check").y);
    expect(model.edges.filter((edge) => edge.source === "check")).toMatchObject([
      { id: "check->approval", source: "check", target: "approval", branch: "no" },
      { id: "check->message", source: "check", target: "message", branch: "yes" },
    ]);
    // Each line starts at the end of its answer and turns once, in the gap between the rows.
    const check = at(model, "check");
    expect(check.yesSide).toBe("left");
    const toYes = lineOf(model, "check->message").points;
    expect(toYes[0]).toEqual({
      x: check.x + Math.round(NODE_WIDTH * END_AT.left),
      y: check.y + NODE_HEIGHT,
    });
    expect(toYes).toHaveLength(4);
    expect(toYes[1]!.y).toBe(toYes[2]!.y);
    expect(toYes[1]!.y).toBeGreaterThan(check.y + NODE_HEIGHT);
    expect(toYes[1]!.y).toBeLessThan(yes.y);
    expect(toYes.at(-1)).toEqual({ x: yes.x + NODE_WIDTH / 2, y: yes.y });
    expect(throughSteps(model)).toEqual([]);
  });

  it("leads a line that skips a row of steps beside them, and never through one", () => {
    const model = layoutSteps(joined());
    const skipping = lineOf(model, "check->result");
    const approval = at(model, "approval");

    expect(at(model, "result").y).toBeGreaterThan(approval.y);
    expect(throughSteps(model)).toEqual([]);
    // Every part of every line runs straight down or straight across.
    for (const edge of model.edges) {
      edge.points.slice(1).forEach((to, index) => {
        const from = edge.points[index]!;
        expect(from.x === to.x || from.y === to.y).toBe(true);
      });
    }
    // The end of each answer is on the side that its line leaves to, so the two do not cross.
    const [yesStart, noStart] = [lineOf(model, "check->approval").points[0]!, skipping.points[0]!];
    const column = (points: readonly { x: number }[]) => (points[2] ?? points.at(-1)!).x;
    expect(Math.sign(noStart.x - yesStart.x)).toBe(
      Math.sign(column(skipping.points) - column(lineOf(model, "check->approval").points)),
    );
    expect(at(model, "check").yesSide).toBe(noStart.x < yesStart.x ? "right" : "left");
  });

  it("draws no line through a step in the workflow of the examples", () => {
    expect(throughSteps(layoutSteps(definition.steps ?? []))).toEqual([]);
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

describe("pathThrough", () => {
  it("draws a straight line between two points", () => {
    expect(
      pathThrough([
        { x: 10, y: 0 },
        { x: 10, y: 80 },
      ]),
    ).toBe("M 10 0 L 10 80");
  });

  it("rounds every corner, by no more than half of the shorter part beside it", () => {
    const path = pathThrough(
      [
        { x: 0, y: 0 },
        { x: 0, y: 20 },
        { x: 100, y: 20 },
        { x: 100, y: 24 },
      ],
      6,
    );

    expect(path).toBe("M 0 0 L 0 14 Q 0 20 6 20 L 94 20 Q 100 20 100 22 L 100 24");
  });

  it("draws nothing without points", () => {
    expect(pathThrough([])).toBe("");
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

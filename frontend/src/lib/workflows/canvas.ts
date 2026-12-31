import { Graph, layout } from "@dagrejs/dagre";
import type { StepNeed, WorkflowStep } from "@/lib/api/types";
import { canFollow, inOrder, needsOf } from "./graph";

/** Every step is drawn at one size, so its place can be computed before anything is on screen. */
export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 64;

export type Branch = "yes" | "no";
export type Side = "left" | "right";

export interface Point {
  x: number;
  y: number;
}

/** How far along its lower border a condition has the ends for its two answers. */
export const END_AT: Record<Side, number> = { left: 0.3, right: 0.7 };

export interface CanvasNode {
  id: string;
  step: WorkflowStep;
  /** Its number in the order in which the steps run, as the list shows it. */
  number: number;
  /** The top left corner. */
  x: number;
  y: number;
  /**
   * For a condition: the side of its end for "yes". The other answer has the other side. "Yes" is
   * on the left unless the way for "no" leads further left, so that the two never cross.
   */
  yesSide: Side;
}

export interface CanvasEdge {
  id: string;
  /** The step that has to end first. */
  source: string;
  target: string;
  /** The answer of a condition that this way belongs to. */
  branch: Branch | null;
  /**
   * The corners of the line, from the lower border of the first step to the upper border of the
   * second. It runs straight down and straight across, and beside the steps it passes on its way.
   */
  points: Point[];
}

export interface CanvasModel {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export const edgeId = (source: string, target: string) => `${source}->${target}`;

const isBranch = (value: unknown): value is Branch => value === "yes" || value === "no";

/**
 * The corners of a line from `start` down to `end`. `passes` are the places where it goes through
 * the rows of steps in between: it changes its column in the gap above each of them.
 */
function corners(start: Point, end: Point, passes: readonly Point[]): Point[] {
  // Upwards: steps that wait for each other in a circle, which the API names as a problem.
  if (end.y <= start.y) return [start, end];
  const points = [start];
  let x = start.x;
  let below = start.y;
  const turnTo = (column: number, top: number) => {
    if (column === x) return;
    const gap = Math.round((below + top) / 2);
    points.push({ x, y: gap }, { x: column, y: gap });
    x = column;
  };
  for (const pass of passes) {
    turnTo(pass.x, pass.y - NODE_HEIGHT / 2);
    below = pass.y + NODE_HEIGHT / 2;
  }
  turnTo(end.x, end.y);
  points.push(end);
  return points;
}

/** The path of a line through its corners, each of them rounded. */
export function pathThrough(points: readonly Point[], radius = 6): string {
  const [first, ...rest] = points;
  if (!first) return "";
  const toward = (from: Point, to: Point, most: number): Point => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const part = length === 0 ? 0 : Math.min(most, length / 2) / length;
    return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
  };
  let path = `M ${first.x} ${first.y}`;
  rest.forEach((corner, index) => {
    const next = rest[index + 1];
    if (!next) {
      path += ` L ${corner.x} ${corner.y}`;
      return;
    }
    const before = toward(corner, index === 0 ? first : rest[index - 1]!, radius);
    const after = toward(corner, next, radius);
    path += ` L ${before.x} ${before.y} Q ${corner.x} ${corner.y} ${after.x} ${after.y}`;
  });
  return path;
}

/**
 * The steps as boxes with ways between them, laid out from top to bottom: a step stands under
 * every step it waits for, and steps that wait for the same one stand side by side. A way that
 * skips a row of steps runs beside them, not through them. The same steps always land in the same
 * places.
 */
export function layoutSteps(steps: readonly WorkflowStep[]): CanvasModel {
  const ordered = inOrder(steps);
  const known = new Set(ordered.map((step) => step.id));
  const ways = ordered.flatMap((step) =>
    needsOf(step)
      // A step that waits for one that is gone, or for itself, is a problem the API names.
      .filter((need) => known.has(need.step) && need.step !== step.id)
      .map((need) => ({
        id: edgeId(need.step, step.id),
        source: need.step,
        target: step.id,
        branch: isBranch(need.branch) ? need.branch : null,
      })),
  );

  const graph = new Graph();
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: 56, marginx: 24, marginy: 24 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const step of ordered) graph.setNode(step.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const way of ways) graph.setEdge(way.source, way.target);
  // "Yes" stands on the left where the steps of both answers stand side by side, whichever of the
  // two got its step first.
  const constraints = ways
    .filter((way) => way.branch === "yes")
    .flatMap((yes) =>
      ways
        .filter((no) => no.source === yes.source && no.branch === "no" && no.target !== yes.target)
        .map((no) => ({ left: yes.target, right: no.target })),
    );
  layout(graph, { constraints });

  const corner = new Map(
    ordered.map((step) => {
      const placed = graph.node(step.id);
      return [
        step.id,
        { x: Math.round(placed.x - NODE_WIDTH / 2), y: Math.round(placed.y - NODE_HEIGHT / 2) },
      ];
    }),
  );
  const rows = [...new Set([...corner.values()].map((place) => place.y + NODE_HEIGHT / 2))];
  const top = (id: string): Point => {
    const place = corner.get(id)!;
    return { x: place.x + NODE_WIDTH / 2, y: place.y };
  };
  // A way past a row of steps got a place of its own in that row, beside the steps.
  const passes = new Map(
    ways.map((way) => {
      const route: Point[] = graph.edge(way.source, way.target)?.points ?? [];
      const inRows = route
        .slice(1, -1)
        .filter((point) => rows.some((row) => Math.abs(point.y - row) < 1))
        .map((point) => ({ x: Math.round(point.x), y: Math.round(point.y) }));
      return [way.id, inRows];
    }),
  );
  // The column that a way takes when it leaves its first step.
  const firstColumn = (way: (typeof ways)[number]) =>
    passes.get(way.id)?.[0]?.x ?? top(way.target).x;
  const lean = (source: string, branch: Branch): number | null => {
    const columns = ways
      .filter((way) => way.source === source && way.branch === branch)
      .map(firstColumn);
    if (columns.length === 0) return null;
    return columns.reduce((sum, column) => sum + column, 0) / columns.length;
  };
  const yesSide = new Map(
    ordered.map((step): [string, Side] => {
      const [yes, no] = [lean(step.id, "yes"), lean(step.id, "no")];
      return [step.id, yes !== null && no !== null && no < yes ? "right" : "left"];
    }),
  );
  const bottom = (id: string, branch: Branch | null): Point => {
    const place = corner.get(id)!;
    const yes = yesSide.get(id)!;
    const side = branch === "yes" ? yes : yes === "left" ? "right" : "left";
    const along = branch === null ? 0.5 : END_AT[side];
    return { x: place.x + Math.round(NODE_WIDTH * along), y: place.y + NODE_HEIGHT };
  };

  const nodes = ordered.map((step, index) => ({
    id: step.id,
    step,
    number: index + 1,
    ...corner.get(step.id)!,
    yesSide: yesSide.get(step.id)!,
  }));
  const edges = ways.map((way) => ({
    ...way,
    points: corners(bottom(way.source, way.branch), top(way.target), passes.get(way.id) ?? []),
  }));
  return { nodes, edges };
}

/**
 * What `target` would wait for if a way were drawn to it from `source`, or null when that way
 * cannot be: to itself, in a circle, from a condition without saying which answer, or between
 * steps that are not there. `handle` is the end of the source that the way starts at.
 */
export function needFor(
  steps: readonly WorkflowStep[],
  source: string | null,
  handle: string | null | undefined,
  target: string | null,
): StepNeed | null {
  if (!source || !target) return null;
  const from = steps.find((step) => step.id === source);
  if (!from || !steps.some((step) => step.id === target)) return null;
  if (!canFollow(steps, target, source)) return null;
  if (from.type === "condition") return isBranch(handle) ? { step: source, branch: handle } : null;
  return { step: source, branch: null };
}

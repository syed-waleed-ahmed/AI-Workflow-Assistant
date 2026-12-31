import { Graph, layout } from "@dagrejs/dagre";
import type { StepNeed, WorkflowStep } from "@/lib/api/types";
import { canFollow, inOrder, needsOf } from "./graph";

/** Every step is drawn at one size, so its place can be computed before anything is on screen. */
export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 64;

export type Branch = "yes" | "no";

export interface CanvasNode {
  id: string;
  step: WorkflowStep;
  /** Its number in the order in which the steps run, as the list shows it. */
  number: number;
  /** The top left corner. */
  x: number;
  y: number;
}

export interface CanvasEdge {
  id: string;
  /** The step that has to end first. */
  source: string;
  target: string;
  /** The answer of a condition that this way belongs to. */
  branch: Branch | null;
}

export interface CanvasModel {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export const edgeId = (source: string, target: string) => `${source}->${target}`;

const isBranch = (value: unknown): value is Branch => value === "yes" || value === "no";

/**
 * The steps as boxes with ways between them, laid out from top to bottom: a step stands under
 * every step it waits for, and steps that wait for the same one stand side by side. The same steps
 * always land in the same places.
 */
export function layoutSteps(steps: readonly WorkflowStep[]): CanvasModel {
  const ordered = inOrder(steps);
  const known = new Set(ordered.map((step) => step.id));
  const edges: CanvasEdge[] = ordered.flatMap((step) =>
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
  for (const edge of edges) graph.setEdge(edge.source, edge.target);
  // "Yes" stands on the left, where a condition has the end for it, whichever of the two answers
  // got its step first.
  const constraints = edges
    .filter((edge) => edge.branch === "yes")
    .flatMap((yes) =>
      edges
        .filter((no) => no.source === yes.source && no.branch === "no" && no.target !== yes.target)
        .map((no) => ({ left: yes.target, right: no.target })),
    );
  layout(graph, { constraints });

  const nodes = ordered.map((step, index) => {
    const placed = graph.node(step.id);
    return {
      id: step.id,
      step,
      number: index + 1,
      x: Math.round(placed.x - NODE_WIDTH / 2),
      y: Math.round(placed.y - NODE_HEIGHT / 2),
    };
  });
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

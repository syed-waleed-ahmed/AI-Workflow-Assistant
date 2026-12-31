"use client";

import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import { Unlink } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { StepNeed, WorkflowStep } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import { layoutSteps, needFor, NODE_HEIGHT, NODE_WIDTH } from "@/lib/workflows/canvas";
import { STEP_INFO } from "@/lib/workflows/steps";

interface StepData extends Record<string, unknown> {
  step: WorkflowStep;
  number: number;
  badge: ReactNode;
  /** Whether lines can be drawn from and to this step. */
  editable: boolean;
  /** Whether the step is drawn as one that was left out. */
  faded: boolean;
}

type StepNode = Node<StepData, "step">;

/** The colours of the app, in both themes, for what the canvas draws itself. */
const COLOURS = {
  "--xy-background-color": "var(--surface)",
  "--xy-background-pattern-color": "var(--border)",
  "--xy-edge-stroke": "var(--chart-axis)",
  "--xy-edge-stroke-selected": "var(--primary)",
  "--xy-connectionline-stroke": "var(--primary)",
  "--xy-handle-background-color": "var(--card)",
  "--xy-handle-border-color": "var(--muted-foreground)",
  "--xy-edge-label-color": "var(--foreground)",
  "--xy-edge-label-background-color": "var(--surface)",
  "--xy-controls-button-background-color": "var(--card)",
  "--xy-controls-button-background-color-hover": "var(--muted)",
  "--xy-controls-button-color": "var(--foreground)",
  "--xy-controls-button-color-hover": "var(--foreground)",
  "--xy-controls-button-border-color": "var(--border)",
  "--xy-attribution-background-color": "transparent",
} as CSSProperties;

const END = "!size-3 !border-2";

/** One step: its number and kind, what there is to say about it, and its name. */
function StepBox({ data, selected }: NodeProps<StepNode>) {
  const { step, number, badge, editable, faded } = data;
  const hidden = editable ? undefined : "!opacity-0";
  return (
    <div
      data-step={step.id}
      className={cn(
        "flex h-full w-full flex-col justify-center gap-0.5 rounded-md border bg-card px-3 text-left",
        selected ? "border-primary ring-2 ring-ring/40" : "border-border",
        faded && "border-dashed",
      )}
    >
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={editable}
        className={cn(END, hidden)}
      />
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-xs leading-5 text-muted-foreground">
          <span className="tabular">{number}.</span> {STEP_INFO[step.type].label}
        </span>
        {badge}
      </span>
      <span
        className={cn("truncate text-sm leading-5 font-medium", faded && "text-muted-foreground")}
        title={step.name}
      >
        {step.name}
      </span>
      {step.type === "condition" ? (
        (["yes", "no"] as const).map((branch) => (
          <Handle
            key={branch}
            id={branch}
            type="source"
            position={Position.Bottom}
            isConnectable={editable}
            title={editable ? `Drag to the step that runs when the answer is ${branch}` : undefined}
            className={cn(END, hidden)}
            style={{ left: branch === "yes" ? "30%" : "70%" }}
          />
        ))
      ) : (
        <Handle
          type="source"
          position={Position.Bottom}
          isConnectable={editable}
          title={editable ? "Drag to the step that runs after this one" : undefined}
          className={cn(END, hidden)}
        />
      )}
    </div>
  );
}

const NODE_TYPES = { step: StepBox };
const FIT = { padding: 0.16, maxZoom: 1 } as const;
const MEASURED = { width: NODE_WIDTH, height: NODE_HEIGHT } as const;
const NOT_TAKEN = { strokeDasharray: "5 5" } as const;
const SETTINGS_HINT =
  "Press Enter or Space to show the settings of a step. The list of steps does the same without a picture.";

export interface WorkflowCanvasProps {
  /** What the picture is of, for those who cannot see it: "Steps of Weekly report". */
  label: string;
  steps: readonly WorkflowStep[];
  selected: string | null;
  onSelect: (id: string) => void;
  /** What stands beside the kind of a step: its problems, or how it went in a run. */
  badge?: (step: WorkflowStep) => ReactNode;
  /** The number of each step, where the page lists the steps in an order of its own. */
  numbers?: ReadonlyMap<string, number>;
  /** The steps that were left out. They and the lines to them are drawn dashed. */
  faded?: ReadonlySet<string>;
  /** What choosing a step does, for those who hear the picture. Showing its settings, if not given. */
  stepHint?: string;
  /** With both, lines can be drawn and removed. Without them the canvas only shows the steps. */
  onConnect?: (target: string, need: StepNeed) => void;
  onDisconnect?: (target: string, source: string) => void;
  /** Controls that belong to the canvas, shown in its top left corner. */
  children?: ReactNode;
  className?: string;
}

/**
 * The steps of a workflow as boxes with lines between them, laid out by themselves. A line means
 * "runs after". The list of steps shows the same workflow and stays the way to edit it by keyboard.
 */
export function WorkflowCanvas({
  label,
  steps,
  selected,
  onSelect,
  badge,
  numbers,
  faded,
  stepHint = SETTINGS_HINT,
  onConnect,
  onDisconnect,
  children,
  className,
}: WorkflowCanvasProps) {
  const editable = onConnect !== undefined && onDisconnect !== undefined;
  const model = useMemo(() => layoutSteps(steps), [steps]);
  const [picked, setPicked] = useState<string | null>(null);
  const flow = useRef<ReactFlowInstance<StepNode, Edge> | null>(null);

  const nodes = useMemo<StepNode[]>(
    () =>
      model.nodes.map((node) => {
        const number = numbers?.get(node.id) ?? node.number;
        return {
          id: node.id,
          type: "step",
          position: { x: node.x, y: node.y },
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          // The size is fixed, so there is nothing to wait for before the lines can be drawn.
          measured: MEASURED,
          selected: node.id === selected,
          draggable: false,
          deletable: false,
          connectable: editable,
          ariaLabel: `Step ${number}: ${node.step.name}, ${STEP_INFO[node.step.type].label}`,
          data: {
            step: node.step,
            number,
            badge: badge?.(node.step),
            editable,
            faded: faded?.has(node.id) ?? false,
          },
        };
      }),
    [model, selected, badge, numbers, faded, editable],
  );

  const edges = useMemo<Edge[]>(
    () =>
      model.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.branch,
        type: "smoothstep",
        label: edge.branch ?? undefined,
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        style: faded?.has(edge.target) ? NOT_TAKEN : undefined,
        selected: edge.id === picked,
        selectable: editable,
        focusable: editable,
        deletable: editable,
      })),
    [model, picked, faded, editable],
  );

  const line = model.edges.find((edge) => edge.id === picked) ?? null;
  const nameOf = (id: string) => steps.find((step) => step.id === id)?.name ?? id;

  // A step more or less changes the size of the picture, so it is fitted into the frame again.
  const count = model.nodes.length;
  useEffect(() => {
    void flow.current?.fitView(FIT);
  }, [count]);

  return (
    <div
      role="region"
      aria-label={label}
      className={cn(
        "h-full min-h-64 w-full overflow-hidden rounded-lg border border-border",
        className,
      )}
    >
      <ReactFlow<StepNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        style={COLOURS}
        onInit={(instance) => {
          flow.current = instance;
        }}
        fitView
        fitViewOptions={FIT}
        minZoom={0.3}
        maxZoom={1.5}
        // The wheel scrolls the page. The buttons, a pinch or Ctrl with the wheel zoom.
        zoomOnScroll={false}
        preventScrolling={false}
        nodesDraggable={false}
        nodesConnectable={editable}
        edgesReconnectable={false}
        deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
        onNodesChange={(changes) => {
          for (const change of changes.getByType("select")) {
            if (change.selected) onSelect(change.id);
          }
        }}
        onEdgesChange={(changes) => {
          for (const change of changes.getByType("select")) {
            setPicked((current) => {
              if (change.selected) return change.id;
              return current === change.id ? null : current;
            });
          }
        }}
        isValidConnection={(connection) =>
          needFor(steps, connection.source, connection.sourceHandle, connection.target) !== null
        }
        onConnect={(connection) => {
          const need = needFor(
            steps,
            connection.source,
            connection.sourceHandle,
            connection.target,
          );
          if (need) onConnect?.(connection.target, need);
        }}
        onEdgesDelete={(gone) => {
          for (const edge of gone) onDisconnect?.(edge.target, edge.source);
          setPicked(null);
        }}
        ariaLabelConfig={{
          "node.a11yDescription.default": stepHint,
          "node.a11yDescription.keyboardDisabled": stepHint,
          "edge.a11yDescription.default": editable
            ? "Press Enter or Space to choose this line, then Delete to remove it."
            : "A line from a step to one that runs after it.",
        }}
      >
        <Background gap={24} />
        <Controls showInteractive={false} position="bottom-right" />
        {children ? <Panel position="top-left">{children}</Panel> : null}
        {editable && line ? (
          <Panel position="top-right">
            <Button
              variant="outline"
              size="sm"
              className="bg-card"
              onClick={() => {
                onDisconnect?.(line.target, line.source);
                setPicked(null);
              }}
            >
              <Unlink aria-hidden="true" />
              <span className="max-w-64 truncate">
                Remove the line from “{nameOf(line.source)}” to “{nameOf(line.target)}”
              </span>
            </Button>
          </Panel>
        ) : null}
      </ReactFlow>
    </div>
  );
}

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Badge } from "@/components/ui/badge";
import type { StepType, WorkflowStep } from "@/lib/api/types";
import { insertAfter } from "@/lib/workflows/graph";
import { newStep } from "@/lib/workflows/steps";
import { WorkflowCanvas } from "./workflow-canvas";

function chain(...types: StepType[]): WorkflowStep[] {
  return types.reduce<WorkflowStep[]>((steps, type) => {
    const after = steps.at(-1);
    return insertAfter(steps, newStep(type, steps, after), after);
  }, []);
}

const STEPS = chain("get_data", "condition", "deliver");

describe("WorkflowCanvas", () => {
  it("draws a box for each step with its number, its kind and its name", () => {
    render(
      <WorkflowCanvas
        label="Steps of Weekly report"
        steps={STEPS}
        selected={null}
        onSelect={vi.fn()}
      />,
    );

    const canvas = screen.getByRole("region", { name: "Steps of Weekly report" });
    const boxes = STEPS.map((step, index) =>
      within(canvas).getByRole("group", { name: new RegExp(`^Step ${index + 1}: ${step.name}`) }),
    );
    expect(boxes).toHaveLength(3);
    expect(boxes[1]).toHaveTextContent("2. Condition");
    expect(boxes[1]).toHaveTextContent(STEPS[1]!.name);
  });

  it("shows what the page has to say about a step beside its kind", () => {
    render(
      <WorkflowCanvas
        label="Steps"
        steps={STEPS}
        selected={null}
        onSelect={vi.fn()}
        badge={(step) => (step.type === "deliver" ? <Badge tone="danger">2 problems</Badge> : null)}
      />,
    );

    expect(screen.getByRole("group", { name: /^Step 3/ })).toHaveTextContent("2 problems");
    expect(screen.getByRole("group", { name: /^Step 1/ })).not.toHaveTextContent("problems");
  });

  it("marks the step that is shown, and tells the page when another one is chosen", () => {
    const onSelect = vi.fn();
    render(
      <WorkflowCanvas label="Steps" steps={STEPS} selected={STEPS[0]!.id} onSelect={onSelect} />,
    );

    const first = screen.getByRole("group", { name: /^Step 1/ });
    expect(first.className).toContain("selected");

    // Only the click: a press of the mouse button also starts panning, which needs a real window.
    fireEvent.click(screen.getByRole("group", { name: /^Step 3/ }));

    expect(onSelect).toHaveBeenCalledWith(STEPS[2]!.id);
  });

  it("chooses a step from the keyboard", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<WorkflowCanvas label="Steps" steps={STEPS} selected={null} onSelect={onSelect} />);

    screen.getByRole("group", { name: /^Step 2/ }).focus();
    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalledWith(STEPS[1]!.id);
  });
});

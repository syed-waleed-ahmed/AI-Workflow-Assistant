import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { StepOutput, WorkflowStep } from "@/lib/api/types";
import { problem, serveBuilder, showStep } from "@/test/builder";
import { definition, revenueDone, salesDone } from "@/test/workflow-fixtures";

const steps = definition.steps ?? [];

/** What the steps before the condition returned in the last run. */
const outputs = {
  sales: salesDone.output,
  revenue: revenueDone.output,
} as Record<string, StepOutput>;

const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

const decides = () => screen.getByRole("combobox", { name: "What decides" });

beforeEach(() => {
  serveBuilder();
});

describe("a condition", () => {
  it("compares a value of an earlier step with what is typed", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "big_drop");

    expect(optionsOf(decides())).toEqual([
      "A value of an earlier step",
      "Every figure of an analysis is checked",
    ]);
    expect(decides()).toHaveAccessibleDescription(
      "The steps after this one follow either its yes or its no. Which one, each of them says under “Runs after”.",
    );
    expect(screen.getByRole("textbox", { name: "Value" })).toHaveValue(
      "revenue.table[last].change_pct",
    );
    const comparison = screen.getByRole("combobox", { name: "The answer is yes when it" });
    expect(comparison).toHaveValue("lt");
    expect(optionsOf(comparison)).toEqual([
      "is equal to",
      "is different from",
      "is greater than",
      "is greater than or equal to",
      "is less than",
      "is less than or equal to",
      "is empty",
    ]);

    // "Less" and "greater" compare numbers, so what is typed is stored as one.
    const constant = screen.getByRole("textbox", { name: "Compare with" });
    expect(constant).toHaveValue("-10");
    await user.clear(constant);
    await user.type(constant, "-2.50");
    expect(view.config()).toMatchObject({ operator: "lt", value: -2.5 });
    // The field keeps what was typed, although "-2." and "-2.50" are stored as -2 and -2.5.
    expect(constant).toHaveValue("-2.50");
    expect(view.fields.at(-1)).toBe("config.value");

    // "Equal" compares it as it is written.
    await user.selectOptions(comparison, "is equal to");
    expect(view.config()).toMatchObject({ operator: "eq", value: "-2.50" });

    await user.selectOptions(comparison, "is empty");
    expect(view.config()).toMatchObject({ operator: "is_empty", value: null });
    expect(screen.queryByRole("textbox", { name: "Compare with" })).not.toBeInTheDocument();
  });

  it("takes its value from the list of what earlier steps offer, and says it in words", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "big_drop", { outputs });

    const value = screen.getByRole("textbox", { name: "Value" });
    // A path that no step is known to offer stays as it is written, with how to write one.
    expect(value).toHaveAccessibleDescription(
      "Choose a value of a step that runs before this one, or write its path, such as sales.table[last].revenue.",
    );
    const choose = screen.getByRole("button", { name: "Choose a value" });
    await user.click(choose);

    const dialog = await screen.findByRole("dialog", { name: "Choose a value" });
    // The nearest step comes first.
    expect(
      within(dialog)
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-labelledby"))
        .map((id) => document.getElementById(id ?? "")?.textContent),
    ).toEqual(["Revenue · Compute", "Sales · Get data"]);
    expect(
      within(dialog)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "last period2025-06",
      "last value680,610.51",
      "Number of rows2,400",
      "Number of columns11",
      "region, first rowEurope",
      "revenue, first row5,219.34",
    ]);
    expect(
      within(dialog).getByText("On the right: what the value was in the last run."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("option", { name: /^last value/ }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(view.config()).toMatchObject({ check: "value", path: "revenue.values.last_value" });
    expect(value).toHaveValue("revenue.values.last_value");
    expect(value).toHaveAccessibleDescription("Revenue: last value · 680,610.51 in the last run");
    await waitFor(() => expect(choose).toHaveFocus());
  });

  it("offers no list when no step before it has a value", () => {
    const alone = steps
      .filter((step) => step.id === "big_drop")
      .map((step): WorkflowStep => ({ ...step, needs: [] }));
    showStep(alone, "big_drop");

    expect(screen.getByRole("textbox", { name: "Value" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose a value" })).not.toBeInTheDocument();
  });

  it("can ask whether every figure of an analysis is checked", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "big_drop");

    await user.selectOptions(decides(), "Every figure of an analysis is checked");
    expect(view.config()).toEqual({ check: "figures_checked", step: null });
    const analysis = screen.getByRole("combobox", { name: "Analysis" });
    expect(analysis).toHaveAccessibleDescription(
      "The answer is yes when every figure in the report of this analysis agrees with the computed results.",
    );
    expect(optionsOf(analysis)).toEqual(["No analysis runs before this step"]);
    expect(screen.queryByRole("textbox", { name: "Value" })).not.toBeInTheDocument();
    view.unmount();

    const report: WorkflowStep = {
      id: "report",
      name: "Monthly report",
      type: "analyse",
      needs: [{ step: "sales" }],
      config: { input: "sales", question: "What changed?" },
    };
    const after = steps.map((step) =>
      step.id === "big_drop"
        ? ({
            ...step,
            needs: [{ step: "report" }],
            config: { check: "figures_checked", step: null },
          } as WorkflowStep)
        : step,
    );
    const next = showStep([...after, report], "big_drop");
    const picker = screen.getByRole("combobox", { name: "Analysis" });
    expect(optionsOf(picker)).toEqual(["Choose an analysis", "Monthly report"]);
    await user.selectOptions(picker, "Monthly report");
    expect(next.config()).toEqual({ check: "figures_checked", step: "report" });
  });

  it("shows a problem at the setting that it is about", () => {
    showStep(steps, "big_drop", {
      problems: {
        errors: [
          problem(
            "big_drop",
            "config.path",
            "'Revenue' has no value 'change_pct'.",
            "unknown_value",
          ),
          problem("big_drop", "config.value", "Enter what to compare with."),
        ],
      },
    });

    const value = screen.getByRole("textbox", { name: "Value" });
    expect(value).toBeInvalid();
    expect(value).toHaveAccessibleDescription(/Problem: 'Revenue' has no value 'change_pct'\.$/);
    const constant = screen.getByRole("textbox", { name: "Compare with" });
    expect(constant).toBeInvalid();
    expect(constant).toHaveAccessibleDescription("Problem: Enter what to compare with.");
    expect(decides()).not.toBeInvalid();
  });
});

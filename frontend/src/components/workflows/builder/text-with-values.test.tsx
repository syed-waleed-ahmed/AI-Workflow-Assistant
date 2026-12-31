import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { StepOutput, WorkflowStep } from "@/lib/api/types";
import { serveBuilder, showStep } from "@/test/builder";
import { definition, revenueDone, salesDone } from "@/test/workflow-fixtures";

const steps = definition.steps ?? [];

/** What the first two steps returned in the last run. */
const outputs = {
  sales: salesDone.output,
  revenue: revenueDone.output,
} as Record<string, StepOutput>;

/** The steps with another message in the last one. */
const withMessage = (message: string): WorkflowStep[] =>
  steps.map((step) =>
    step.type === "deliver" ? { ...step, config: { ...step.config, message } } : step,
  );

const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

async function openPicker(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Insert a value" }));
  return screen.findByRole("dialog", { name: "Choose a value" });
}

/** The steps that the picker lists, in its order. */
const groupsIn = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? ""))
    .map((heading) => heading?.textContent);

const optionsIn = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent);

beforeEach(() => {
  serveBuilder();
});

describe("a text with values of earlier steps", () => {
  it("gets a value where the cursor is, and the person goes on writing behind it", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "notify", { outputs });

    // Behind "Revenue ".
    await user.pointer([{ target: message(), offset: 8, keys: "[MouseLeft]" }]);
    const dialog = await openPicker(user);
    await user.click(within(dialog).getByRole("option", { name: /^last value/ }));

    expect(view.config()).toMatchObject({
      message: "Revenue {{ revenue.values.last_value }}fell.",
    });
    await waitFor(() => expect(message()).toHaveFocus());
    expect(message().selectionStart).toBe(39);
    expect(message().selectionEnd).toBe(39);
    await user.keyboard(" ");
    expect(view.config()).toMatchObject({
      message: "Revenue {{ revenue.values.last_value }} fell.",
    });
  });

  it("puts a value in place of what is selected", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "notify", { outputs });

    await user.pointer([
      { target: message(), offset: 0, keys: "[MouseLeft>]" },
      { offset: 7 },
      { keys: "[/MouseLeft]" },
    ]);
    const dialog = await openPicker(user);
    await user.click(within(dialog).getByRole("option", { name: /^Number of rows/ }));

    expect(view.config()).toMatchObject({ message: "{{ sales.values.rows }} fell." });
  });

  it("can be filled with the keyboard alone, at the end of a text that was not touched", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "notify");

    const insert = screen.getByRole("button", { name: "Insert a value" });
    insert.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Choose a value" });
    const search = within(dialog).getByRole("combobox");
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard("comment{Enter}");

    expect(view.config()).toMatchObject({
      message: "Revenue fell.{{ approve.values.comment }}",
    });
    await waitFor(() => expect(message()).toHaveFocus());
  });

  it("names every value of the text in words, with what it was in the last run", () => {
    const text =
      "Rows: {{ sales.values.rows }}, {{sales.table[first].region}} and {{ nothing.values.x }}";
    const view = showStep(withMessage(text), "notify", { outputs });

    const named = screen.getByRole("list", { name: "Values in: Message" });
    expect(
      within(named)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "{{ sales.values.rows }} is Sales: Number of rows · 2,400 in the last run",
      "{{ sales.table[first].region }} is Sales: region, first row · Europe in the last run",
    ]);
    view.unmount();

    // Before any run a step still has the values that its kind always has.
    showStep(withMessage(text), "notify");
    expect(
      within(screen.getByRole("list", { name: "Values in: Message" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["{{ sales.values.rows }} is Sales: Number of rows"]);
  });

  it("lists the values of the nearest step first, with those of the last run beside the names", async () => {
    const user = userEvent.setup();
    showStep(steps, "notify", { outputs });

    const dialog = await openPicker(user);
    expect(dialog).toHaveAccessibleDescription(
      "The values of the steps that run before this one, nearest step first.",
    );
    expect(groupsIn(dialog)).toEqual([
      "Approve · Approval",
      "Big drop · Condition",
      "Revenue · Compute",
      "Sales · Get data",
    ]);
    expect(optionsIn(dialog)).toEqual([
      "Who answered",
      "Comment",
      "Answer of the condition",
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
  });

  it("says that a calculation has to run before its values are known", async () => {
    const user = userEvent.setup();
    showStep(steps, "notify");

    const dialog = await openPicker(user);
    expect(groupsIn(dialog)).toContain("Revenue · Compute");
    expect(
      within(dialog).getByText(
        "Its values are known once it has run. Run a test, and they are listed here.",
      ),
    ).toBeInTheDocument();
    expect(optionsIn(dialog)).toEqual([
      "Who answered",
      "Comment",
      "Answer of the condition",
      "Number of rows",
      "Number of columns",
    ]);
    // Nothing has run, so no value of a run is promised.
    expect(
      within(dialog).queryByText("On the right: what the value was in the last run."),
    ).not.toBeInTheDocument();
  });

  it("says when the search finds nothing, and closes without changing the text", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "notify", { outputs });

    const dialog = await openPicker(user);
    await user.type(within(dialog).getByRole("combobox"), "zzzz");
    expect(within(dialog).getByText("No value matches.")).toBeInTheDocument();
    expect(within(dialog).queryAllByRole("option")).toHaveLength(0);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(view.config()).toMatchObject({ message: "Revenue fell." });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Insert a value" })).toHaveFocus(),
    );
  });

  it("says when no step before has a value for it", () => {
    const alone: WorkflowStep[] = [
      { id: "ask", name: "Ask", type: "approval", needs: [], config: { message: "Go on?" } },
    ];
    showStep(alone, "ask");

    expect(message()).toHaveValue("Go on?");
    expect(
      screen.getByText("No step before this one has values that could stand in this text."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert a value" })).not.toBeInTheDocument();
  });
});

describe("the message of an approval", () => {
  it("is typed as one change, and takes values like any other text", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "approve", { outputs });

    expect(message()).toHaveValue("Send the alert?");
    expect(message()).toHaveAccessibleDescription(
      "What you are asked when the run gets here. The run waits until you approve or reject, and nothing after this step runs before that.",
    );
    await user.type(message(), " Now");
    expect(view.config()).toEqual({ message: "Send the alert? Now" });
    expect(new Set(view.fields)).toEqual(new Set(["config.message"]));

    const dialog = await openPicker(user);
    // Only steps that end before the approval: the condition, the calculation and the data.
    expect(groupsIn(dialog)).toEqual([
      "Big drop · Condition",
      "Revenue · Compute",
      "Sales · Get data",
    ]);
    await user.click(within(dialog).getByRole("option", { name: /^Answer of the condition/ }));
    expect(view.config()).toEqual({
      message: "Send the alert? Now{{ big_drop.values.result }}",
    });
  });
});

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { WorkflowStep } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { problem, serveBuilder, showStep } from "@/test/builder";
import { definition } from "@/test/workflow-fixtures";

const steps = definition.steps ?? [];

/** The steps with one of them changed. */
const withStep = (id: string, changes: Partial<WorkflowStep>): WorkflowStep[] =>
  steps.map((step) => (step.id === id ? ({ ...step, ...changes } as WorkflowStep) : step));

const runsAfter = () => screen.getByRole("group", { name: "Runs after" });
const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

beforeEach(() => {
  serveBuilder();
});

describe("the settings of a step", () => {
  it("say what kind of step it is, with its name and the id that other steps read it by", async () => {
    const { container } = showStep(steps, "approve");

    expect(screen.getByRole("heading", { level: 2, name: "Approve" })).toBeInTheDocument();
    expect(screen.getByText("Approval.").parentElement).toHaveTextContent(
      "Approval. Wait until you approve or reject.",
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Approve");
    const id = screen.getByRole("textbox", { name: "Id" });
    expect(id).toHaveValue("approve");
    expect(id).toHaveAttribute("readonly");
    expect(id).toHaveAccessibleDescription(
      "Other steps read the values of this step under this id. It does not change.",
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("rename the step and leave its id alone", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "approve");

    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    // The API takes no step without a name, so the last one stays until there is a new one.
    expect(
      screen.getByText("A step needs a name. Until you type one, it stays “Approve”."),
    ).toBeInTheDocument();
    expect(view.step().name).toBe("Approve");
    await user.type(name, "Ask the manager");

    expect(view.step()).toMatchObject({ id: "approve", name: "Ask the manager" });
    expect(screen.getByRole("textbox", { name: "Id" })).toHaveValue("approve");
    // Typed into one field, so Undo takes it back as one change.
    expect(new Set(view.fields)).toEqual(new Set(["name"]));
  });

  it("start a test up to this step, and remove it", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "revenue");

    expect(
      screen.getByText(
        "A test up to here runs this step and the steps before it with real data. Nothing is sent.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Test up to here" }));
    expect(view.onTest).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Remove this step" }));
    expect(view.onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("what a step runs after", () => {
  it("names the steps it waits for, and the answer of a condition that it follows", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "approve");

    expect(runsAfter()).toHaveAccessibleDescription("It starts when all of these have ended.");
    const need = within(runsAfter()).getByRole("group", { name: "Big drop" });
    expect(need).toHaveTextContent("Big drop · Condition");
    const answer = within(need).getByRole("combobox", { name: "When to follow Big drop" });
    expect(answer).toHaveValue("yes");

    await user.selectOptions(answer, "When its answer is no");
    expect(view.step().needs).toEqual([{ step: "big_drop", branch: "no" }]);
  });

  it("offers only steps that it can wait for without a circle", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "approve");

    const add = within(runsAfter()).getByRole("combobox", { name: "Wait for another step" });
    // Not itself, not the step it waits for already, and not Notify, which waits for it.
    expect(optionsOf(add)).toEqual(["Wait for another step…", "Sales", "Revenue"]);
    await user.selectOptions(add, "Sales");

    expect(view.step().needs).toEqual([
      { step: "big_drop", branch: "yes" },
      { step: "sales", branch: null },
    ]);
    const sales = within(runsAfter()).getByRole("group", { name: "Sales" });
    // Only a condition has answers to follow.
    expect(within(sales).queryByRole("combobox")).not.toBeInTheDocument();
    expect(optionsOf(add)).toEqual(["Wait for another step…", "Revenue"]);
  });

  it("follows the yes of a condition that is added, until the person says otherwise", async () => {
    const user = userEvent.setup();
    const view = showStep(steps, "notify");

    await user.selectOptions(
      within(runsAfter()).getByRole("combobox", { name: "Wait for another step" }),
      "Big drop",
    );
    expect(view.step().needs).toEqual([{ step: "approve" }, { step: "big_drop", branch: "yes" }]);
  });

  it("stops waiting for a step, and keeps the keyboard in the list", async () => {
    const user = userEvent.setup();
    const view = showStep(
      withStep("approve", {
        needs: [{ step: "big_drop", branch: "yes" }, { step: "sales" }],
      }),
      "approve",
    );

    await user.click(screen.getByRole("button", { name: "Do not wait for Big drop" }));
    expect(view.step().needs).toEqual([{ step: "sales" }]);
    // The row that took its place has the keyboard.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Do not wait for Sales" })).toHaveFocus(),
    );

    await user.keyboard("{Enter}");
    expect(view.step().needs).toEqual([]);
    expect(runsAfter()).toHaveAccessibleDescription(
      "Nothing yet, so it starts when the run starts.",
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Wait for another step" })).toHaveFocus(),
    );
  });

  it("shows what is left of a step that is gone, and lets it be taken away", async () => {
    const user = userEvent.setup();
    const view = showStep(
      withStep("approve", { needs: [{ step: "old" }, { step: "sales", branch: "yes" }] }),
      "approve",
    );

    expect(
      within(runsAfter()).getByRole("group", { name: "A step that is gone (old)" }),
    ).toBeInTheDocument();
    // An answer of a step that is no condition can only be taken away.
    const answer = screen.getByRole("combobox", { name: "When to follow Sales" });
    expect(optionsOf(answer)).toEqual(["Whatever happens", "When its answer is yes"]);
    await user.selectOptions(answer, "Whatever happens");
    expect(view.step().needs).toEqual([{ step: "old" }, { step: "sales", branch: null }]);

    await user.click(
      screen.getByRole("button", { name: "Do not wait for A step that is gone (old)" }),
    );
    expect(view.step().needs).toEqual([{ step: "sales", branch: null }]);
  });
});

describe("the problems of a step", () => {
  it("stand at the field that the API names, and at the top when it names none", async () => {
    const { container } = showStep(steps, "approve", {
      problems: {
        errors: [
          problem("approve", "needs[0]", "Choose yes or no for 'Big drop'.", "missing_branch"),
          problem("approve", "needs", "'Approve' waits for itself in a circle.", "loop"),
          problem("approve", "config.nothing_shown", "Something about the step as a whole."),
          problem("approve", null, "Something without a field."),
          problem("notify", "config.message", "A problem of another step."),
        ],
        warnings: [problem("approve", "config.message", "The message may be long.")],
      },
    });

    const need = within(runsAfter()).getByRole("group", { name: "Big drop" });
    expect(need).toHaveAccessibleDescription("Problem: Choose yes or no for 'Big drop'.");
    expect(within(need).getByRole("combobox")).toBeInvalid();
    expect(runsAfter()).toHaveAccessibleDescription(
      "It starts when all of these have ended. Problem: 'Approve' waits for itself in a circle.",
    );

    // What fits no field stands before the first one, so that nothing is left out.
    const name = screen.getByRole("textbox", { name: "Name" });
    for (const message of ["Something about the step as a whole.", "Something without a field."]) {
      const shown = screen.getByText(message);
      expect(shown.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByText("A problem of another step.")).not.toBeInTheDocument();

    // A warning is said at its field, and the field is not marked as wrong.
    const message = screen.getByRole("textbox", { name: "Message" });
    expect(message).toHaveAccessibleDescription(/Warning: The message may be long\.$/);
    expect(message).not.toBeInvalid();
    expect(await axe(container)).toHaveNoViolations();
  });
});

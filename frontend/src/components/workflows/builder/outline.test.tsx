import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@/lib/api/types";
import { STEP_INFO, STEP_TYPES } from "@/lib/workflows/steps";
import { axe } from "@/test/axe";
import {
  narrowScreen,
  outline,
  problem,
  serveBuilder,
  showBuilder,
  stepButton,
  stepNames,
  workflow,
  workflowOf,
  type Served,
} from "@/test/builder";
import { definition } from "@/test/workflow-fixtures";

const SAVE = { timeout: 3000 };

/** The steps of the save that was made last. */
async function savedSteps(served: Served, saves = 1): Promise<WorkflowStep[]> {
  await waitFor(() => expect(served.saves()).toHaveLength(saves), SAVE);
  return served.saves().at(-1)?.definition?.steps ?? [];
}

const byId = (steps: WorkflowStep[], id: string) => steps.find((step) => step.id === id);

/** The heading of the settings that stand beside the list. */
const settingsOf = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("the list of steps", () => {
  it("shows the steps in the order in which they run, with kind, branch and problems", async () => {
    serveBuilder(
      workflow({
        // The API keeps the steps as they were added. The list follows what waits for what.
        definition: { format: 1, steps: (definition.steps ?? []).toReversed() },
        problems: {
          errors: [
            problem("notify", "config.connection_id", "Choose the webhook connection of 'Notify'."),
            problem("notify", "config.message", "The value 'nothing.values.x' is not known."),
          ],
          warnings: [problem("revenue", null, "'Revenue' reads data from outside.")],
        },
      }),
    );
    showBuilder();

    const rows = within(await outline()).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "1SalesGet data",
      "2RevenueCompute1 warning",
      "3Big dropConditionWhen yesWhen no",
      "4ApproveApprovalAfter Big drop (yes)",
      "5NotifySend a message2 problems",
    ]);
  });

  it("shows how to begin an empty workflow, and adds and shows the kind that is chosen", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(
      workflowOf([], { revision: 1, published_version: null, has_unpublished_changes: true }),
    );
    const { container } = showBuilder();

    const begin = await screen.findByRole("region", { name: "Choose the first step" });
    expect(
      within(begin)
        .getAllByRole("button")
        .map((kind) => kind.textContent),
    ).toEqual(STEP_TYPES.map((type) => `${STEP_INFO[type].label}${STEP_INFO[type].description}`));
    // There is nothing yet that a test could run or that could be published.
    expect(screen.getByRole("button", { name: "Test" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();

    await user.click(within(begin).getByRole("button", { name: /^Get data/ }));

    expect(await stepNames()).toEqual(["Get data"]);
    const heading = await settingsOf("Get data");
    await waitFor(() => expect(heading).toHaveFocus());
    expect(await savedSteps(served)).toEqual([
      {
        id: "data",
        name: "Get data",
        type: "get_data",
        needs: [],
        config: { source: "dataset", dataset_id: null },
      },
    ]);
    expect(screen.getByRole("button", { name: "Test" })).toBeEnabled();
  });

  it("adds a step after another one, between it and the step that followed", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await user.click(await screen.findByRole("button", { name: "Add a step after “Sales”" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("After “Sales”")).toBeInTheDocument();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(STEP_TYPES.map((type) => `${STEP_INFO[type].label}${STEP_INFO[type].description}`));
    await user.click(within(menu).getByRole("menuitem", { name: /^Transform/ }));

    expect(await stepNames()).toEqual([
      "Sales",
      "Transform",
      "Revenue",
      "Big drop",
      "Approve",
      "Notify",
    ]);
    // The new step is the one whose settings are shown, and the keyboard is there already.
    const heading = await settingsOf("Transform");
    await waitFor(() => expect(heading).toHaveFocus());
    expect(await stepButton("Transform")).toHaveAttribute("aria-current", "true");

    const steps = await savedSteps(served);
    expect(byId(steps, "table")).toEqual({
      id: "table",
      name: "Transform",
      type: "transform",
      needs: [{ step: "sales", branch: null }],
      config: { input: "sales", operations: [] },
    });
    expect(byId(steps, "revenue")?.needs).toEqual([{ step: "table", branch: null }]);
  });

  it("adds a step on the yes or on the no of a condition", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await user.click(
      await screen.findByRole("button", {
        name: "Add a step after “Big drop” when its answer is no",
      }),
    );
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("After “Big drop”, when its answer is no")).toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: /^Send a message/ }));

    const rows = within(await outline()).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent).slice(3)).toEqual([
      "4Send a messageSend a messageAfter Big drop (no)",
      "5ApproveApprovalAfter Big drop (yes)",
      "6NotifySend a message",
    ]);
    const steps = await savedSteps(served);
    expect(byId(steps, "message")?.needs).toEqual([{ step: "big_drop", branch: "no" }]);
    // The step on the other answer stays where it is.
    expect(byId(steps, "approve")?.needs).toEqual([{ step: "big_drop", branch: "yes" }]);

    await user.click(
      screen.getByRole("button", { name: "Add a step after “Big drop” when its answer is yes" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: /^Analyse/ }));
    const next = await savedSteps(served, 2);
    expect(byId(next, "analysis")?.needs).toEqual([{ step: "big_drop", branch: "yes" }]);
    expect(byId(next, "approve")?.needs).toEqual([{ step: "analysis", branch: null }]);
  });

  it("adds a step at the end with the keyboard alone", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const add = await screen.findByRole("button", { name: "Add a step at the end" });
    add.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("After “Notify”")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(menu).getByRole("menuitem", { name: /^Get data/ })).toHaveFocus(),
    );
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    expect(await stepNames()).toEqual([
      "Sales",
      "Revenue",
      "Big drop",
      "Approve",
      "Notify",
      "Compute",
    ]);
    const heading = await settingsOf("Compute");
    await waitFor(() => expect(heading).toHaveFocus());
    expect(byId(await savedSteps(served), "result")?.needs).toEqual([
      { step: "notify", branch: null },
    ]);
  });
});

describe("removing a step", () => {
  it("happens at once when no other step uses the step, and Undo brings it back", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await user.click(await stepButton("Approve"));
    await settingsOf("Approve");
    await user.click(screen.getByRole("button", { name: "Remove this step" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await stepNames()).toEqual(["Sales", "Revenue", "Big drop", "Notify"]);
    // The step that took its place is shown, and the keyboard is on its settings.
    const heading = await settingsOf("Notify");
    await waitFor(() => expect(heading).toHaveFocus());
    const steps = await savedSteps(served);
    expect(byId(steps, "approve")).toBeUndefined();
    // The step that waited for it now waits for what it waited for.
    expect(byId(steps, "notify")?.needs).toEqual([{ step: "big_drop", branch: "yes" }]);

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await stepNames()).toEqual(["Sales", "Revenue", "Big drop", "Approve", "Notify"]);
    expect(await settingsOf("Approve")).toBeInTheDocument();
  });

  it("asks first when another step uses its data, and names that step", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await settingsOf("Sales");
    await user.click(screen.getByRole("button", { name: "Remove this step" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Remove “Sales”?" });
    expect(dialog).toHaveTextContent(
      "“Revenue” uses the data or the values of this step. Without it, that step says what is missing. Undo brings the step back.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await stepNames()).toContain("Sales");
    expect(served.sent("PATCH")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Remove this step" }));
    await user.click(await screen.findByRole("button", { name: "Remove the step" }));

    expect(await stepNames()).toEqual(["Revenue", "Big drop", "Approve", "Notify"]);
    const heading = await settingsOf("Revenue");
    await waitFor(() => expect(heading).toHaveFocus());
    const steps = await savedSteps(served);
    expect(byId(steps, "revenue")).toMatchObject({ needs: [], config: { input: null } });
  });

  it("asks first when another step reads one of its values", async () => {
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    await user.click(await stepButton("Revenue"));
    await settingsOf("Revenue");
    await user.click(screen.getByRole("button", { name: "Remove this step" }));

    expect(await screen.findByRole("alertdialog", { name: "Remove “Revenue”?" })).toHaveTextContent(
      "“Big drop” uses the data or the values of this step.",
    );
  });
});

describe("the list of steps on a narrow screen", () => {
  it("opens the settings of a step inside the list, and closes them again", async () => {
    narrowScreen();
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    const row = await stepButton("Approve");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Settings of the step" })).not.toBeInTheDocument();
    await user.click(row);

    expect(row).toHaveAttribute("aria-expanded", "true");
    const heading = await screen.findByRole("heading", { level: 3, name: "Settings of Approve" });
    expect(row).toHaveAttribute("aria-controls", heading.closest("[id]")?.id);
    expect(row.closest("li")).toContainElement(heading);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Send the alert?");

    await user.click(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
  });

  it("puts the keyboard on the row of a new step, and on a neighbour after a removal", async () => {
    narrowScreen();
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    await user.click(await screen.findByRole("button", { name: "Add a step after “Notify”" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Approval/ }));

    const added = await stepButton("Approval");
    await waitFor(() => expect(added).toHaveFocus());
    expect(added).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Remove this step" }));
    expect(await stepNames()).toEqual(["Sales", "Revenue", "Big drop", "Approve", "Notify"]);
    const neighbour = await stepButton("Notify");
    await waitFor(() => expect(neighbour).toHaveFocus());
    // On a narrow screen nothing opens by itself.
    expect(neighbour).toHaveAttribute("aria-expanded", "false");
  });
});

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { WorkflowProblems, WorkflowStep } from "@/lib/api/types";
import {
  PATH,
  problem,
  serveBuilder,
  showBuilder,
  stepButton,
  workflow,
  workflowOf,
} from "@/test/builder";
import { router } from "@/test/next-navigation";
import { errorResponse } from "@/test/utils";

const SAVE = { timeout: 3000 };
const NONE: WorkflowProblems = { errors: [], warnings: [] };

/** Data from the web, a report of the analyst about it, and a message with what the report says. */
const steps: WorkflowStep[] = [
  {
    id: "sales",
    name: "Sales",
    type: "get_data",
    needs: [],
    config: { source: "url", url: "https://example.com/sales.csv", connection_id: null, sheet: "" },
  },
  {
    id: "report",
    name: "Report",
    type: "analyse",
    needs: [{ step: "sales" }],
    config: { input: "sales", question: "What changed?" },
  },
  {
    id: "notify",
    name: "Notify",
    type: "deliver",
    needs: [{ step: "report" }],
    config: { channel: "webhook", connection_id: null, message: "{{ report.values.summary }}" },
  },
];

const NO_CONNECTION = "Choose the webhook connection of 'Notify'.";
const NOT_READ =
  "'Report' lets the AI read data from outside, and 'Notify' sends a message after it that nobody has looked at. Add an approval step between them.";

/** What the API finds in these steps. */
const found: WorkflowProblems = {
  errors: [problem("notify", "config.connection_id", NO_CONNECTION, "missing_connection")],
  warnings: [problem("notify", "needs", NOT_READ, "unreviewed_outside_data")],
};

const problemList = () => screen.findByRole("region", { name: /^Problems\./ });
const toggleOf = (list: HTMLElement) => within(list).getByRole("button", { name: /^Problems\./ });

describe("the problems of the saved draft", () => {
  it("stand at the step, in a list, and at the field of the step's settings", async () => {
    const user = userEvent.setup();
    serveBuilder(workflowOf(steps, { has_unpublished_changes: true, problems: found }));
    showBuilder();

    expect(await stepButton("Notify")).toHaveTextContent("1 problem1 warning");
    expect(await stepButton("Report")).not.toHaveTextContent(/problem|warning/);

    // The list says how much is in the way, and is closed until somebody wants to read it.
    const list = await problemList();
    const toggle = toggleOf(list);
    expect(toggle).toHaveTextContent(
      "Problems. 1 problem to solve before the workflow can be published, and 1 warning.",
    );
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(list).queryAllByRole("listitem")).toHaveLength(0);
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // In the words of the API.
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([`Problem: ${NO_CONNECTION}`, `Warning: ${NOT_READ}`]);

    // The name of the step leads to its settings, where each problem stands at its field.
    await user.click(within(list).getByRole("button", { name: "Notify" }));
    const heading = await screen.findByRole("heading", { level: 2, name: "Notify" });
    await waitFor(() => expect(heading).toHaveFocus());
    const connection = screen.getByRole("combobox", { name: "Connection" });
    expect(connection).toBeInvalid();
    expect(connection).toHaveAccessibleDescription(new RegExp(`Problem: ${NO_CONNECTION}$`));
    // A warning does not make a field wrong.
    const after = screen.getByRole("group", { name: "Runs after" });
    expect(after).toHaveAccessibleDescription(
      `It starts when all of these have ended. Warning: ${NOT_READ}`,
    );
    expect(screen.getByRole("textbox", { name: "Message" })).not.toBeInvalid();
  });

  it("change with every save", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(workflow({ has_unpublished_changes: true }));
    const empty = problem("approve", "config.message", "Write the message of 'Approve'.");
    served.state.check = (saved) => {
      const approve = saved.steps?.find((step) => step.id === "approve");
      const missing = approve?.type === "approval" && approve.config.message.trim() === "";
      return missing ? { errors: [empty], warnings: [] } : NONE;
    };
    showBuilder();

    await user.click(await stepButton("Approve"));
    const message = await screen.findByRole("textbox", { name: "Message" });
    expect(screen.queryByRole("region", { name: /^Problems\./ })).not.toBeInTheDocument();

    await user.clear(message);
    // Nothing is said before the API has seen the change.
    expect(message).not.toBeInvalid();
    await waitFor(() => expect(message).toBeInvalid(), SAVE);
    expect(message).toHaveAccessibleDescription(/Problem: Write the message of 'Approve'\.$/);
    expect(await stepButton("Approve")).toHaveTextContent("1 problem");
    expect(toggleOf(await problemList())).toHaveTextContent(
      "Problems. 1 problem to solve before the workflow can be published.",
    );

    await user.type(message, "Send it?");
    await waitFor(() => expect(message).not.toBeInvalid(), SAVE);
    expect(message).toHaveAccessibleDescription(/before that\.$/);
    expect(await stepButton("Approve")).not.toHaveTextContent("problem");
    expect(screen.queryByRole("region", { name: /^Problems\./ })).not.toBeInTheDocument();
  });

  it("are what Publish points to while one of them is an error", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(
      workflowOf(steps, { has_unpublished_changes: true, problems: found }),
    );
    showBuilder();

    const list = await problemList();
    await user.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() => expect(list).toHaveFocus());
    expect(toggleOf(list)).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getByText(NO_CONNECTION)).toBeVisible();
    expect(served.sent("POST")).toHaveLength(0);
    // The button is there again for the next try.
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("are read again and shown when the API refuses a test because of them", async () => {
    const user = userEvent.setup();
    // A connection was removed on another page, so the draft on this one still looked fine.
    const served = serveBuilder(workflowOf(steps, { has_unpublished_changes: true }), {
      [`POST ${PATH}/test`]: () => {
        served.state.workflow = { ...served.state.workflow, problems: found };
        return errorResponse(
          422,
          "workflow_invalid",
          "The workflow has 1 problem to solve first.",
          found,
        );
      },
    });
    showBuilder();

    await user.click(await screen.findByRole("button", { name: "Test" }));

    expect(
      await screen.findByText("The workflow has 1 problem to solve first."),
    ).toBeInTheDocument();
    const list = await problemList();
    await waitFor(() => expect(list).toHaveFocus());
    expect(toggleOf(list)).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getByText(NO_CONNECTION)).toBeVisible();
    expect(await stepButton("Notify")).toHaveTextContent("1 problem1 warning");
    expect(router.push).not.toHaveBeenCalled();
  });
});

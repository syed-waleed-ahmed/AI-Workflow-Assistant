import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { problem, serveBuilder, showStep } from "@/test/builder";
import { errorResponse } from "@/test/utils";

const ALLOWANCE =
  "Every run of this step counts as one analysis of your daily allowance, in a test too.";

const steps = (question = "", input: string | null = "sales"): WorkflowStep[] => [
  { id: "sales", name: "Sales", type: "get_data", needs: [], config: { source: "dataset" } },
  {
    id: "report",
    name: "Monthly report",
    type: "analyse",
    needs: [{ step: "sales" }],
    config: { input, question },
  },
];

describe("a step in which the analyst answers a question", () => {
  it("takes the table and the question, and says what each run of it costs", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = showStep(steps("", null), "report");

    const table = screen.getByRole("combobox", { name: "Data from" });
    expect(
      within(table)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Choose a step", "Sales"]);
    await user.selectOptions(table, "Sales");

    const question = screen.getByRole("textbox", { name: "Question" });
    expect(question).toHaveAccessibleDescription(
      "The analyst answers it with a report whose figures are checked. It is asked as it is written: values of other steps are not filled in.",
    );
    await user.type(question, "What changed last month?");

    expect(view.config()).toEqual({ input: "sales", question: "What changed last month?" });
    expect(view.fields.at(-1)).toBe("config.question");
    // The allowance is the one of the account, as the API counts it.
    expect(await screen.findByText(/You have used 3 of 10 analyses/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^${ALLOWANCE}`)).closest("p")).toHaveTextContent(
      `${ALLOWANCE} You have used 3 of 10 analyses in the last 24 hours.`,
    );
  });

  it("says what a run costs also when the numbers of the account cannot be read", async () => {
    const served = serveBuilder(undefined, {
      "GET /api/v1/users/me/usage": errorResponse(500, "internal_error", "Something went wrong."),
    });
    const { container } = showStep(steps("What changed?"), "report", {
      problems: {
        errors: [problem("report", "config.question", "Write the question of 'Monthly report'.")],
      },
    });

    const question = screen.getByRole("textbox", { name: "Question" });
    expect(question).toBeInvalid();
    expect(question).toHaveAccessibleDescription(
      /Problem: Write the question of 'Monthly report'\.$/,
    );
    await waitFor(() => expect(served.sent("GET", "/api/v1/users/me/usage")).toHaveLength(1));
    expect(await axe(container)).toHaveNoViolations();
    // The answer of the API has come by now, and it had no numbers.
    expect(screen.getByText(ALLOWANCE)).toBeInTheDocument();
    expect(screen.queryByText(/You have used/)).not.toBeInTheDocument();
  });
});

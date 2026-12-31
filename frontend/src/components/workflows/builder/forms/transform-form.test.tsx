import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { StepOf, TransformOperation, WorkflowStep } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { problem, serveBuilder, showStep } from "@/test/builder";

type Config = StepOf<"transform">["config"];

const COLUMNS = { sales: ["region", "units", "unit_price"] };

/** Sales, then the step under test, then a step that works on its table. */
const steps = (operations: TransformOperation[] = [], input: string | null = "sales") =>
  [
    { id: "sales", name: "Sales", type: "get_data", needs: [], config: { source: "dataset" } },
    {
      id: "europe",
      name: "Europe only",
      type: "transform",
      needs: [{ step: "sales" }],
      config: { input, operations },
    },
    {
      id: "later",
      name: "Later",
      type: "transform",
      needs: [{ step: "europe" }],
      config: { input: "europe", operations: [] },
    },
  ] satisfies WorkflowStep[];

const show = (operations: TransformOperation[] = [], columns: Record<string, string[]> = COLUMNS) =>
  showStep(steps(operations), "europe", { columns });

const operationsOf = (view: ReturnType<typeof show>) => (view.config() as Config).operations;

const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

const operation = (name: string) => screen.getByRole("listitem", { name });

async function addOperation(user: UserEvent, kind: RegExp) {
  await user.click(screen.getByRole("button", { name: "Add an operation" }));
  await user.click(await screen.findByRole("menuitem", { name: kind }));
}

beforeEach(() => {
  serveBuilder();
});

describe("the table a transform step works on", () => {
  it("is the table of a step that runs before it", async () => {
    const user = userEvent.setup();
    const view = showStep(steps([], null), "europe");

    const table = screen.getByRole("combobox", { name: "Data from" });
    expect(table).toHaveAccessibleDescription(
      "The step whose table this step works on. It has to run before this one.",
    );
    // Not itself, and not the step that runs after it.
    expect(optionsOf(table)).toEqual(["Choose a step", "Sales"]);
    await user.selectOptions(table, "Sales");
    expect(view.config()).toMatchObject({ input: "sales" });
  });

  it("says when no step before has a table, and when the chosen one is gone", () => {
    const first = steps([], "old").filter((step) => step.id !== "sales");
    showStep(first, "europe");
    expect(optionsOf(screen.getByRole("combobox", { name: "Data from" }))).toEqual([
      "No step before this one has a table",
      "A step that is gone (old)",
    ]);
  });
});

describe("the operations of a transform step", () => {
  it("are added from a menu, and the keyboard goes into the new one", async () => {
    const user = userEvent.setup();
    const view = show();

    expect(screen.getByRole("group", { name: "Operations" })).toHaveAccessibleDescription(
      "They are applied from top to bottom, each to what the one before left.",
    );
    await user.click(screen.getByRole("button", { name: "Add an operation" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Filter rowsKeep the rows that meet every condition.",
      "Calculate a columnAdd a column that is worked out from others.",
      "Choose columnsKeep some columns, in the order you want.",
      "Group and sumOne row per group, with sums, averages or counts.",
    ]);
    await user.click(within(menu).getByRole("menuitem", { name: /^Filter rows/ }));

    expect(operationsOf(view)).toEqual([
      { op: "filter", filters: [{ column: "", op: "eq", value: null }] },
    ]);
    const card = operation("Operation 1: Filter rows");
    await waitFor(() =>
      expect(within(card).getByRole("combobox", { name: "Column" })).toHaveFocus(),
    );
  });

  it("filter rows by conditions on columns of the table", async () => {
    const user = userEvent.setup();
    const view = show([{ op: "filter", filters: [{ column: "", op: "eq", value: null }] }]);
    const first = () => screen.getByRole("group", { name: "Condition 1" });

    const column = within(first()).getByRole("combobox", { name: "Column" });
    expect(optionsOf(column)).toEqual(["Choose a column", "region", "units", "unit_price"]);
    await user.selectOptions(column, "region");
    await user.type(within(first()).getByRole("textbox", { name: "Value" }), "Europe");
    expect(operationsOf(view)).toEqual([
      { op: "filter", filters: [{ column: "region", op: "eq", value: "Europe" }] },
    ]);
    // Typed into one field, so Undo takes it back as one change.
    expect(view.fields.at(-1)).toBe("config.operations[0].filters[0].value");

    // Two ends are one value. One end alone is nothing that the API could compare with yet.
    const comparison = within(first()).getByRole("combobox", { name: "Comparison" });
    await user.selectOptions(comparison, "is between");
    await user.clear(within(first()).getByRole("textbox", { name: "From" }));
    await user.type(within(first()).getByRole("textbox", { name: "From" }), "10");
    expect(operationsOf(view)?.[0]).toMatchObject({ filters: [{ op: "between", value: null }] });
    expect(within(first()).getByRole("textbox", { name: "From" })).toHaveValue("10");
    await user.type(within(first()).getByRole("textbox", { name: "To" }), "20");
    expect(operationsOf(view)?.[0]).toMatchObject({
      filters: [{ column: "region", op: "between", value: ["10", "20"] }],
    });

    // A list of values, each added on its own.
    await user.selectOptions(comparison, "is one of");
    const value = screen.getByRole("textbox", { name: "Add a value" });
    await user.clear(value);
    await user.type(value, "Europe{Enter}LATAM{Enter}");
    expect(operationsOf(view)?.[0]).toMatchObject({
      filters: [{ op: "in", value: ["10", "20", "Europe", "LATAM"] }],
    });
    await user.click(screen.getByRole("button", { name: "Remove 10" }));
    await user.click(screen.getByRole("button", { name: "Remove 20" }));
    expect(operationsOf(view)?.[0]).toMatchObject({
      filters: [{ op: "in", value: ["Europe", "LATAM"] }],
    });

    // Nothing to compare with.
    await user.selectOptions(comparison, "is empty");
    expect(operationsOf(view)?.[0]).toMatchObject({
      filters: [{ column: "region", op: "is_null", value: null }],
    });
    expect(within(first()).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("add and remove conditions without losing the keyboard", async () => {
    const user = userEvent.setup();
    const view = show([
      { op: "filter", filters: [{ column: "region", op: "eq", value: "Europe" }] },
    ]);

    await user.click(screen.getByRole("button", { name: "Add a condition" }));
    const second = screen.getByRole("group", { name: "Condition 2" });
    await waitFor(() =>
      expect(within(second).getByRole("combobox", { name: "Column" })).toHaveFocus(),
    );
    expect(operationsOf(view)?.[0]).toMatchObject({
      filters: [
        { column: "region", op: "eq", value: "Europe" },
        { column: "", op: "eq", value: null },
      ],
    });

    await user.click(screen.getByRole("button", { name: "Remove condition 2" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Remove condition 1" })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    expect(operationsOf(view)?.[0]).toMatchObject({ filters: [] });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add a condition" })).toHaveFocus(),
    );
  });

  it("calculate a column, and offer it to the operations below", async () => {
    const user = userEvent.setup();
    const view = show();

    await addOperation(user, /^Calculate a column/);
    const card = operation("Operation 1: Calculate a column");
    const name = within(card).getByRole("textbox", { name: "Name of the new column" });
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, "revenue");
    const calculation = within(card).getByRole("textbox", { name: "Calculation" });
    expect(calculation).toHaveAccessibleDescription(
      "Numbers and columns with + - * / and brackets, such as price * quantity. A column name with spaces goes between backticks: `unit price`. Columns: region, units, unit_price.",
    );
    await user.type(calculation, "units * unit_price");
    expect(operationsOf(view)).toEqual([
      { op: "calculate", name: "revenue", expression: "units * unit_price" },
    ]);

    await addOperation(user, /^Choose columns/);
    const chosen = operation("Operation 2: Choose columns");
    expect(optionsOf(within(chosen).getByRole("combobox", { name: "Add a column" }))).toEqual([
      "Add a column…",
      "region",
      "units",
      "unit_price",
      "revenue",
    ]);
  });

  it("choose columns in an order, with the keyboard staying on what was moved", async () => {
    const user = userEvent.setup();
    const view = show([{ op: "select", columns: [] }]);

    const card = operation("Operation 1: Choose columns");
    const add = within(card).getByRole("combobox", { name: "Add a column" });
    await user.selectOptions(add, "region");
    await user.selectOptions(add, "units");
    expect(operationsOf(view)).toEqual([{ op: "select", columns: ["region", "units"] }]);
    expect(optionsOf(add)).toEqual(["Add a column…", "unit_price"]);

    // The first cannot go further up. Its button stays in reach of the keyboard all the same.
    const up = within(card).getByRole("button", { name: "Move region up" });
    expect(up).toHaveAttribute("aria-disabled", "true");
    expect(up).toBeEnabled();
    await user.click(up);
    expect(operationsOf(view)).toEqual([{ op: "select", columns: ["region", "units"] }]);

    await user.click(within(card).getByRole("button", { name: "Move units up" }));
    expect(operationsOf(view)).toEqual([{ op: "select", columns: ["units", "region"] }]);
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: "Move units up" })).toHaveFocus(),
    );

    await user.click(within(card).getByRole("button", { name: "Remove region" }));
    expect(operationsOf(view)).toEqual([{ op: "select", columns: ["units"] }]);
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: "Remove units" })).toHaveFocus(),
    );

    await user.selectOptions(add, "region");
    await user.selectOptions(add, "unit_price");
    expect(optionsOf(add)).toEqual(["Every column is in the list"]);
  });

  it("group rows and calculate something for each group", async () => {
    const user = userEvent.setup();
    const view = show();

    await addOperation(user, /^Group and sum/);
    const card = operation("Operation 1: Group and sum");
    await user.selectOptions(
      within(within(card).getByRole("group", { name: "Group by" })).getByRole("combobox", {
        name: "Add a column",
      }),
      "region",
    );
    const metrics = within(card).getByRole("group", { name: "For each group, calculate" });
    expect(metrics).toHaveAccessibleDescription(
      "Each group also gets the number of its rows, in a column called rows.",
    );
    await user.click(within(metrics).getByRole("button", { name: "Add a calculation" }));
    const row = within(metrics).getByRole("group", { name: "Calculation 1" });
    const what = within(row).getByRole("combobox", { name: "What to calculate" });
    await waitFor(() => expect(what).toHaveFocus());
    expect(optionsOf(what)).toEqual([
      "Sum",
      "Average",
      "Median",
      "Smallest value",
      "Largest value",
      "Number of values",
      "Number of different values",
      "Standard deviation",
    ]);
    await user.selectOptions(what, "Average");
    await user.selectOptions(within(row).getByRole("combobox", { name: "Of the column" }), "units");

    expect(operationsOf(view)).toEqual([
      { op: "aggregate", group_by: ["region"], metrics: [{ column: "units", agg: "mean" }] },
    ]);
  });

  it("are moved and removed, with the keyboard staying on what was moved", async () => {
    const user = userEvent.setup();
    const filter: TransformOperation = { op: "filter", filters: [] };
    const select: TransformOperation = { op: "select", columns: ["region"] };
    const view = show([filter, select]);

    expect(screen.getByRole("button", { name: "Move operation 1 up" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Move operation 2 down" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Move operation 2 up" }));

    expect(operationsOf(view)).toEqual([select, filter]);
    expect(operation("Operation 1: Choose columns")).toBeInTheDocument();
    // It cannot go further up, and the keyboard is still on the button that moved it.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move operation 1 up" })).toHaveFocus(),
    );

    await user.click(screen.getByRole("button", { name: "Remove operation 2" }));
    expect(operationsOf(view)).toEqual([select]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Remove operation 1" })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    expect(operationsOf(view)).toEqual([]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add an operation" })).toHaveFocus(),
    );
  });

  it("take column names that are typed where the columns are not known", async () => {
    const user = userEvent.setup();
    const view = show(
      [
        { op: "filter", filters: [{ column: "", op: "eq", value: null }] },
        { op: "select", columns: [] },
      ],
      {},
    );

    await user.type(screen.getByRole("textbox", { name: "Column" }), "region");
    const add = screen.getByRole("textbox", { name: "Add a column" });
    await user.type(add, "units{Enter}");
    await user.type(add, "region");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(operationsOf(view)).toEqual([
      { op: "filter", filters: [{ column: "region", op: "eq", value: null }] },
      { op: "select", columns: ["units", "region"] },
    ]);
    // The next name is typed at once.
    expect(add).toHaveValue("");
    expect(add).toHaveFocus();
  });

  it("have a heading one level below the heading of the settings, wherever those stand", () => {
    const beside = show([{ op: "select", columns: [] }]);
    expect(
      screen.getByRole("heading", { level: 3, name: "1. Choose columns" }),
    ).toBeInTheDocument();
    beside.unmount();

    showStep(steps([{ op: "select", columns: [] }]), "europe", { columns: COLUMNS, beside: false });
    expect(
      screen.getByRole("heading", { level: 4, name: "1. Choose columns" }),
    ).toBeInTheDocument();
  });

  it("show a problem at the operation or the condition that it is about", async () => {
    const { container } = showStep(
      steps([
        {
          op: "filter",
          filters: [
            { column: "region", op: "eq", value: "Europe" },
            { column: "nothing", op: "eq", value: 1 },
          ],
        },
        { op: "calculate", name: "", expression: "units *" },
        { op: "aggregate", group_by: [], metrics: [] },
      ]),
      "europe",
      {
        columns: COLUMNS,
        problems: {
          errors: [
            problem("europe", "config.operations[0].filters[1]", "There is no column 'nothing'."),
            problem("europe", "config.operations[1].name", "Give the calculated column a name."),
            problem("europe", "config.operations[1].expression", "The calculation ends too early."),
            problem("europe", "config.operations[2]", "This operation cannot be read."),
            problem(
              "europe",
              "config.operations[2].group_by",
              "Choose at least one column to group by.",
            ),
            problem("europe", "config.operations", "Something is wrong with the operations."),
          ],
        },
      },
    );

    const condition = screen.getByRole("group", { name: "Condition 2" });
    expect(condition).toHaveAccessibleDescription("Problem: There is no column 'nothing'.");
    expect(within(condition).getByRole("combobox", { name: "Column" })).toBeInvalid();
    expect(screen.getByRole("group", { name: "Condition 1" })).not.toHaveAccessibleDescription();

    const name = screen.getByRole("textbox", { name: "Name of the new column" });
    expect(name).toBeInvalid();
    expect(name).toHaveAccessibleDescription("Problem: Give the calculated column a name.");
    expect(screen.getByRole("textbox", { name: "Calculation" })).toHaveAccessibleDescription(
      /Problem: The calculation ends too early\.$/,
    );

    expect(operation("Operation 3: Group and sum")).toHaveAccessibleDescription(
      "Problem: This operation cannot be read.",
    );
    expect(screen.getByRole("group", { name: "Group by" })).toHaveAccessibleDescription(
      /Problem: Choose at least one column to group by\.$/,
    );
    expect(screen.getByRole("group", { name: "Operations" })).toHaveAccessibleDescription(
      /Problem: Something is wrong with the operations\.$/,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

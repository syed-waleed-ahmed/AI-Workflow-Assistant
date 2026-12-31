import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { StepOf, ToolField, WorkflowStep } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { problem, serveBuilder, showStep, tools } from "@/test/builder";
import { errorResponse, jsonResponse } from "@/test/utils";

type Config = StepOf<"compute">["config"];

const COLUMNS = { sales: ["order_date", "region", "units", "unit_price"] };

/** Sales, then the calculation under test. */
const steps = (config: Partial<Config> = {}) =>
  [
    { id: "sales", name: "Sales", type: "get_data", needs: [], config: { source: "dataset" } },
    {
      id: "revenue",
      name: "Revenue",
      type: "compute",
      needs: [{ step: "sales" }],
      config: { input: "sales", tool: "", args: {}, ...config },
    },
  ] satisfies WorkflowStep[];

const show = (config: Partial<Config> = {}) =>
  showStep(steps(config), "revenue", { columns: COLUMNS });

const argsOf = (view: ReturnType<typeof show>) => (view.config() as Config).args;

const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

const kind = () => screen.getByRole("combobox", { name: "Kind of calculation" });

/** The picker once the calculations of the API are in it. */
async function loadedKind(): Promise<HTMLElement> {
  await within(kind()).findByRole("option", { name: "Development over time" });
  return kind();
}

/** The control or the group that a field of the API's description is shown as. */
function shownAs(field: ToolField): HTMLElement {
  switch (field.kind) {
    case "switch":
      return screen.getByRole("checkbox", { name: field.label });
    case "columns":
    case "metrics":
    case "filters":
    case "calculations":
      return screen.getByRole("group", {
        name: field.required ? `${field.label} required` : field.label,
      });
    default:
      return screen.getByLabelText(field.label);
  }
}

describe("the calculation of a compute step", () => {
  it("is one of those that the API describes, and its form follows the description", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = show();

    expect(optionsOf(kind())).toEqual(["Loading the calculations…"]);
    expect(optionsOf(await loadedKind())).toEqual([
      "Choose a calculation",
      ...tools.items.map((tool) => tool.title),
    ]);
    await user.selectOptions(kind(), "Development over time");

    expect(view.config()).toEqual({ input: "sales", tool: "time_series", args: {} });
    expect(kind()).toHaveAccessibleDescription(
      "One value per day, week, month, quarter or year, with the change.",
    );
    const described = tools.items.find((tool) => tool.name === "time_series");
    expect(described?.fields.map((field) => shownAs(field).tagName)).toEqual([
      "SELECT",
      "SELECT",
      "SELECT",
      "SELECT",
      "SELECT",
      "INPUT",
      "INPUT",
      "DIV",
      "DIV",
      "INPUT",
    ]);
    // The last one is the switch that leaves out a period the data covers only in part.
    expect(
      screen.getByRole("checkbox", { name: "Leave out unfinished periods" }),
    ).not.toBeChecked();
  });

  it("has a form for every calculation of the API, with a label for every setting", async () => {
    const user = userEvent.setup();
    serveBuilder();
    show();
    await loadedKind();

    for (const tool of tools.items) {
      await user.selectOptions(kind(), tool.title);
      expect(kind()).toHaveAccessibleDescription(tool.description);
      for (const field of tool.fields) {
        const shown = shownAs(field);
        expect(shown).toBeInTheDocument();
        // What the calculation cannot do without is said at the control itself.
        if (field.required && shown.tagName !== "DIV") expect(shown).toBeRequired();
        if (!field.required) expect(shown).not.toBeRequired();
      }
    }
  });

  it("stores each setting as the API reads it, and takes it out when it is emptied", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = show({ tool: "time_series" });
    await loadedKind();

    const date = screen.getByRole("combobox", { name: "Date column" });
    expect(optionsOf(date)).toEqual([
      "Choose a column",
      "order_date",
      "region",
      "units",
      "unit_price",
    ]);
    await user.selectOptions(date, "order_date");
    await user.selectOptions(screen.getByRole("combobox", { name: "Value" }), "units");

    // A choice shows what the calculation uses when nothing is chosen.
    const calculation = screen.getByRole("combobox", { name: "Calculation" });
    expect(calculation).toHaveValue("sum");
    expect(optionsOf(calculation)).toEqual([
      "Sum",
      "Average",
      "Median",
      "Smallest value",
      "Largest value",
      "Number of values",
      "Number of different values",
      "Standard deviation",
    ]);
    await user.selectOptions(calculation, "Average");
    const period = screen.getByRole("combobox", { name: "Period" });
    expect(period).toHaveValue("M");
    expect(period).toHaveAccessibleDescription("D: day, W: week, M: month, Q: quarter, Y: year.");
    await user.selectOptions(period, "W");

    const per = screen.getByRole("combobox", { name: "Per" });
    await user.selectOptions(per, "region");
    const window = screen.getByRole("spinbutton", { name: "Average over the last periods" });
    expect(window).toHaveAccessibleDescription("Empty: no rolling average.");
    await user.type(window, "3");
    expect(view.fields.at(-1)).toBe("config.args.rolling_window");
    expect(screen.getByRole("spinbutton", { name: "Periods to forecast" })).toHaveAttribute(
      "placeholder",
      "0",
    );

    expect(argsOf(view)).toEqual({
      date_column: "order_date",
      value_column: "units",
      agg: "mean",
      freq: "W",
      group_by: "region",
      rolling_window: 3,
    });

    await user.selectOptions(per, "Choose a column");
    await user.clear(window);
    expect(argsOf(view)).toEqual({
      date_column: "order_date",
      value_column: "units",
      agg: "mean",
      freq: "W",
    });
  });

  it("takes conditions and calculated columns, and offers a calculated column as a column", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = show({ tool: "time_series" });
    await loadedKind();

    const rows = screen.getByRole("group", { name: "Only rows where" });
    await user.click(within(rows).getByRole("button", { name: "Add a condition" }));
    expect(argsOf(view)).toEqual({ filters: [{ column: "", op: "eq", value: null }] });
    await user.click(within(rows).getByRole("button", { name: "Remove condition 1" }));
    expect(argsOf(view)).toEqual({});
    await waitFor(() =>
      expect(within(rows).getByRole("button", { name: "Add a condition" })).toHaveFocus(),
    );

    const calculated = screen.getByRole("group", { name: "Calculated columns" });
    expect(calculated).toHaveAccessibleDescription(
      "Added before the calculation. Numbers and columns with + - * / and brackets, such as price * quantity. A column name with spaces goes between backticks: `unit price`.",
    );
    await user.click(within(calculated).getByRole("button", { name: "Add a calculated column" }));
    const name = within(calculated).getByRole("textbox", { name: "Name of the new column" });
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, "revenue");
    await user.type(
      within(calculated).getByRole("textbox", { name: "Calculation" }),
      "units * unit_price",
    );

    expect(argsOf(view)).toEqual({
      derived: [{ name: "revenue", expression: "units * unit_price" }],
    });
    expect(optionsOf(screen.getByRole("combobox", { name: "Value" }))).toEqual([
      "Choose a column",
      "order_date",
      "region",
      "units",
      "unit_price",
      "revenue",
    ]);
  });

  it("takes lists, a text, a yes or no and a number", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = show({ tool: "aggregate" });
    await loadedKind();

    const calculate = screen.getByRole("group", { name: "Calculate required" });
    await user.click(within(calculate).getByRole("button", { name: "Add a calculation" }));
    await user.selectOptions(
      within(calculate).getByRole("combobox", { name: "Of the column" }),
      "units",
    );
    const per = screen.getByRole("group", { name: "Per" });
    expect(per).toHaveAccessibleDescription("Empty: one overall result.");
    await user.selectOptions(within(per).getByRole("combobox", { name: "Add a column" }), "region");

    const sort = screen.getByRole("textbox", { name: "Sort by" });
    expect(sort).toHaveAccessibleDescription(
      "The name of a column of the result, such as sum_sales.",
    );
    await user.type(sort, "sum_units");
    // Ticked, because that is what the calculation does when nothing is said.
    const largest = screen.getByRole("checkbox", { name: "Largest first" });
    expect(largest).toBeChecked();
    await user.click(largest);
    const most = screen.getByRole("spinbutton", { name: "At most" });
    expect(most).toHaveAttribute("placeholder", "20");
    await user.type(most, "5");

    expect(argsOf(view)).toEqual({
      metrics: [{ column: "units", agg: "sum" }],
      group_by: ["region"],
      sort_by: "sum_units",
      descending: false,
      top_n: 5,
    });

    await user.click(within(per).getByRole("button", { name: "Remove region" }));
    await user.clear(sort);
    expect(argsOf(view)).toEqual({
      metrics: [{ column: "units", agg: "sum" }],
      descending: false,
      top_n: 5,
    });
  });

  it("takes dates", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = show({ tool: "compare_periods" });
    const { container } = view;
    await loadedKind();

    const first = screen.getByLabelText("Earlier period, first day");
    expect(first).toHaveAttribute("type", "date");
    expect(first).toBeRequired();
    await user.type(first, "2026-01-01");
    await user.type(screen.getByLabelText("Earlier period, last day"), "2026-01-31");

    expect(argsOf(view)).toEqual({ period_a_start: "2026-01-01", period_a_end: "2026-01-31" });
    expect(await axe(container)).toHaveNoViolations();
  });

  it("keeps the settings that another calculation has too", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const filters = [{ column: "region", op: "eq", value: "Europe" }];
    const view = show({
      tool: "time_series",
      args: { date_column: "order_date", value_column: "units", rolling_window: 3, filters },
    });

    await user.selectOptions(await loadedKind(), "Unusual periods");

    expect(view.config()).toEqual({
      input: "sales",
      tool: "time_anomalies",
      args: { date_column: "order_date", value_column: "units", filters },
    });
    expect(screen.getByRole("combobox", { name: "Date column" })).toHaveValue("order_date");
    expect(
      screen.queryByRole("spinbutton", { name: "Average over the last periods" }),
    ).not.toBeInTheDocument();
  });

  it("shows a calculation that this server does not have under the name it was saved with", async () => {
    serveBuilder();
    show({ tool: "old_calculation", args: { column: "units" } });

    await loadedKind();
    expect(kind()).toHaveValue("old_calculation");
    expect(within(kind()).getByRole("option", { name: "old_calculation" })).toBeInTheDocument();
    expect(kind()).not.toHaveAccessibleDescription();
  });

  it("offers to load the calculations again when that failed", async () => {
    const user = userEvent.setup();
    let fail = true;
    serveBuilder(undefined, {
      "GET /api/v1/workflows/tools": () =>
        fail ? errorResponse(500, "internal_error", "Something went wrong.") : jsonResponse(tools),
    });
    show();

    expect(await screen.findByText(/The calculations could not be loaded\./)).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("option", { name: "Development over time" }),
    ).toBeInTheDocument();
  });

  it("shows a problem at the setting that it is about, and above the settings when it fits none", async () => {
    serveBuilder();
    showStep(
      steps({
        tool: "time_series",
        args: { filters: [{ column: "nothing", op: "eq", value: 1 }] },
      }),
      "revenue",
      {
        columns: COLUMNS,
        problems: {
          errors: [
            problem("revenue", "config.tool", "Something about the kind of calculation."),
            problem("revenue", "config.args.value_column", "'value_column' is missing."),
            problem("revenue", "config.args.filters[0]", "There is no column 'nothing'."),
            problem("revenue", "config.args.not_a_setting", "'not_a_setting' does not exist."),
          ],
        },
      },
    );
    // The places of the problems follow the description of the calculation.
    const value = await screen.findByRole("combobox", { name: "Value" });

    expect(kind()).toBeInvalid();
    expect(kind()).toHaveAccessibleDescription(
      /Problem: Something about the kind of calculation\.$/,
    );
    expect(value).toBeInvalid();
    expect(value).toHaveAccessibleDescription("Problem: 'value_column' is missing.");
    expect(screen.getByRole("combobox", { name: "Date column" })).not.toBeInvalid();
    expect(screen.getByRole("group", { name: "Condition 1" })).toHaveAccessibleDescription(
      "Problem: There is no column 'nothing'.",
    );

    const loose = screen.getByText("'not_a_setting' does not exist.");
    const first = screen.getByRole("combobox", { name: "Date column" });
    expect(loose.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kind().compareDocumentPosition(loose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

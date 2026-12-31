import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { StepOf } from "@/lib/api/types";
import { connection, problem, serveBuilder, showStep } from "@/test/builder";
import { dataset, datasetSummary } from "@/test/fixtures";
import { errorResponse, jsonResponse } from "@/test/utils";

type Config = StepOf<"get_data">["config"];

const OTHER_DATASET = "22222222-2222-4222-8222-222222222222";

const sales = (config: Config): StepOf<"get_data">[] => [
  { id: "sales", name: "Sales", type: "get_data", needs: [], config },
];

const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

const source = () => screen.getByRole("combobox", { name: "Where the data comes from" });

describe("where a step gets its data", () => {
  it("offers the datasets that were uploaded and stores the one that is chosen", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = showStep(sales({ source: "dataset", dataset_id: null }), "sales");

    expect(optionsOf(source())).toEqual([
      "A dataset you uploaded",
      "The newest dataset with a name",
      "A file from the web",
      "A PostgreSQL query",
    ]);
    const picker = screen.getByRole("combobox", { name: "Dataset" });
    expect(optionsOf(picker)).toEqual(["Loading your datasets…"]);
    await within(picker).findByRole("option", { name: "sample_sales.csv" });
    expect(optionsOf(picker)).toEqual(["Choose a dataset", "sample_sales.csv"]);

    await user.selectOptions(picker, "sample_sales.csv");
    expect(view.config()).toEqual({ source: "dataset", dataset_id: datasetSummary.id });
    expect(picker).toHaveAccessibleDescription("2,400 rows × 11 columns");
  });

  it("says where to upload a dataset when there is none", async () => {
    serveBuilder(undefined, { "GET /api/v1/datasets": { items: [], total: 0 } });
    showStep(sales({ source: "dataset", dataset_id: null }), "sales");

    expect(await screen.findByText(/You have no dataset yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Upload one under Datasets" })).toHaveAttribute(
      "href",
      "/app/datasets",
    );
  });

  it("names a chosen dataset that the list does not reach, and says when it is gone", async () => {
    serveBuilder(undefined, {
      [`GET /api/v1/datasets/${OTHER_DATASET}`]: {
        ...dataset,
        id: OTHER_DATASET,
        name: "older.csv",
      },
    });
    const view = showStep(sales({ source: "dataset", dataset_id: OTHER_DATASET }), "sales");
    expect(await screen.findByRole("option", { name: "older.csv" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Dataset" })).toHaveValue(OTHER_DATASET);
    view.unmount();

    serveBuilder(undefined, {
      [`GET /api/v1/datasets/${OTHER_DATASET}`]: errorResponse(404, "not_found", "Not found."),
    });
    showStep(sales({ source: "dataset", dataset_id: OTHER_DATASET }), "sales");
    expect(
      await screen.findByRole("option", { name: "A dataset that no longer exists" }),
    ).toBeInTheDocument();
  });

  it("takes the newest dataset with a name that is typed", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = showStep(sales({ source: "dataset", dataset_id: datasetSummary.id }), "sales");

    await user.selectOptions(source(), "The newest dataset with a name");
    // Another source has other settings, so it starts empty.
    expect(view.config()).toEqual({ source: "newest_dataset", name: "" });
    expect(screen.queryByRole("combobox", { name: "Dataset" })).not.toBeInTheDocument();

    // The names of the datasets that exist are offered while typing.
    const name = await screen.findByRole("combobox", { name: "Name of the dataset" });
    const offered = document.getElementById(name.getAttribute("list") ?? "");
    expect([...(offered?.querySelectorAll("option") ?? [])].map((option) => option.value)).toEqual([
      "sample_sales.csv",
    ]);
    expect(name).toHaveAccessibleDescription(
      "Every run uses the dataset with this name that was uploaded last. Upload a new file under the same name, and the next run works on it.",
    );
    await user.type(name, "weekly_sales.csv");
    expect(view.config()).toEqual({ source: "newest_dataset", name: "weekly_sales.csv" });
    expect(view.fields.at(-1)).toBe("config.name");
  });

  it("reads a file from the web, with a connection only when the address needs a sign-in", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    const reports = connection("http", { name: "Reports server", summary: "reports.example.com" });
    served.state.connections = [reports, connection("slack")];
    const view = showStep(sales({ source: "dataset", dataset_id: null }), "sales");

    await user.selectOptions(source(), "A file from the web");
    expect(view.config()).toEqual({ source: "url", url: "", connection_id: null, sheet: "" });

    await user.type(
      screen.getByRole("textbox", { name: "Web address" }),
      "https://reports.example.com/sales.xlsx",
    );
    const connections = screen.getByRole("combobox", { name: "Connection" });
    await within(connections).findByRole("option", {
      name: "Reports server (reports.example.com)",
    });
    // Only connections of the kind that this source uses.
    expect(optionsOf(connections)).toEqual([
      "None: the address needs no sign-in",
      "Reports server (reports.example.com)",
    ]);
    await user.selectOptions(connections, "Reports server (reports.example.com)");
    await user.type(screen.getByRole("textbox", { name: "Sheet" }), "2026");

    expect(view.config()).toEqual({
      source: "url",
      url: "https://reports.example.com/sales.xlsx",
      connection_id: reports.id,
      sheet: "2026",
    });
    expect(screen.getByRole("textbox", { name: "Sheet" })).toHaveAccessibleDescription(
      "Only for a workbook with several sheets: the name of the one to read.",
    );
  });

  it("runs a PostgreSQL query, and says where to add the connection when there is none", async () => {
    const user = userEvent.setup();
    serveBuilder();
    const view = showStep(sales({ source: "dataset", dataset_id: null }), "sales");

    await user.selectOptions(source(), "A PostgreSQL query");
    expect(view.config()).toEqual({ source: "postgresql", connection_id: null, sql: "" });

    expect(await screen.findByText(/You have no PostgreSQL connection yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add one under Connections" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
    await user.type(screen.getByRole("textbox", { name: "SQL query" }), "select 1");
    expect(view.config()).toEqual({ source: "postgresql", connection_id: null, sql: "select 1" });
  });

  it("says when the chosen connection is of another kind or is gone", async () => {
    const served = serveBuilder();
    const slack = connection("slack", { name: "Sales channel" });
    served.state.connections = [slack];
    const view = showStep(
      sales({ source: "postgresql", connection_id: slack.id, sql: "select 1" }),
      "sales",
    );
    expect(
      await screen.findByRole("option", { name: "Sales channel (a Slack connection)" }),
    ).toBeInTheDocument();
    view.unmount();

    served.state.connections = [];
    showStep(sales({ source: "postgresql", connection_id: slack.id, sql: "select 1" }), "sales");
    expect(
      await screen.findByRole("option", { name: "A connection that no longer exists" }),
    ).toBeInTheDocument();
  });

  it("offers to load the connections again when that failed", async () => {
    const user = userEvent.setup();
    let fail = true;
    const postgres = connection("postgresql", { name: "Warehouse" });
    serveBuilder(undefined, {
      "GET /api/v1/connections": () =>
        fail
          ? errorResponse(500, "internal_error", "Something went wrong.")
          : jsonResponse({ items: [postgres], total: 1 }),
    });
    showStep(sales({ source: "postgresql", connection_id: null, sql: "" }), "sales");

    expect(await screen.findByText(/Your connections could not be loaded\./)).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: "Warehouse" })).toBeInTheDocument();
  });

  it("shows a problem at the setting that it is about", () => {
    serveBuilder();
    showStep(sales({ source: "dataset", dataset_id: null }), "sales", {
      problems: {
        errors: [problem("sales", "config.dataset_id", "Choose the dataset of 'Sales'.")],
      },
    });

    const picker = screen.getByRole("combobox", { name: "Dataset" });
    expect(picker).toBeInvalid();
    expect(picker).toHaveAccessibleDescription("Problem: Choose the dataset of 'Sales'.");
    expect(source()).not.toBeInvalid();
  });
});

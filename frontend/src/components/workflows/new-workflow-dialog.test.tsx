import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemplateList } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { router } from "@/test/next-navigation";
import { errorResponse, jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { workflowSummary } from "@/test/workflow-fixtures";
import templatesJson from "@/test/workflow-templates.json";
import { NewWorkflowDialog } from "./new-workflow-dialog";

/** The templates as `GET /workflows/templates` of the API lists them. */
const templates = templatesJson as TemplateList;

function template(id: string) {
  const found = templates.items.find((item) => item.id === id);
  if (!found) throw new Error(`No template ${id}`);
  return found;
}

function serve(overrides: Record<string, Route> = {}) {
  const api = mockApi({
    "GET /api/v1/workflows/templates": templates,
    "POST /api/v1/workflows": ({ body }) => {
      const sent = body as { name: string; definition?: unknown };
      return jsonResponse(
        {
          ...workflowSummary({ id: "new", name: sent.name, published_version: null }),
          definition: sent.definition ?? { format: 1, steps: [] },
          problems: { errors: [], warnings: [] },
        },
        201,
      );
    },
    ...overrides,
  });
  return { created: () => api.calls.filter((call) => call.method === "POST") };
}

async function show() {
  const onOpenChange = vi.fn();
  renderWithClient(<NewWorkflowDialog open onOpenChange={onOpenChange} />);
  const dialog = await screen.findByRole("dialog", { name: "New workflow" });
  const option = (name: string) => within(dialog).findByRole("radio", { name });
  return { dialog, option, name: within(dialog).getByLabelText("Name"), onOpenChange };
}

beforeEach(() => router.push.mockReset());

describe("NewWorkflowDialog", () => {
  it("offers an empty workflow and every template, with its steps and what is left to set", async () => {
    serve();
    const { dialog, option, name } = await show();

    // The name can be written while the templates load.
    expect(name).toHaveFocus();
    expect(await option("An empty workflow")).toBeChecked();
    for (const item of templates.items) {
      expect(await option(item.name)).toHaveAccessibleDescription(
        expect.stringContaining(item.description),
      );
    }
    expect(within(dialog).getAllByRole("radio")).toHaveLength(templates.items.length + 1);
    expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();

    // A message needs a connection that only its owner can choose.
    expect(await option("Alert when monthly revenue drops")).toHaveAccessibleDescription(
      expect.stringContaining(
        "Steps: Get data, Compute, Condition, Approval, Send a message. " +
          "Before it can be published: Choose the Slack connection of 'Send the alert'. " +
          "A test runs without it.",
      ),
    );
    // One that sends nothing is complete.
    expect(await option("Check new data before it is used")).toHaveAccessibleDescription(
      expect.stringContaining(
        "Steps: Get data, Compute, Condition, Approval, Compute. It can be published as it is.",
      ),
    );
    // Only the one with an analysis uses the daily allowance.
    const counted = "Every run counts as one analysis of your daily allowance, in a test too.";
    expect(
      await option("Send a report only when its figures are checked"),
    ).toHaveAccessibleDescription(expect.stringContaining(counted));
    expect(dialog.textContent.split(counted)).toHaveLength(2);

    expect(dialog).toHaveTextContent("A template reads the newest dataset named sample_sales.");
    expect(within(dialog).getByRole("link", { name: "Datasets" })).toHaveAttribute(
      "href",
      "/app/datasets",
    );
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it("makes the workflow of a template under its name and opens it", async () => {
    const user = userEvent.setup();
    const { created } = serve();
    const { dialog, option, name, onOpenChange } = await show();
    const chosen = template("quality_gate");

    await user.click(await option(chosen.name));
    expect(name).toHaveValue(chosen.name);
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/workflows/new"));
    expect(created()).toHaveLength(1);
    expect(created()[0]?.body).toEqual({
      name: chosen.name,
      description: chosen.description,
      definition: chosen.definition,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("lets the name follow the choice until the person writes their own", async () => {
    const user = userEvent.setup();
    const { created } = serve();
    const { dialog, option, name } = await show();
    const alert = template("revenue_drop_alert");
    const totals = template("totals_per_group");

    await user.click(await option(alert.name));
    expect(name).toHaveValue(alert.name);
    await user.click(await option(totals.name));
    expect(name).toHaveValue(totals.name);
    // Back to an empty workflow, a suggested name goes too.
    await user.click(await option("An empty workflow"));
    expect(name).toHaveValue("");

    await user.type(name, "Monday check");
    await user.click(await option(alert.name));
    expect(name).toHaveValue("Monday check");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    await waitFor(() => expect(created()).toHaveLength(1));
    expect(created()[0]?.body).toEqual({
      name: "Monday check",
      description: alert.description,
      definition: alert.definition,
    });
  });

  it("asks for a name before a template is created", async () => {
    const user = userEvent.setup();
    const { created } = serve();
    const { dialog, option, name } = await show();

    await user.click(await option("Send the totals per region"));
    await user.clear(name);
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await within(dialog).findByText("Enter a name.")).toBeInTheDocument();
    expect(created()).toHaveLength(0);
    // The choice stays, and the name is not filled in again behind the person's back.
    expect(await option("Send the totals per region")).toBeChecked();
    expect(name).toHaveValue("");
  });

  it("says that the templates are loading and still takes an empty workflow", async () => {
    const user = userEvent.setup();
    const { created } = serve({
      "GET /api/v1/workflows/templates": () => new Promise<Response>(() => undefined),
    });
    const { dialog, name } = await show();

    expect(await within(dialog).findByRole("status")).toHaveTextContent("Loading the templates…");
    expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
    await user.type(name, "Stock check{Enter}");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/workflows/new"));
    expect(created()[0]?.body).toEqual({ name: "Stock check" });
  });

  it("starts an empty workflow when the templates cannot be loaded", async () => {
    const user = userEvent.setup();
    const { created } = serve({
      "GET /api/v1/workflows/templates": errorResponse(
        500,
        "internal_error",
        "Something went wrong on our side.",
      ),
    });
    const { dialog, name } = await show();

    expect(
      await within(dialog).findByText(
        "The templates could not be loaded. You can start with an empty workflow.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
    expect(within(dialog).queryByRole("link", { name: "Datasets" })).not.toBeInTheDocument();
    await user.type(name, "Stock check{Enter}");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/workflows/new"));
    expect(created()[0]?.body).toEqual({ name: "Stock check" });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

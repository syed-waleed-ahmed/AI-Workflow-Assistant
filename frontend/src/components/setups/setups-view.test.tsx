import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { AnalystSetup, SetupOptions, SetupRequest } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import {
  emptyResponse,
  errorResponse,
  jsonResponse,
  mockApi,
  renderWithClient,
  type Route,
} from "@/test/utils";
import { SetupsView } from "./setups-view";

const OPTIONS: SetupOptions = {
  tools: [
    { name: "aggregate", title: "Totals and rankings", description: "Sum, average or count." },
    { name: "time_series", title: "Development over time", description: "One value per period." },
    { name: "data_quality", title: "Data quality", description: "Missing values and duplicates." },
  ],
  max_rounds: 5,
  max_tool_calls: 16,
  instructions_max: 1200,
  max_setups: 20,
};
const INSTRUCTIONS = "Revenue means the column net_amount.\nWrite for a sales manager.";

function setup(changes: Partial<AnalystSetup> = {}): AnalystSetup {
  return {
    id: "setup-1",
    name: "Monthly review",
    instructions: INSTRUCTIONS,
    tools: null,
    max_rounds: null,
    max_tool_calls: null,
    created_at: "2026-12-30T09:00:00Z",
    updated_at: "2026-12-30T09:00:00Z",
    ...changes,
  };
}

/** An API with the set-ups of one account. A new one is stored as the API stores it. */
function serve(first: AnalystSetup[], more: Record<string, Route> = {}, workflows = true) {
  const state = { items: first };
  const api = mockApi({
    "GET /api/v1/auth/me": { ...account, workflows_enabled: workflows },
    "GET /api/v1/setups": () => jsonResponse({ items: state.items, total: state.items.length }),
    "GET /api/v1/setups/options": OPTIONS,
    "POST /api/v1/setups": ({ body }) => {
      const made = setup({ id: `new-${state.items.length + 1}`, ...(body as SetupRequest) });
      state.items = [...state.items, made];
      return jsonResponse(made, 201);
    },
    ...more,
  });
  const sent = (method: string) => api.calls.filter((call) => call.method === method);
  return { state, api, sent };
}

const show = () =>
  renderWithClient(
    <main>
      <SetupsView />
    </main>,
  );

const rowOf = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li")!;

/** The button for a new set-up in an empty list. Until the list is there it is in the header. */
const newInEmptyList = async () => {
  await screen.findByRole("heading", { name: "No set-ups yet" });
  return screen.getByRole("button", { name: "New set-up" });
};

describe("SetupsView", () => {
  it("lists each set-up with its instructions and what it limits", async () => {
    serve([
      setup(),
      setup({
        id: "setup-2",
        name: "Quality check",
        instructions: "",
        tools: ["data_quality", "aggregate"],
        max_rounds: 1,
        max_tool_calls: 4,
      }),
    ]);
    const { container } = show();

    const review = await rowOf("Monthly review");
    expect(review).toHaveTextContent("Revenue means the column net_amount.");
    expect(review).not.toHaveTextContent("Limited to");
    const quality = await rowOf("Quality check");
    expect(quality).toHaveTextContent("No instructions.");
    await waitFor(() =>
      expect(quality).toHaveTextContent("Limited to 2 of 3 tools · 1 round · 4 computations"),
    );
    for (const name of ["Change", "Delete set-up"]) {
      expect(within(quality).getByRole("button", { name: `${name}: Quality check` })).toBeEnabled();
    }
    expect(screen.getAllByRole("button", { name: "New set-up" })).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("says what a set-up is for when there is none, and offers a new one once", async () => {
    serve([]);
    const { container } = show();
    expect(await screen.findByRole("heading", { name: "No set-ups yet" })).toBeVisible();
    expect(screen.getByText(/A set-up holds what you would otherwise repeat/)).toBeVisible();
    expect(screen.getAllByRole("button", { name: "New set-up" })).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows an error with another try when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve([], {
      "GET /api/v1/setups": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [setup()], total: 1 }),
    });
    show();
    expect(await screen.findByText("Your set-ups could not be loaded")).toBeVisible();
    fails = false;
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("heading", { level: 2, name: "Monthly review" })).toBeVisible();
  });

  it("creates a set-up from its name, its instructions, the ticked tools and the limits", async () => {
    const user = userEvent.setup();
    const { sent } = serve([]);
    const { container } = show();
    await user.click(await newInEmptyList());
    const dialog = await screen.findByRole("dialog", { name: "New set-up" });
    const form = within(dialog);
    expect(form.getByLabelText("Name")).toHaveFocus();
    expect(await axe(container.ownerDocument.body)).toHaveNoViolations();

    await user.type(form.getByLabelText("Name"), "Monthly review");
    await user.type(form.getByLabelText("Instructions"), "Write for a sales manager.");
    expect(dialog).toHaveTextContent("26 of 1,200 characters.");
    expect(form.getByRole("radio", { name: "Every tool" })).toBeChecked();
    await user.click(form.getByRole("radio", { name: "Only the tools I tick" }));
    const totals = await form.findByRole("checkbox", { name: "Totals and rankings" });
    expect(totals).toHaveAccessibleDescription("Sum, average or count.");
    await user.click(totals);
    await user.click(form.getByRole("checkbox", { name: "Data quality" }));
    await user.type(form.getByLabelText("Rounds of computations, at most"), "2");
    expect(form.getByLabelText("Computations, at most")).toHaveAccessibleDescription(
      "Every table or figure that a tool works out is one. Leave empty for the limit of this server, which is 16.",
    );
    await user.click(form.getByRole("button", { name: "Create set-up" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(sent("POST")[0]?.body).toEqual({
      name: "Monthly review",
      instructions: "Write for a sales manager.",
      tools: ["aggregate", "data_quality"],
      max_rounds: 2,
      max_tool_calls: null,
    });
    const row = await rowOf("Monthly review");
    expect(row).toHaveTextContent("Limited to 2 of 3 tools · 2 rounds");
    // The button for a new one has moved from the empty list into the header, and has the focus.
    expect(screen.getByRole("button", { name: "New set-up" })).toHaveFocus();
  });

  it("says what is missing before anything is sent", async () => {
    const user = userEvent.setup();
    const { sent } = serve([]);
    show();
    await user.click(await newInEmptyList());
    const form = within(await screen.findByRole("dialog"));
    const save = form.getByRole("button", { name: "Create set-up" });

    await user.click(save);
    expect(form.getByLabelText("Name")).toHaveAccessibleDescription(/Enter a name\./);

    await user.type(form.getByLabelText("Name"), "Empty");
    await user.click(save);
    expect(
      await form.findByText("A set-up needs instructions, a choice of tools or a limit."),
    ).toBeVisible();

    await user.click(form.getByRole("radio", { name: "Only the tools I tick" }));
    await user.click(save);
    expect(await form.findByText("Tick at least one tool, or allow every tool.")).toBeVisible();
    await user.click(form.getByRole("radio", { name: "Every tool" }));

    await user.type(form.getByLabelText("Rounds of computations, at most"), "6");
    await user.click(save);
    expect(form.getByLabelText("Rounds of computations, at most")).toHaveAccessibleDescription(
      /This server allows at most 5 rounds\./,
    );
    expect(sent("POST")).toHaveLength(0);
  });

  it("puts what the API refuses at the field it names, and keeps what was typed", async () => {
    const user = userEvent.setup();
    serve([], {
      "POST /api/v1/setups": errorResponse(422, "validation_error", "The request is not valid.", [
        { field: "name", message: "Value error, The name of a set-up has at most 80 characters." },
        {
          field: "",
          message: "Value error, A set-up needs instructions, a choice of tools or a limit.",
        },
      ]),
    });
    show();
    await user.click(await newInEmptyList());
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("Name"), "Review");
    await user.type(form.getByLabelText("Instructions"), "Be brief.");
    await user.click(form.getByRole("button", { name: "Create set-up" }));

    const name = form.getByLabelText("Name");
    await waitFor(() =>
      expect(name).toHaveAccessibleDescription(/^The name of a set-up has at most 80 characters\./),
    );
    expect(name).toHaveFocus();
    expect(
      form.getByText("A set-up needs instructions, a choice of tools or a limit."),
    ).toBeVisible();
    expect(form.getByLabelText("Instructions")).toHaveValue("Be brief.");
  });

  it("changes a set-up as a whole", async () => {
    const user = userEvent.setup();
    const before = setup({ tools: ["aggregate"], max_tool_calls: 6 });
    const { state, sent } = serve([before], {
      "PUT /api/v1/setups/setup-1": ({ body }) => {
        state.items = [{ ...before, ...(body as SetupRequest) }];
        return jsonResponse(state.items[0]);
      },
    });
    show();
    const row = await rowOf("Monthly review");
    await user.click(within(row).getByRole("button", { name: "Change: Monthly review" }));
    const dialog = await screen.findByRole("dialog", { name: "Change set-up" });
    const form = within(dialog);
    expect(dialog).toHaveTextContent("Analyses that were started with this set-up keep the copy");
    expect(form.getByLabelText("Instructions")).toHaveValue(INSTRUCTIONS);
    expect(await form.findByRole("checkbox", { name: "Totals and rankings" })).toBeChecked();
    expect(form.getByLabelText("Computations, at most")).toHaveValue("6");

    await user.clear(form.getByLabelText("Name"));
    await user.type(form.getByLabelText("Name"), "Quarterly review");
    await user.click(form.getByRole("radio", { name: "Every tool" }));
    await user.clear(form.getByLabelText("Computations, at most"));
    await user.click(form.getByRole("button", { name: "Save set-up" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(sent("PUT")[0]?.body).toEqual({
      name: "Quarterly review",
      instructions: INSTRUCTIONS,
      tools: null,
      max_rounds: null,
      max_tool_calls: null,
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "Quarterly review" }),
    ).toBeVisible();
  });

  it("asks before it deletes, and names the workflows that lose it", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve([setup()], {
      "GET /api/v1/setups/setup-1/uses": {
        workflows: [
          { workflow_id: "w-1", name: "Monthly orders", in_draft: true, in_published: true },
          { workflow_id: "w-2", name: "Stock check", in_draft: true, in_published: false },
          { workflow_id: "w-3", name: "Weekly sales", in_draft: false, in_published: true },
        ],
      },
      "DELETE /api/v1/setups/setup-1": () => {
        state.items = [];
        return emptyResponse();
      },
    });
    show();
    const row = await rowOf("Monthly review");
    await user.click(within(row).getByRole("button", { name: "Delete set-up: Monthly review" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this set-up?" });
    expect(dialog).toHaveTextContent("Analyses that were started with it keep the copy they took");
    expect(await within(dialog).findByText("3 workflows name it:")).toBeVisible();
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Monthly orders, in its published version and its draft",
      "Stock check, in its draft, which is not published",
      "Weekly sales, in its published version",
    ]);
    expect(dialog).toHaveTextContent(
      "A run fails at the step with this set-up until you choose another one there, or none",
    );
    // The names are part of what a screen reader says when the question opens.
    expect(dialog).toHaveAccessibleDescription(/Monthly orders/);
    expect(await axe(dialog)).toHaveNoViolations();
    expect(sent("DELETE")).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Delete set-up" }));
    expect(await screen.findByRole("heading", { name: "No set-ups yet" })).toBeVisible();
    expect(sent("DELETE")).toHaveLength(1);
  });

  it("says so when no workflow names the set-up, or only a draft does", async () => {
    const user = userEvent.setup();
    const uses = { workflows: [] as object[] };
    serve([setup()], { "GET /api/v1/setups/setup-1/uses": () => jsonResponse(uses) });
    show();
    const row = await rowOf("Monthly review");
    const button = within(row).getByRole("button", { name: "Delete set-up: Monthly review" });
    await user.click(button);
    let dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText("No workflow names it.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // Asked again every time: a workflow was saved with this set-up in the meantime.
    uses.workflows = [
      { workflow_id: "w-2", name: "Stock check", in_draft: true, in_published: false },
    ];
    await user.click(button);
    dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText("One workflow names it:")).toBeVisible();
    expect(dialog).toHaveTextContent("Stock check, in its draft, which is not published");
    expect(dialog).toHaveTextContent(
      "A draft cannot be published until its step has another set-up, or none.",
    );
  });

  it("still warns when the workflows cannot be named", async () => {
    const user = userEvent.setup();
    serve([setup()], {
      "GET /api/v1/setups/setup-1/uses": () =>
        errorResponse(500, "internal_error", "Something went wrong."),
    });
    show();
    const row = await rowOf("Monthly review");
    await user.click(within(row).getByRole("button", { name: "Delete set-up: Monthly review" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      await within(dialog).findByText(/A workflow step that names it fails until you choose/),
    ).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Delete set-up" })).toBeEnabled();
  });

  it("does not speak of workflows on a server without them, and does not ask for them", async () => {
    const user = userEvent.setup();
    const { api } = serve([setup()], {}, false);
    show();
    const row = await rowOf("Monthly review");
    await user.click(within(row).getByRole("button", { name: "Delete set-up: Monthly review" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Analyses that were started with it keep the copy they took");
    expect(dialog).not.toHaveTextContent("workflow");
    expect(api.calls.filter((call) => call.path.endsWith("/uses"))).toHaveLength(0);
  });
});

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import {
  narrowScreen,
  PATH,
  serveBuilder,
  showBuilder,
  stepButton,
  wideScreen,
  workflow,
} from "@/test/builder";
import { errorResponse } from "@/test/utils";

const SAVE = { timeout: 3000 };

describe("the page of a workflow", () => {
  it("says that the workflow is loading, and then shows it with the way back", async () => {
    serveBuilder();
    showBuilder();

    expect(screen.getByText("Loading the workflow")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Weekly sales check" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Workflows" })).toHaveAttribute(
      "href",
      "/app/workflows",
    );
    expect(screen.getByRole("textbox", { name: "Name of the workflow" })).toHaveValue(
      "Weekly sales check",
    );
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
      "Tells sales when revenue drops.",
    );
    expect(screen.getByText("Saved")).toBeInTheDocument();
    for (const name of ["Undo", "Redo", "Test", "Publish", "Run"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("says that a workflow does not exist, with the way back to the list", async () => {
    serveBuilder(workflow(), {
      [`GET ${PATH}`]: errorResponse(404, "not_found", "Workflow not found."),
    });
    showBuilder();

    expect(await screen.findByRole("heading", { name: "Workflow not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to workflows" })).toHaveAttribute(
      "href",
      "/app/workflows",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers to try again when the workflow could not be loaded", async () => {
    const served = serveBuilder(workflow(), {
      [`GET ${PATH}`]: errorResponse(500, "internal_error", "Something went wrong."),
    });
    showBuilder();

    expect(
      await screen.findByRole("heading", { name: "The workflow could not be loaded" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(served.sent("PATCH")).toHaveLength(0);
  });
});

describe("the header of the builder", () => {
  it("renames the workflow in place and saves the name by itself", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const name = await screen.findByRole("textbox", { name: "Name of the workflow" });
    await user.clear(name);
    // An empty name is never sent: the last one stays until there is a new one.
    expect(
      screen.getByText(
        "A workflow needs a name. Until you type one, it stays “Weekly sales check”.",
      ),
    ).toBeInTheDocument();
    expect(name).toHaveAccessibleDescription(/A workflow needs a name/);
    await user.type(name, "Monthly revenue alert");

    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(served.saves()[0]).toEqual({ revision: 3, name: "Monthly revenue alert" });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Monthly revenue alert");
  });

  it("keeps the name when the field is left empty", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const name = await screen.findByRole("textbox", { name: "Name of the workflow" });
    await user.clear(name);
    await user.tab();

    expect(name).toHaveValue("Weekly sales check");
    expect(screen.queryByText(/A workflow needs a name/)).not.toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(served.sent("PATCH")).toHaveLength(0);
  });

  it("saves the description", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const description = await screen.findByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "For the sales team.");

    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(served.saves()[0]).toEqual({ revision: 3, description: "For the sales team." });
  });

  it("says which version runs use, and that nothing has changed since", async () => {
    serveBuilder();
    showBuilder();

    expect(await screen.findByText("Version 2")).toBeInTheDocument();
    expect(
      screen.getByText("Runs use version 2. Nothing has changed since it was published."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run" })).toHaveAccessibleDescription(
      "Runs use version 2. Nothing has changed since it was published.",
    );
    // There is nothing to publish, and the button says so without leaving the keyboard's reach.
    expect(screen.getByRole("button", { name: "Publish" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("offers no run before the workflow is published", async () => {
    serveBuilder(workflow({ published_version: null, has_unpublished_changes: true }));
    showBuilder();

    expect(await screen.findByText("Draft")).toBeInTheDocument();
    expect(
      screen.getByText("Not published yet. Only a published workflow can run."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("button", { name: "Test" })).toHaveAccessibleDescription(
      "A test runs this draft with real data and sends nothing.",
    );
  });
});

describe("the builder for a screen reader", () => {
  it("has no accessibility problems with the settings of a step open in the list", async () => {
    narrowScreen();
    const user = userEvent.setup();
    serveBuilder();
    const { container } = showBuilder();

    await user.click(await stepButton("Notify"));
    expect(
      await screen.findByRole("heading", { level: 3, name: "Settings of Notify" }),
    ).toBeInTheDocument();
    await screen.findByRole("option", { name: "Choose a connection" });

    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no accessibility problems with the settings beside the list", async () => {
    wideScreen();
    serveBuilder();
    const { container } = showBuilder();

    const settings = await screen.findByRole("region", { name: "Settings of the step" });
    expect(within(settings).getByRole("heading", { level: 2, name: "Sales" })).toBeInTheDocument();
    await within(settings).findByRole("option", { name: "sample_sales.csv" });

    expect(await axe(container)).toHaveNoViolations();
  });
});

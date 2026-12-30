import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PATH, serveBuilder, showBuilder, workflow, workflowOf } from "@/test/builder";
import { trigger } from "@/test/triggers";

describe("the triggers of a workflow in the builder", () => {
  it("opens them from the header, and suggests the dataset that a step waits for", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(
      workflowOf([
        {
          id: "sales",
          name: "Sales",
          type: "get_data",
          needs: [],
          config: { source: "newest_dataset", name: "Weekly sales" },
        },
      ]),
    );
    served.state.triggers = [trigger("schedule")];
    showBuilder();

    await user.click(await screen.findByRole("button", { name: "Triggers, 1 switched on" }));
    const dialog = await screen.findByRole("dialog", { name: "Triggers" });
    expect(await within(dialog).findByRole("heading", { level: 3 })).toHaveTextContent(
      "Every Monday at 09:00 (Europe/Rome)",
    );

    await user.click(within(dialog).getByRole("button", { name: "Add a trigger" }));
    const form = await screen.findByRole("dialog", { name: "New trigger" });
    await user.click(within(form).getByRole("radio", { name: /^The upload of a dataset/ }));
    expect(within(form).getByLabelText("Name of the dataset")).toHaveValue("Weekly sales");
  });

  it("asks the API for none while the workflow has never been published", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(
      workflow({ published_version: null, last_run: null, has_unpublished_changes: true }),
    );
    showBuilder();

    await user.click(await screen.findByRole("button", { name: "Triggers" }));
    const dialog = await screen.findByRole("dialog", { name: "Triggers" });
    expect(within(dialog).getByText(/This workflow is not published yet/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Add a trigger" })).toBeNull();
    expect(served.sent("GET", `${PATH}/triggers`)).toHaveLength(0);
  });
});

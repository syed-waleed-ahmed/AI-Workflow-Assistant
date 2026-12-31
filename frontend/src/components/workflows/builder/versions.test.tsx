import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { WorkflowDefinition, WorkflowStep } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { PATH, serveBuilder, showBuilder, stepNames, workflow } from "@/test/builder";
import { errorResponse, type Route } from "@/test/utils";
import { definition } from "@/test/workflow-fixtures";

const SAVE = { timeout: 3000 };
const NOW = definition.steps as WorkflowStep[];
const STEPS = ["Sales", "Revenue", "Big drop", "Approve", "Notify"];

/** Version 1: without the approval, and with another limit for the drop. */
const FIRST: WorkflowDefinition = {
  format: 1,
  steps: [
    NOW[0]!,
    NOW[1]!,
    { ...NOW[2]!, config: { ...NOW[2]!.config, value: -20 } } as WorkflowStep,
    { ...NOW[4]!, needs: [{ step: "big_drop", branch: "yes" }] } as WorkflowStep,
  ],
};

/** The versions of the fixture workflow: two, of which runs use the second. */
function versions(more: Record<string, Route> = {}): Record<string, Route> {
  return {
    [`GET ${PATH}/versions`]: {
      items: [
        { number: 2, created_at: "2026-12-30T10:00:00Z" },
        { number: 1, created_at: "2026-12-29T09:00:00Z" },
      ],
    },
    // As the API sends it: with what it fills in where a form left something out.
    [`GET ${PATH}/versions/2`]: {
      number: 2,
      created_at: "2026-12-30T10:00:00Z",
      definition: {
        format: 1,
        steps: NOW.map((step) => ({ ...step, config: { ...step.config, connection_id: null } })),
      },
    },
    [`GET ${PATH}/versions/1`]: {
      number: 1,
      created_at: "2026-12-29T09:00:00Z",
      definition: FIRST,
    },
    ...more,
  };
}

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Versions" }));
  return screen.findByRole("dialog", { name: "Versions" });
};

const rows = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("list"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

describe("the versions of a workflow", () => {
  it("shows the steps of the version that runs use, and that the draft has them", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(undefined, versions());
    const { container } = showBuilder();

    // Nothing is asked for until the dialog is opened.
    await screen.findByRole("button", { name: "Versions" });
    expect(served.sent("GET", `${PATH}/versions`)).toHaveLength(0);

    const dialog = await open(user);
    expect(dialog).toHaveTextContent("Runs use version 2, the newest one.");
    const select = within(dialog).getByRole("combobox", { name: "Version" });
    await within(select).findByRole("option", { name: /^Version 1, published / });
    expect(select).toHaveValue("2");
    expect(
      await within(dialog).findByRole("heading", { name: "Steps of version 2" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(rows(dialog)).toEqual([
        "1Sales · Get data",
        "2Revenue · Compute",
        "3Big drop · Condition",
        "4Approve · Approval",
        "5Notify · Send a message",
      ]),
    );
    expect(dialog).toHaveTextContent("The draft has these steps as they are here.");
    expect(within(dialog).queryByRole("button", { name: "Bring back as draft" })).toBeNull();
    expect(await axe(container.ownerDocument.body)).toHaveNoViolations();

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Versions" })).toHaveFocus();
  });

  it("says how an older version differs from the draft, and brings it back", async () => {
    const user = userEvent.setup();
    const served = serveBuilder(undefined, versions());
    showBuilder();
    const dialog = await open(user);
    const select = within(dialog).getByRole("combobox", { name: "Version" });
    await within(select).findByRole("option", { name: /^Version 1, published / });
    await user.selectOptions(select, "1");

    await waitFor(() =>
      expect(rows(dialog)).toEqual([
        "1Sales · Get data",
        "2Revenue · Compute",
        "3Big drop · ConditionDifferent in the draft",
        "4Notify · Send a messageDifferent in the draft",
      ]),
    );
    expect(dialog).toHaveTextContent(
      "2 steps are different in the draft and the draft has 1 step that this version does not have. Only in the draft: Approve.",
    );
    expect(dialog).toHaveTextContent("Undo takes that back");

    await user.click(within(dialog).getByRole("button", { name: "Bring back as draft" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await stepNames()).toEqual(["Sales", "Revenue", "Big drop", "Notify"]);
    expect(await screen.findByText("The draft has the steps of version 1 now.")).toBeVisible();
    // It is the draft that changed: runs go on with version 2 until it is published.
    expect(screen.getByText(/^Runs use version 2\. The changes made since then/)).toBeVisible();
    await waitFor(() => expect(served.state.workflow.definition).toEqual(FIRST), SAVE);
    expect(served.sent("POST", `${PATH}/publish`)).toHaveLength(0);

    // One change, which Undo takes back.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await stepNames()).toEqual(STEPS);
  });

  it("marks a step that the draft no longer has", async () => {
    const user = userEvent.setup();
    const shorter = workflow({
      definition: { format: 1, steps: NOW.slice(0, 2) },
      has_unpublished_changes: true,
    });
    serveBuilder(shorter, versions());
    showBuilder();
    const dialog = await open(user);
    await waitFor(() =>
      expect(rows(dialog).slice(2)).toEqual([
        "3Big drop · ConditionNot in the draft",
        "4Approve · ApprovalNot in the draft",
        "5Notify · Send a messageNot in the draft",
      ]),
    );
    expect(dialog).toHaveTextContent("3 steps are not in the draft.");
    expect(within(dialog).getByRole("button", { name: "Bring back as draft" })).toBeEnabled();
  });

  it("says when a version cannot be loaded, and tries again", async () => {
    const user = userEvent.setup();
    let fails = true;
    const routes = versions();
    const second = routes[`GET ${PATH}/versions/2`] as object;
    serveBuilder(
      undefined,
      versions({
        [`GET ${PATH}/versions/2`]: () =>
          fails
            ? errorResponse(500, "internal_error", "Something went wrong on our side.")
            : new Response(JSON.stringify(second), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
      }),
    );
    showBuilder();
    const dialog = await open(user);
    expect(await within(dialog).findByText(/Something went wrong on our side\./)).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Bring back as draft" })).toBeNull();

    fails = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows(dialog)).toHaveLength(5));
  });

  it("offers no versions for a workflow that was never published", async () => {
    serveBuilder(workflow({ published_version: null, has_unpublished_changes: true }));
    showBuilder();
    expect(await stepNames()).toEqual(STEPS);
    expect(screen.queryByRole("button", { name: "Versions" })).not.toBeInTheDocument();
  });
});

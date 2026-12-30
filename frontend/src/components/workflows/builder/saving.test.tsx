import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Workflow } from "@/lib/api/types";
import { queryKeys } from "@/lib/query/keys";
import { PATH, serveBuilder, showBuilder, workflow, type Served } from "@/test/builder";
import { errorResponse, jsonResponse } from "@/test/utils";
import { WORKFLOW_ID } from "@/test/workflow-fixtures";

const SAVE = { timeout: 3000 };
const BEFORE = "Tells sales when revenue drops.";
const REFUSED = "Something went wrong on our side. Please try again.";
const CONFLICT = "This workflow was changed somewhere else";

const description = () => screen.findByRole("textbox", { name: "Description" });
const name = () => screen.getByRole("textbox", { name: "Name of the workflow" });
const refusal = () => errorResponse(500, "internal_error", REFUSED);
/** What the header says on screen when the draft is not saved. */
const notSaved = () => screen.getByText("Not saved:").parentElement;

/** Somebody saves the workflow in another tab or window. */
function changeElsewhere(served: Served, changes: Partial<Workflow>): void {
  const current = served.state.workflow;
  served.state.workflow = { ...current, revision: current.revision + 1, ...changes };
}

describe("saving a draft", () => {
  it("happens by itself a moment after the last change, each time on top of the save before", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    await user.type(field, " Weekly.");
    // Not with every key.
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    expect(served.sent("PATCH")).toHaveLength(0);

    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(served.saves()[0]).toEqual({ revision: 3, description: `${BEFORE} Weekly.` });
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    await user.type(field, " On Mondays.");
    await waitFor(() => expect(served.saves()).toHaveLength(2), SAVE);
    expect(served.saves()[1]).toEqual({
      revision: 4,
      description: `${BEFORE} Weekly. On Mondays.`,
    });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("says why a draft is not saved, keeps what was typed and saves it on a new try", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.refusal = refusal();
    showBuilder();

    const field = await description();
    await user.type(field, " Weekly.");

    expect(await screen.findByText("Not saved:", {}, SAVE)).toBeInTheDocument();
    expect(notSaved()).toHaveTextContent(`Not saved: ${REFUSED}`);
    expect(field).toHaveValue(`${BEFORE} Weekly.`);

    served.state.refusal = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(served.state.workflow.description).toBe(`${BEFORE} Weekly.`);
  });

  it("is announced when it has failed and when all is saved again, not while somebody types", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    const status = screen.getByText("All changes are saved.");
    expect(status).toHaveAttribute("role", "status");
    /** What a screen reader was told since the page opened. */
    const said: string[] = [];
    const observer = new MutationObserver(() => {
      const text = status.textContent ?? "";
      if (text !== said.at(-1)) said.push(text);
    });
    observer.observe(status, { childList: true, characterData: true, subtree: true });

    await user.type(field, " Weekly.");
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    // "Saving…" and "Saved" were on screen. Nothing was read out, because nothing went wrong.
    expect(said).toEqual([]);
    expect(status).toHaveTextContent("All changes are saved.");

    served.state.refusal = refusal();
    await user.type(field, " On Mondays.");
    expect(await screen.findByText("Not saved:", {}, SAVE)).toBeInTheDocument();
    served.state.refusal = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    await waitFor(() => expect(said).toEqual([`Not saved: ${REFUSED}`, "All changes are saved."]));
    observer.disconnect();
  });
});

describe("a workflow that was changed somewhere else", () => {
  it("is not saved over: the page says so, and loads the newest version when asked", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    changeElsewhere(served, { name: "Sales check, renamed", description: "Changed elsewhere." });
    await user.type(field, " Mine.");

    const dialog = await screen.findByRole("alertdialog", { name: CONFLICT }, SAVE);
    expect(dialog).toHaveTextContent("What you changed here since then is not saved.");
    // Nothing of what was typed is gone.
    expect(field).toHaveValue(`${BEFORE} Mine.`);

    // The choice can wait. The header keeps saying what is the matter.
    await user.click(within(dialog).getByRole("button", { name: "Decide later" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(notSaved()).toHaveTextContent(
      "Not saved: This workflow was changed in another tab or window.",
    );
    // A screen reader was told the same.
    expect(
      screen.getByText("Not saved: This workflow was changed in another tab or window."),
    ).toHaveAttribute("role", "status");
    const refused = served.sent("PATCH").length;

    await user.click(screen.getByRole("button", { name: "Choose a version" }));
    const again = await screen.findByRole("alertdialog", { name: CONFLICT });
    await user.click(within(again).getByRole("button", { name: "Load the newest version" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(name()).toHaveValue("Sales check, renamed");
    expect(field).toHaveValue("Changed elsewhere.");
    expect(screen.getByText("Saved")).toBeInTheDocument();
    // Nothing was sent that the API would have refused again.
    expect(served.sent("PATCH")).toHaveLength(refused);

    // What was typed here is one Undo away, and is then saved on top of the newest version.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(field).toHaveValue(`${BEFORE} Mine.`);
    await waitFor(() => expect(served.state.workflow.description).toBe(`${BEFORE} Mine.`), SAVE);
    expect(served.saves().at(-1)).toMatchObject({ revision: 4, description: `${BEFORE} Mine.` });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("is replaced by this page when the person keeps their changes", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    changeElsewhere(served, { name: "Sales check, renamed" });
    await user.type(field, " Mine.");

    const dialog = await screen.findByRole("alertdialog", { name: CONFLICT }, SAVE);
    expect(dialog).toHaveTextContent(
      "this page is saved as it is, and what was changed elsewhere is replaced.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Keep my changes" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(served.state.workflow.revision).toBe(5), SAVE);
    // The name on this page goes with it, although it was not changed here.
    expect(served.saves().at(-1)).toMatchObject({
      revision: 4,
      name: "Weekly sales check",
      description: `${BEFORE} Mine.`,
    });
    expect(field).toHaveValue(`${BEFORE} Mine.`);
    expect(name()).toHaveValue("Weekly sales check");
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("stays as it is on this page when the newest version cannot be loaded", async () => {
    const user = userEvent.setup();
    let down = false;
    const served = serveBuilder(workflow(), {
      [`GET ${PATH}`]: () =>
        down
          ? errorResponse(503, "unavailable", "The server is not responding right now.")
          : jsonResponse(served.state.workflow),
    });
    showBuilder();

    const field = await description();
    changeElsewhere(served, { description: "Changed elsewhere." });
    await user.type(field, " Mine.");
    const dialog = await screen.findByRole("alertdialog", { name: CONFLICT }, SAVE);

    down = true;
    await user.click(within(dialog).getByRole("button", { name: "Load the newest version" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The server is not responding right now.",
    );
    expect(field).toHaveValue(`${BEFORE} Mine.`);

    down = false;
    await user.click(within(dialog).getByRole("button", { name: "Load the newest version" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(field).toHaveValue("Changed elsewhere.");
  });

  it("is followed by itself while nothing on this page waits to be saved", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    const view = showBuilder();

    await description();
    changeElsewhere(served, { name: "Renamed elsewhere" });
    // The browser comes back to the tab, and the workflow is read again.
    await act(() => view.client.invalidateQueries({ queryKey: queryKeys.workflow(WORKFLOW_ID) }));

    await waitFor(() => expect(name()).toHaveValue("Renamed elsewhere"));
    expect(
      await screen.findByText("This workflow was changed in another tab or window."),
    ).toBeInTheDocument();
    expect(screen.getByText("This page shows the newest version now.")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(served.sent("PATCH")).toHaveLength(0);

    // The next change goes on top of that version.
    await user.type(name(), "!");
    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(served.saves()[0]).toEqual({ revision: 4, name: "Renamed elsewhere!" });
  });
});

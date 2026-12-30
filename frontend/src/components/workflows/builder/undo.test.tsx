import { screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { serveBuilder, showBuilder, stepButton, stepNames } from "@/test/builder";

const SAVE = { timeout: 3000 };
const BEFORE = "Tells sales when revenue drops.";
const STEPS = ["Sales", "Revenue", "Big drop", "Approve", "Notify"];

const undoButton = () => screen.findByRole("button", { name: "Undo" });
const redoButton = () => screen.getByRole("button", { name: "Redo" });
const settingsOf = (name: string) => screen.findByRole("heading", { level: 2, name });

/** Adds an approval after the last step. The keyboard is on its settings afterwards. */
async function addApproval(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "Add a step at the end" }));
  await user.click(await screen.findByRole("menuitem", { name: /^Approval/ }));
  const heading = await settingsOf("Approval");
  await waitFor(() => expect(heading).toHaveFocus());
}

describe("undo and redo", () => {
  it("take the last change back and bring it again, with the buttons", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const undo = await undoButton();
    const redo = redoButton();
    // Nothing has changed yet. The buttons say so and stay where the keyboard reaches them.
    expect(undo).toHaveAttribute("aria-disabled", "true");
    expect(redo).toHaveAttribute("aria-disabled", "true");
    expect(undo).toBeEnabled();

    await addApproval(user);
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);
    expect(undo).not.toHaveAttribute("aria-disabled");
    expect(redo).toHaveAttribute("aria-disabled", "true");

    await user.click(undo);
    expect(await stepNames()).toEqual(STEPS);
    expect(undo).toHaveAttribute("aria-disabled", "true");
    expect(undo).toHaveFocus();
    expect(redo).not.toHaveAttribute("aria-disabled");

    await user.click(redo);
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);
    // The step that came back is the one that is shown.
    expect(await settingsOf("Approval")).toBeInTheDocument();
    expect(redo).toHaveAttribute("aria-disabled", "true");

    // What is saved is where the person ended up.
    await waitFor(() => expect(served.state.workflow.definition.steps).toHaveLength(6), SAVE);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("answer to Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y while the keyboard is not in a text", async () => {
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    await addApproval(user);
    await user.keyboard("{Control>}z{/Control}");
    expect(await stepNames()).toEqual(STEPS);

    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);

    await user.keyboard("{Control>}z{/Control}");
    expect(await stepNames()).toEqual(STEPS);
    await user.keyboard("{Control>}y{/Control}");
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);

    // In a text the keys belong to the browser, which takes the typing back there.
    await settingsOf("Approval");
    await user.click(screen.getByRole("textbox", { name: "Name" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);

    // A menu that is open keeps the keys as well.
    await user.click(screen.getByRole("button", { name: "Add a step at the end" }));
    await screen.findByRole("menu");
    await user.keyboard("{Control>}z{/Control}");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(await stepNames()).toEqual([...STEPS, "Approval"]);

    // Back on a button, they work again.
    (await stepButton("Sales")).focus();
    await user.keyboard("{Control>}z{/Control}");
    expect(await stepNames()).toEqual(STEPS);
  });

  it("count what is typed in one field as one change, and each field for itself", async () => {
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    const description = await screen.findByRole("textbox", { name: "Description" });
    const name = screen.getByRole("textbox", { name: "Name of the workflow" });
    await user.type(name, " 2");
    await user.type(description, " Weekly.");

    const undo = await undoButton();
    await user.click(undo);
    expect(description).toHaveValue(BEFORE);
    expect(name).toHaveValue("Weekly sales check 2");
    expect(undo).not.toHaveAttribute("aria-disabled");

    await user.click(undo);
    expect(name).toHaveValue("Weekly sales check");
    expect(undo).toHaveAttribute("aria-disabled", "true");

    await user.click(redoButton());
    await user.click(redoButton());
    expect(name).toHaveValue("Weekly sales check 2");
    expect(description).toHaveValue(`${BEFORE} Weekly.`);
  });

  it("show the step in which something came back", async () => {
    const user = userEvent.setup();
    serveBuilder();
    showBuilder();

    await user.click(await stepButton("Approve"));
    await settingsOf("Approve");
    await user.type(screen.getByRole("textbox", { name: "Message" }), " Please.");
    await user.click(await stepButton("Sales"));
    await settingsOf("Sales");

    await user.click(await undoButton());

    expect(await settingsOf("Approve")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Send the alert?");
    expect(await stepButton("Approve")).toHaveAttribute("aria-current", "true");
  });
});

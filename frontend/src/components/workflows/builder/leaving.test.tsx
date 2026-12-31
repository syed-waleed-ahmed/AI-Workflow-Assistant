import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { serveBuilder, showBuilder } from "@/test/builder";
import { router } from "@/test/next-navigation";
import { errorResponse } from "@/test/utils";
import { WORKFLOW_ID } from "@/test/workflow-fixtures";

const SAVE = { timeout: 3000 };
/** Less than the pause after which a draft saves itself. */
const AT_ONCE = { timeout: 500 };
const BEFORE = "Tells sales when revenue drops.";
const REFUSED = "Something went wrong on our side. Please try again.";

const description = () => screen.findByRole("textbox", { name: "Description" });
const back = () => screen.getByRole("link", { name: "Workflows" });
const refusal = () => errorResponse(500, "internal_error", REFUSED);

/** Whether the browser would ask before it closes or reloads the tab. */
function asksOnClose(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("leaving the builder", () => {
  it("follows a link at once when all is saved, and after saving when something is not", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    const link = back();
    // Stands in for the browser, which jsdom is not: it notes whether the click was held back.
    const held: boolean[] = [];
    link.addEventListener("click", (event) => {
      held.push(event.defaultPrevented);
      event.preventDefault();
    });

    await user.click(link);
    expect(held).toEqual([false]);
    expect(router.push).not.toHaveBeenCalled();

    await user.type(field, " Weekly.");
    await user.click(link);
    expect(held).toEqual([false, true]);
    // Saved without the usual pause, and only then the link is followed.
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/workflows"), AT_ONCE);
    expect(served.saves()).toEqual([{ revision: 3, description: `${BEFORE} Weekly.` }]);
  });

  it("asks first when the last changes cannot be saved", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.refusal = refusal();
    const view = showBuilder();

    const field = await description();
    await user.type(field, " Weekly.");
    await user.click(back());

    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(dialog).toHaveTextContent("The last changes to this workflow are not saved.");
    expect(dialog).toHaveTextContent(REFUSED);
    expect(dialog).toHaveTextContent("If you leave now, they can be lost.");
    expect(router.push).not.toHaveBeenCalled();

    // Staying keeps the page as it is.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(router.push).not.toHaveBeenCalled();
    expect(field).toHaveValue(`${BEFORE} Weekly.`);

    await user.click(back());
    await user.click(await screen.findByRole("button", { name: "Leave without saving" }));
    expect(router.push).toHaveBeenCalledWith("/app/workflows");

    // Whoever chose that is not told once more that the changes were not saved.
    const tries = served.sent("PATCH").length;
    view.leave();
    await waitFor(() => expect(served.sent("PATCH")).toHaveLength(tries + 1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(/were not saved/)).not.toBeInTheDocument();
  });

  it("asks through the browser when the tab is closed with changes that are not saved", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const field = await description();
    expect(asksOnClose()).toBe(false);

    await user.type(field, " Weekly.");
    expect(asksOnClose()).toBe(true);

    await waitFor(() => expect(served.saves()).toHaveLength(1), SAVE);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(asksOnClose()).toBe(false);
  });

  it("saves what is left when the page is left another way", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    const view = showBuilder();

    const field = await description();
    await user.type(field, " Weekly.");
    // The back button of the browser, for one: nothing can hold it back.
    view.leave();

    await waitFor(() => expect(served.saves()).toHaveLength(1), AT_ONCE);
    expect(served.saves()[0]).toEqual({ revision: 3, description: `${BEFORE} Weekly.` });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(/were not saved/)).not.toBeInTheDocument();
  });

  it("says on the next page that the last changes were not saved, with the way back to them", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.refusal = refusal();
    const view = showBuilder();

    const field = await description();
    await user.type(field, " Weekly.");
    view.leave();

    const message = await screen.findByText(
      "The last changes to “Weekly sales check” were not saved.",
    );
    expect(message.closest("li")).toHaveTextContent(REFUSED);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(router.push).toHaveBeenCalledWith(`/app/workflows/${WORKFLOW_ID}`);

    // The page was kept, and with it what was typed.
    view.comeBack();
    expect(await description()).toHaveValue(`${BEFORE} Weekly.`);
    served.state.refusal = null;
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(served.state.workflow.description).toBe(`${BEFORE} Weekly.`);
  });
});

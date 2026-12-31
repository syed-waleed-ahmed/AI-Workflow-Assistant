import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { narrowScreen, outline, serveBuilder, showBuilder, wideScreen } from "@/test/builder";

const VIEW = "awa.builder.view";
// The canvas is loaded when it is asked for, which takes longer than a render.
const LOADED = { timeout: 5000 };

const canvas = () => screen.findByRole("region", { name: "Steps of Weekly sales check" }, LOADED);

beforeEach(() => window.localStorage.clear());

describe("the canvas of a workflow", () => {
  it("shows the steps of the list as boxes, on a screen with room for it", async () => {
    const user = userEvent.setup();
    wideScreen();
    serveBuilder();
    showBuilder();
    await outline();
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Canvas" }));

    const picture = await canvas();
    for (const name of ["Sales", "Revenue", "Big drop", "Approve", "Notify"]) {
      expect(within(picture).getByRole("group", { name: new RegExp(`: ${name}, `) })).toBeVisible();
    }
    expect(screen.getByRole("button", { name: "Canvas" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("region", { name: "Steps" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(VIEW)).toBe("canvas");
  });

  it("shows the settings of the step that is chosen on it", async () => {
    window.localStorage.setItem(VIEW, "canvas");
    wideScreen();
    serveBuilder();
    showBuilder();
    const picture = await canvas();
    const settings = screen.getByRole("region", { name: "Settings of the step" });
    expect(within(settings).getByRole("heading", { level: 2, name: "Sales" })).toBeInTheDocument();

    fireEvent.click(within(picture).getByRole("group", { name: /: Notify, / }));

    expect(
      await within(settings).findByRole("heading", { level: 2, name: "Notify" }),
    ).toBeInTheDocument();
    expect(
      within(picture).getByRole("button", { name: "Add a step after “Notify”" }),
    ).toBeInTheDocument();
  });

  it("goes back to the list", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(VIEW, "canvas");
    wideScreen();
    serveBuilder();
    showBuilder();
    await canvas();

    await user.click(screen.getByRole("button", { name: "List" }));

    expect(await outline()).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Steps of / })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(VIEW)).toBe("list");
  });

  it("is not offered on a narrow screen, where the list stays", async () => {
    window.localStorage.setItem(VIEW, "canvas");
    narrowScreen();
    serveBuilder();
    showBuilder();

    expect(await outline()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Canvas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Steps of / })).not.toBeInTheDocument();
  });
});

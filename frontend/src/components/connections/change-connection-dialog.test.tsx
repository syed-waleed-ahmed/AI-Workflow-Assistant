import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { connection, MADE_SECRET, TRIED_AT } from "@/test/connection-fixtures";
import {
  changes,
  clickOutside,
  everythingHeld,
  fieldsIn,
  fill,
  serve,
  show,
  tries,
} from "@/test/connections-page";
import { errorResponse } from "@/test/utils";

const database = connection("postgresql", { name: "Shop database", tested_at: TRIED_AT });
const hook = connection("webhook", { name: "Orders hook", tested_at: TRIED_AT });
const DATABASE = "PATCH /api/v1/connections/conn-postgresql";
const HOOK = "PATCH /api/v1/connections/conn-webhook";

/** Opens the dialog of a connection, and returns it with the button that opened it. */
async function open(user: UserEvent, name: string) {
  const button = await screen.findByRole("button", { name: `Change: ${name}` });
  await user.click(button);
  return { button, dialog: await screen.findByRole("dialog", { name: "Change connection" }) };
}

const save = (user: UserEvent, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "Save changes" }));

const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

async function typeDatabase(user: UserEvent, dialog: HTMLElement) {
  await fill(user, dialog, "Server", "replica.example.com");
  await fill(user, dialog, "Database", "shop");
  await fill(user, dialog, "User", "reader");
  await fill(user, dialog, "Password", "made-up-password");
}

describe("changing a connection", () => {
  it("gives it a new name and leaves the stored details alone", async () => {
    const user = userEvent.setup();
    const { sent } = serve([database], (state) => ({
      [DATABASE]: changes(state, "conn-postgresql"),
    }));
    show();
    const { button, dialog } = await open(user, "Shop database");

    expect(dialog).toHaveAccessibleDescription("PostgreSQL database: shop on db.example.com");
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveValue("Shop database");
    expect(name).toHaveFocus();
    // Nothing of the stored details is shown, and nothing asks for them.
    expect(fieldsIn(dialog).labels).toEqual(["Name"]);
    expect(within(dialog).getByRole("group", { name: "Details" })).toHaveTextContent(
      "The stored details stay as they are. They are never shown, so they can only be replaced as a whole.",
    );
    expect(await axe(dialog)).toHaveNoViolations();

    await fill(user, dialog, "Name", " Shop, read only ");
    await save(user, dialog);
    await closed();
    expect(sent("PATCH")).toHaveLength(1);
    expect(sent("PATCH")[0]?.body).toEqual({ name: "Shop, read only" });
    const row = (await screen.findByRole("heading", { name: "Shop, read only" })).closest("li")!;
    // The details are the ones that were tried out.
    expect(within(row).getByText("Worked")).toBeVisible();
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("sends nothing when nothing was changed", async () => {
    const user = userEvent.setup();
    const { sent } = serve([database]);
    show();
    const { button, dialog } = await open(user, "Shop database");
    await save(user, dialog);
    await closed();
    expect(sent("PATCH")).toHaveLength(0);
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("replaces the details as a whole, from an empty form that asks for every secret", async () => {
    const user = userEvent.setup();
    const { sent } = serve([database], (state) => ({
      [DATABASE]: changes(state, "conn-postgresql"),
    }));
    show();
    const { dialog } = await open(user, "Shop database");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));

    const group = within(dialog).getByRole("group", { name: "New details" });
    expect(group).toHaveTextContent(
      "New details replace the stored ones as a whole: nothing of them is kept. Fill in every field again, with every secret.",
    );
    expect(fieldsIn(dialog)).toEqual({
      labels: ["Name", "Server", "Port", "Database", "User", "Password", "Encryption"],
      hidden: ["Password"],
    });
    // Only what every database starts with is filled in. Nothing comes from the stored details.
    expect(within(dialog).getByLabelText("Server")).toHaveValue("");
    expect(within(dialog).getByLabelText("Server")).toHaveFocus();
    expect(within(dialog).getByLabelText("Port")).toHaveValue("5432");
    expect(within(dialog).getByLabelText("Database")).toHaveValue("");
    expect(within(dialog).getByLabelText("User")).toHaveValue("");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("");
    expect(within(dialog).getByLabelText("Encryption")).toHaveValue("encrypted");
    expect(await axe(dialog)).toHaveNoViolations();

    // A form that is half filled does not go out.
    await save(user, dialog);
    expect(await within(dialog).findByText("Enter the password.")).toBeVisible();
    expect(sent("PATCH")).toHaveLength(0);

    await typeDatabase(user, dialog);
    await save(user, dialog);
    await closed();
    expect(sent("PATCH")).toHaveLength(1);
    // The name is the same, so it is not sent.
    expect(sent("PATCH")[0]?.body).toEqual({
      details: {
        kind: "postgresql",
        host: "replica.example.com",
        port: 5432,
        database: "shop",
        user: "reader",
        password: "made-up-password",
        tls: "encrypted",
      },
    });
    // New details were never tried out.
    const row = (await screen.findByRole("heading", { name: "Shop database" })).closest("li")!;
    await waitFor(() => expect(within(row).getByText("Not tried out yet")).toBeVisible());
  });

  it("no longer says what a try found about the details before", async () => {
    const user = userEvent.setup();
    const found = "Signed in to shop on db.example.com.";
    serve([database], (state) => ({
      "POST /api/v1/connections/conn-postgresql/test": tries(state, "conn-postgresql", true, found),
      [DATABASE]: changes(state, "conn-postgresql"),
    }));
    show();
    const row = (await screen.findByRole("heading", { name: "Shop database" })).closest("li")!;
    const status = within(row).getByRole("status");
    await user.click(within(row).getByRole("button", { name: "Try it out: Shop database" }));
    await waitFor(() => expect(status).toHaveTextContent(found));

    const { dialog } = await open(user, "Shop database");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));
    await typeDatabase(user, dialog);
    await save(user, dialog);
    await closed();
    await waitFor(() => expect(within(row).getByText("Not tried out yet")).toBeVisible());
    expect(status).toBeEmptyDOMElement();
  });

  it("forgets new details that the person decides against", async () => {
    const user = userEvent.setup();
    const { sent } = serve([database], (state) => ({
      [DATABASE]: changes(state, "conn-postgresql"),
    }));
    const { client } = show();
    const { dialog } = await open(user, "Shop database");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));
    await typeDatabase(user, dialog);
    // A click next to a form with secrets does not close it.
    clickOutside();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(dialog).getByLabelText("Password")).toHaveValue("made-up-password");

    await user.click(within(dialog).getByRole("button", { name: "Keep the stored details" }));
    const again = within(dialog).getByRole("button", { name: "Enter new details" });
    expect(again).toHaveFocus();
    expect(fieldsIn(dialog).labels).toEqual(["Name"]);
    expect(everythingHeld(client)).not.toContain("made-up-password");

    await user.click(again);
    expect(within(dialog).getByLabelText("Server")).toHaveValue("");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("");

    await user.click(within(dialog).getByRole("button", { name: "Keep the stored details" }));
    await fill(user, dialog, "Name", "Shop");
    await save(user, dialog);
    await closed();
    expect(sent("PATCH")[0]?.body).toEqual({ name: "Shop" });
  });

  it("shows a new signing secret once, and says that the one before no longer works", async () => {
    const user = userEvent.setup();
    const address = "https://hooks.example.com/in/another-made-up-path";
    const { sent } = serve([hook], (state) => ({
      [HOOK]: changes(state, "conn-webhook", MADE_SECRET),
    }));
    const { client } = show();
    const { button, dialog } = await open(user, "Orders hook");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));
    expect(within(dialog).getByRole("group", { name: "New details" })).toHaveTextContent(
      "To keep the signing secret that your receiver knows, enter it again. Left empty, the server makes a new one.",
    );
    await fill(user, dialog, "Address", address);
    await save(user, dialog);

    await within(dialog).findByRole("heading", { name: "Copy the signing secret now" });
    expect(sent("PATCH")[0]?.body).toEqual({ details: { kind: "webhook", url: address } });
    expect(dialog).toHaveAccessibleDescription(
      /“Orders hook” is saved with its new details.*the one before no longer works/,
    );
    expect(within(dialog).getByLabelText("Signing secret")).toHaveValue(MADE_SECRET);
    expect(await axe(dialog)).toHaveNoViolations();

    // Only "Done" closes it.
    expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    clickOutside();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(dialog).getByLabelText("Signing secret")).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await closed();
    await waitFor(() => expect(button).toHaveFocus());
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    const held = everythingHeld(client);
    expect(held).toContain("Orders hook");
    expect(held).not.toContain(MADE_SECRET);
    expect(held).not.toContain("another-made-up-path");
  });

  it("puts what the API says about new details at their fields", async () => {
    const user = userEvent.setup();
    const refused = "The password contains a character that a password cannot have.";
    serve([database], {
      [DATABASE]: errorResponse(422, "validation_error", refused, [
        { field: "details.postgresql.password", message: `Value error, ${refused}` },
      ]),
    });
    show();
    const { dialog } = await open(user, "Shop database");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));
    await typeDatabase(user, dialog);
    await save(user, dialog);

    const password = within(dialog).getByLabelText("Password");
    await waitFor(() => expect(password).toBeInvalid());
    expect(password).toHaveAccessibleDescription(refused);
    expect(password).toHaveFocus();
    expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
  });

  it("says when the connection is gone, and puts the focus on the page afterwards", async () => {
    const user = userEvent.setup();
    const { state } = serve([database, hook], {
      [DATABASE]: () => {
        // Deleted in another tab.
        state.items = [hook];
        return errorResponse(404, "not_found", "Connection not found.");
      },
    });
    show();
    const { dialog } = await open(user, "Shop database");
    await fill(user, dialog, "Name", "Shop");
    await save(user, dialog);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Connection not found.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await closed();
    // The list was read again, so its row is gone, and the button that opened the dialog with it.
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Connections" })).toHaveFocus(),
    );
  });

  it("says plainly when the server cannot store new details", async () => {
    const user = userEvent.setup();
    const said = "Connections are not set up on this server, so sign-in details cannot be stored.";
    serve([database], { [DATABASE]: errorResponse(503, "connections_not_configured", said) });
    show();
    const { dialog } = await open(user, "Shop database");
    await user.click(within(dialog).getByRole("button", { name: "Enter new details" }));
    await typeDatabase(user, dialog);
    await save(user, dialog);

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(said);
    expect(alert).toHaveTextContent("CREDENTIALS_KEYS");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("made-up-password");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await closed();
    expect(screen.getByText(said)).toBeVisible();
  });
});

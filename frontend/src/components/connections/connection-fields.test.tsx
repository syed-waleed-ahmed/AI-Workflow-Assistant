import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { connection } from "@/test/connection-fixtures";
import { fill, serve, show } from "@/test/connections-page";

const existing = connection("slack", { name: "Sales channel" });

async function openForm(user: UserEvent, kind: RegExp) {
  // The list is there, so the button no longer moves.
  await screen.findByRole("heading", { level: 2, name: "Sales channel" });
  await user.click(screen.getByRole("button", { name: "New connection" }));
  const dialog = await screen.findByRole("dialog", { name: "New connection" });
  await user.click(within(dialog).getByRole("button", { name: kind }));
  return dialog;
}

describe("the details of a PostgreSQL database", () => {
  it("advises a user that can only read", async () => {
    const user = userEvent.setup();
    serve([existing]);
    show();
    const dialog = await openForm(user, /^PostgreSQL database/);
    expect(dialog).toHaveAccessibleDescription(/A query can only read/);
    const account = within(dialog).getByLabelText("User");
    expect(account).toHaveAccessibleDescription(
      "A user that can only read is best: one with SELECT on the tables that you need and nothing else. A workflow can read whatever this user can.",
    );
    expect(within(dialog).getByText(/A user that can only read is best/)).toBeVisible();
  });

  it("warns when the encryption is off, and only then", async () => {
    const user = userEvent.setup();
    const { sent } = serve([existing]);
    show();
    const dialog = await openForm(user, /^PostgreSQL database/);
    const encryption = within(dialog).getByLabelText("Encryption");
    const warning =
      /Without encryption, anybody on the way between this server and the database can read the data, and the password is only weakly protected\./;

    // As most hosted databases offer it.
    expect(encryption).toHaveValue("encrypted");
    expect(encryption).toHaveAccessibleDescription(/Nobody on the way can read along\. Whether/);
    expect(within(dialog).queryByText(warning)).not.toBeInTheDocument();

    await user.selectOptions(encryption, "Off");
    // A screen reader hears it when it appears, and again at the field.
    expect(within(within(dialog).getByRole("status")).getByText(warning)).toBeVisible();
    expect(encryption).toHaveAccessibleDescription(warning);
    expect(await axe(dialog)).toHaveNoViolations();

    await user.selectOptions(encryption, "Encrypted, and the server is checked");
    expect(within(dialog).queryByText(warning)).not.toBeInTheDocument();
    expect(encryption).toHaveAccessibleDescription(/certificate from a public authority/);

    // It warns, and then does what was chosen.
    await user.selectOptions(encryption, "Off");
    await fill(user, dialog, "Name", "Old database");
    await fill(user, dialog, "Server", "old.example.com");
    await fill(user, dialog, "Database", "shop");
    await fill(user, dialog, "User", "reader");
    await fill(user, dialog, "Password", "made-up-password");
    await user.click(within(dialog).getByRole("button", { name: "Save connection" }));
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0]?.body).toMatchObject({ details: { kind: "postgresql", tls: "off" } });
  });
});

describe("the details of a webhook", () => {
  it("says how the receiver checks a message, also to somebody with a secret of their own", async () => {
    const user = userEvent.setup();
    serve([existing]);
    show();
    const dialog = await openForm(user, /^Webhook/);
    expect(within(dialog).getByLabelText("Signing secret")).toHaveAccessibleDescription(
      /^Optional\. Leave it empty, and the server makes one and shows it to you once/,
    );
    const help = within(dialog).getByText("How the receiver checks a message").closest("details")!;
    expect(help).toHaveTextContent("X-Workflow-Timestamp");
    expect(help).toHaveTextContent("X-Workflow-Signature is sha256= followed by that value");
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

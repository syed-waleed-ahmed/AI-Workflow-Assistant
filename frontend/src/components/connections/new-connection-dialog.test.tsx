import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { Activity } from "react";
import { describe, expect, it, vi } from "vitest";
import { axe } from "@/test/axe";
import { connection, MADE_SECRET } from "@/test/connection-fixtures";
import {
  clickOutside,
  everythingHeld,
  fieldsIn,
  fill,
  serve,
  show,
  stores,
} from "@/test/connections-page";
import { errorResponse, renderWithClient } from "@/test/utils";
import { ConnectionsView } from "./connections-view";

const existing = connection("slack", { name: "Sales channel" });
const HOOK = "https://hooks.example.com/in/made-up-path";

const KINDS = {
  http: /^Website with files/,
  postgresql: /^PostgreSQL database/,
  slack: /^Slack channel/,
  webhook: /^Webhook/,
  email: /^Email/,
};

/** Opens the dialog and, with a kind, the form of that kind. */
async function open(user: UserEvent, kind?: keyof typeof KINDS): Promise<HTMLElement> {
  await user.click(await screen.findByRole("button", { name: "New connection" }));
  const dialog = await screen.findByRole("dialog", { name: "New connection" });
  if (kind) await user.click(within(dialog).getByRole("button", { name: KINDS[kind] }));
  return dialog;
}

const save = (user: UserEvent, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "Save connection" }));

const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

async function typeDatabase(user: UserEvent, dialog: HTMLElement) {
  await fill(user, dialog, "Name", "Shop database");
  await fill(user, dialog, "Server", "db.example.com");
  await fill(user, dialog, "Database", "shop");
  await fill(user, dialog, "User", "reader");
  await fill(user, dialog, "Password", "made-up-password");
}

describe("the kinds of a new connection", () => {
  it("offers the five kinds, each with what it is for", async () => {
    const user = userEvent.setup();
    serve([existing]);
    show();
    const button = await screen.findByRole("button", { name: "New connection" });
    const dialog = await open(user);

    expect(dialog).toHaveAccessibleDescription(/stored encrypted and are never shown again/);
    const kinds = within(dialog)
      .getAllByRole("listitem")
      .map((item) => within(item).getByRole("button"));
    expect(kinds.map((kind) => kind.textContent)).toEqual([
      "Website with files Fetch CSV or Excel files from a server that asks for a sign-in.",
      "PostgreSQL database Read tables with a query that you write.",
      "Slack channel Post messages to one channel.",
      "Webhook Send messages to an address of your own, signed so that it can check them.",
      "Email Send messages to fixed addresses, through Resend.",
    ]);
    expect(kinds[0]).toHaveFocus();
    expect(await axe(dialog)).toHaveNoViolations();

    // Nothing is typed yet, so a click next to the dialog closes it.
    clickOutside();
    await closed();
    await waitFor(() => expect(button).toHaveFocus());
  });

  it.each([
    {
      kind: "http" as const,
      title: "New connection: Website with files",
      labels: ["Name", "Server", "Port", "Sign-in", "Token"],
      hidden: ["Token"],
    },
    {
      kind: "postgresql" as const,
      title: "New connection: PostgreSQL database",
      labels: ["Name", "Server", "Port", "Database", "User", "Password", "Encryption"],
      hidden: ["Password"],
    },
    {
      kind: "slack" as const,
      title: "New connection: Slack channel",
      labels: ["Name", "Address of the incoming webhook", "Channel"],
      hidden: ["Address of the incoming webhook"],
    },
    {
      kind: "webhook" as const,
      title: "New connection: Webhook",
      labels: ["Name", "Address", "Signing secret"],
      hidden: ["Address", "Signing secret"],
    },
    {
      kind: "email" as const,
      title: "New connection: Email",
      labels: ["Name", "API key of Resend", "Sender", "Recipients"],
      hidden: ["API key of Resend"],
    },
  ])("asks for exactly the details of $kind, and hides its secrets", async (form) => {
    const user = userEvent.setup();
    serve([existing]);
    show();
    const dialog = await open(user, form.kind);

    expect(dialog).toHaveAccessibleName(form.title);
    expect(fieldsIn(dialog)).toEqual({ labels: form.labels, hidden: form.hidden });
    expect(within(dialog).getByLabelText("Name")).toHaveFocus();
    expect(await axe(dialog)).toHaveNoViolations();

    // Back to the kinds, with the focus on the one that was left.
    await user.click(within(dialog).getByRole("button", { name: "Another kind" }));
    expect(dialog).toHaveAccessibleName("New connection");
    expect(within(dialog).getByRole("button", { name: KINDS[form.kind] })).toHaveFocus();
  });

  it("asks for the sign-in that a website wants, and for nothing of the others", async () => {
    const user = userEvent.setup();
    serve([existing]);
    show();
    const dialog = await open(user, "http");
    const signIn = within(dialog).getByLabelText("Sign-in");
    expect(signIn).toHaveAccessibleDescription(/Authorization header/);

    // A secret can be looked at while it is typed, and the button says which one.
    await user.click(within(dialog).getByRole("button", { name: "Show token" }));
    expect(within(dialog).getByLabelText("Token")).toHaveAttribute("type", "text");
    expect(within(dialog).getByRole("button", { name: "Hide token" })).toBeVisible();

    await user.selectOptions(signIn, "User name and password");
    expect(fieldsIn(dialog)).toEqual({
      labels: ["Name", "Server", "Port", "Sign-in", "User name", "Password"],
      hidden: ["Password"],
    });
    expect(signIn).toHaveAccessibleDescription(/basic sign-in/);

    await user.selectOptions(signIn, "Value in a header of its own");
    expect(fieldsIn(dialog)).toEqual({
      labels: ["Name", "Server", "Port", "Sign-in", "Name of the header", "Value of the header"],
      hidden: ["Value of the header"],
    });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

describe("saving a new connection", () => {
  it.each([
    {
      what: "a website with a token",
      kind: "http" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(user, dialog, "Server", "files.example.com");
        await fill(user, dialog, "Token", "made-up-token");
      },
      details: {
        kind: "http",
        host: "files.example.com",
        port: 443,
        login: { type: "bearer", token: "made-up-token" },
      },
    },
    {
      what: "a website with a user name and no password",
      kind: "http" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(user, dialog, "Server", "files.example.com");
        await fill(user, dialog, "Port", "8443");
        await user.selectOptions(
          within(dialog).getByLabelText("Sign-in"),
          "User name and password",
        );
        await fill(user, dialog, "User name", "made-up-key");
      },
      details: {
        kind: "http",
        host: "files.example.com",
        port: 8443,
        login: { type: "basic", user: "made-up-key", password: "" },
      },
    },
    {
      what: "a website with a header",
      kind: "http" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(user, dialog, "Server", "files.example.com");
        await user.selectOptions(
          within(dialog).getByLabelText("Sign-in"),
          "Value in a header of its own",
        );
        await fill(user, dialog, "Name of the header", "X-API-Key");
        await fill(user, dialog, "Value of the header", "made-up-value");
      },
      details: {
        kind: "http",
        host: "files.example.com",
        port: 443,
        login: { type: "header", name: "X-API-Key", value: "made-up-value" },
      },
    },
    {
      what: "a database whose server is checked",
      kind: "postgresql" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await typeDatabase(user, dialog);
        await user.selectOptions(
          within(dialog).getByLabelText("Encryption"),
          "Encrypted, and the server is checked",
        );
      },
      details: {
        kind: "postgresql",
        host: "db.example.com",
        port: 5432,
        database: "shop",
        user: "reader",
        password: "made-up-password",
        tls: "verified",
      },
    },
    {
      what: "a Slack channel",
      kind: "slack" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(
          user,
          dialog,
          "Address of the incoming webhook",
          "https://hooks.slack.com/services/T000/B000/madeup",
        );
        await fill(user, dialog, "Channel", "#sales");
      },
      details: {
        kind: "slack",
        url: "https://hooks.slack.com/services/T000/B000/madeup",
        label: "#sales",
      },
    },
    {
      what: "a webhook with a signing secret of the person's own",
      kind: "webhook" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(user, dialog, "Address", HOOK);
        await fill(user, dialog, "Signing secret", "made-up-secret-of-mine");
      },
      details: { kind: "webhook", url: HOOK, signing_secret: "made-up-secret-of-mine" },
    },
    {
      what: "email to two people",
      kind: "email" as const,
      type: async (user: UserEvent, dialog: HTMLElement) => {
        await fill(user, dialog, "API key of Resend", "re_made_up_key");
        await fill(user, dialog, "Sender", "reports@example.com");
        await fill(user, dialog, "Recipients", "ann@example.com\nbob@example.com");
      },
      details: {
        kind: "email",
        api_key: "re_made_up_key",
        sender: "reports@example.com",
        recipients: ["ann@example.com", "bob@example.com"],
      },
    },
  ])("sends $what as the API takes it", async ({ kind, type, details }) => {
    const user = userEvent.setup();
    const { sent } = serve([existing]);
    show();
    const button = await screen.findByRole("button", { name: "New connection" });
    const dialog = await open(user, kind);
    await type(user, dialog);
    await fill(user, dialog, "Name", "  The new one ");
    await save(user, dialog);

    await closed();
    expect(sent("POST")).toHaveLength(1);
    expect(sent("POST")[0]?.body).toEqual({ name: "The new one", details });
    // The newest is the first of the list, and the focus is back where it came from.
    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[0]!).getByRole("heading", { name: "The new one" })).toBeVisible();
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("asks for what is missing at each field, before anything is sent", async () => {
    const user = userEvent.setup();
    const { sent } = serve([existing]);
    show();
    const dialog = await open(user, "postgresql");
    await user.clear(within(dialog).getByLabelText("Port"));
    await save(user, dialog);

    const expected = {
      Name: "Enter a name.",
      Server: "Enter the name of the server.",
      Port: "Enter the port as a number, such as 5432.",
      Database: "Enter the name of the database.",
      User: "Enter the user.",
      Password: "Enter the password.",
    };
    for (const [label, message] of Object.entries(expected)) {
      const field = await within(dialog).findByLabelText(label);
      expect(field).toBeInvalid();
      expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
    }
    expect(within(dialog).getByLabelText("Name")).toHaveFocus();
    expect(sent("POST")).toHaveLength(0);
    expect(await axe(dialog)).toHaveNoViolations();

    // Spaces are not a name, and a port is a number that a server can have.
    await fill(user, dialog, "Name", "   ");
    await fill(user, dialog, "Port", "70000");
    await save(user, dialog);
    expect(within(dialog).getByLabelText("Name")).toBeInvalid();
    expect(within(dialog).getByLabelText("Port")).toBeInvalid();
    expect(sent("POST")).toHaveLength(0);
  });

  it("puts what the API says at the field that it concerns", async () => {
    const user = userEvent.setup();
    const { sent } = serve([existing], {
      "POST /api/v1/connections": errorResponse(
        422,
        "validation_error",
        "The request is not valid.",
        [
          {
            field: "details.postgresql.host",
            message: "Value error, Type only the name of the server, such as data.example.com.",
          },
          {
            field: "details.postgresql.database",
            message: "String should have at most 63 characters",
          },
        ],
      ),
    });
    show();
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);

    const server = within(dialog).getByLabelText("Server");
    await waitFor(() => expect(server).toBeInvalid());
    expect(server).toHaveAccessibleDescription(
      expect.stringContaining("Type only the name of the server, such as data.example.com."),
    );
    expect(server).toHaveFocus();
    expect(within(dialog).getByLabelText("Database")).toHaveAccessibleDescription(
      "String should have at most 63 characters",
    );
    // Each sentence is at its field, so none stands above the form.
    expect(within(dialog).queryByText("The request is not valid.")).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole("alert")).toHaveLength(2);
    expect(within(dialog).getByLabelText("Password")).toHaveValue("made-up-password");
    expect(sent("POST")).toHaveLength(1);

    // A sentence goes when its field is corrected.
    await fill(user, dialog, "Server", "data.example.com");
    expect(server).toBeValid();
    expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
  });

  it("puts above the form what the API says about no field of it", async () => {
    const user = userEvent.setup();
    const limit = "You have reached the limit of 20 connections. Delete one to create another.";
    let full = true;
    const { sent } = serve([existing], (state) => ({
      "POST /api/v1/connections": (call) =>
        full ? errorResponse(429, "connection_limit_reached", limit) : stores(state)(call),
    }));
    // As in a browser that answers a scroll with a promise.
    const scroll = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockReturnValue(Promise.resolve() as unknown as void);
    show();
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(limit);
    // It stands before the first field and is brought into view, and the form keeps what was typed.
    const name = within(dialog).getByLabelText("Name");
    expect(alert.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scroll.mock.contexts.some((element) => (element as Element).contains(alert))).toBe(true);
    expect(name).toHaveValue("Shop database");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("made-up-password");

    full = false;
    await save(user, dialog);
    await closed();
    expect(sent("POST")).toHaveLength(2);
    // The message is gone with the dialog, and the page is still there.
    expect(await screen.findByRole("heading", { level: 2, name: "Shop database" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  });

  it("cannot be closed while it saves", async () => {
    const user = userEvent.setup();
    let answer = () => {};
    serve([existing], (state) => ({
      "POST /api/v1/connections": (call) =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(stores(state)(call));
        }),
    }));
    show();
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Save connection" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(within(dialog).getByRole("button", { name: "Another kind" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(dialog).toBeInTheDocument();

    await act(async () => answer());
    await closed();
  });

  it("puts the focus on the button in the header when the one of the empty list is gone", async () => {
    const user = userEvent.setup();
    serve([]);
    show();
    await screen.findByRole("heading", { name: "No connections yet" });
    const inEmptyList = screen.getByRole("button", { name: "New connection" });
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);
    await closed();
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
    expect(inEmptyList).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "New connection" })).toHaveFocus(),
    );
  });
});

describe("a signing secret that the server made", () => {
  async function saveWebhook(user: UserEvent) {
    const dialog = await open(user, "webhook");
    await fill(user, dialog, "Name", "Orders hook");
    await fill(user, dialog, "Address", HOOK);
    await save(user, dialog);
    await within(dialog).findByRole("heading", { name: "Copy the signing secret now" });
    return dialog;
  }

  it("is shown once with how to check a signature, and kept nowhere after that", async () => {
    const user = userEvent.setup();
    const { sent } = serve([existing], (state) => ({
      "POST /api/v1/connections": stores(state, MADE_SECRET),
    }));
    const { client } = show();
    const button = await screen.findByRole("button", { name: "New connection" });
    const dialog = await saveWebhook(user);

    // Nothing was typed for it, so the server was asked to make one.
    expect(sent("POST")[0]?.body).toEqual({
      name: "Orders hook",
      details: { kind: "webhook", url: HOOK },
    });
    expect(dialog).toHaveAccessibleDescription(
      /“Orders hook” is saved.*the only time that it is shown/,
    );
    const secret = within(dialog).getByLabelText("Signing secret");
    expect(secret).toHaveValue(MADE_SECRET);
    expect(secret).toHaveAttribute("readonly");
    expect(secret).toHaveFocus();
    expect(secret).toHaveAccessibleDescription(/^It is not shown again\./);

    const steps = within(dialog).getByRole("list");
    expect(
      within(dialog).getByRole("heading", { name: "How the receiver checks a message" }),
    ).toBeVisible();
    expect(steps).toHaveTextContent(
      "X-Workflow-Timestamp, a full stop, and the body exactly as it arrived",
    );
    expect(steps).toHaveTextContent("HMAC-SHA256 of that with the signing secret as the key");
    expect(steps).toHaveTextContent("X-Workflow-Signature is sha256= followed by that value");
    expect(steps).toHaveTextContent("more than five minutes old");
    expect(await axe(dialog)).toHaveNoViolations();

    await user.click(within(dialog).getByRole("button", { name: "Copy the secret" }));
    expect(await within(dialog).findByText("Copied.")).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(MADE_SECRET);

    // Only "Done" closes it: a slip of the hand would lose the secret for good.
    expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    clickOutside();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(secret).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await closed();
    await waitFor(() => expect(button).toHaveFocus());
    expect(await screen.findByRole("heading", { level: 2, name: "Orders hook" })).toBeVisible();
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    const held = everythingHeld(client);
    expect(held).toContain("Orders hook");
    expect(held).not.toContain(MADE_SECRET);
    expect(held).not.toContain("made-up-path");
  });

  it("says when the secret could not be copied", async () => {
    const user = userEvent.setup();
    serve([existing], (state) => ({ "POST /api/v1/connections": stores(state, MADE_SECRET) }));
    show();
    const dialog = await saveWebhook(user);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("not allowed"));
    await user.click(within(dialog).getByRole("button", { name: "Copy the secret" }));
    expect(
      await within(dialog).findByText(
        "It could not be copied. Select the text and copy it yourself.",
      ),
    ).toBeVisible();
  });

  it("is gone when the person leaves the page", async () => {
    const user = userEvent.setup();
    serve([existing], (state) => ({ "POST /api/v1/connections": stores(state, MADE_SECRET) }));
    // Another page is opened: this one is hidden, not removed.
    const visit = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <main>
          <ConnectionsView />
        </main>
      </Activity>
    );
    const { client, rerender } = renderWithClient(visit("visible"));
    await saveWebhook(user);
    expect(everythingHeld(client)).toContain(MADE_SECRET);

    rerender(<QueryClientProvider client={client}>{visit("hidden")}</QueryClientProvider>);
    rerender(<QueryClientProvider client={client}>{visit("visible")}</QueryClientProvider>);
    expect(await screen.findByRole("heading", { level: 2, name: "Orders hook" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    expect(everythingHeld(client)).not.toContain(MADE_SECRET);
  });
});

describe("what was typed into a new connection", () => {
  it("is forgotten when the kind changes and when the dialog closes", async () => {
    const user = userEvent.setup();
    const { sent } = serve([existing], {
      "POST /api/v1/connections": errorResponse(500, "internal_error", "Something went wrong."),
    });
    const { client } = show();
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    // The API has seen it once, and the cache of requests with it.
    await save(user, dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(sent("POST")).toHaveLength(1);
    expect(everythingHeld(client)).toContain("made-up-password");

    await user.click(within(dialog).getByRole("button", { name: "Another kind" }));
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    expect(everythingHeld(client)).not.toContain("made-up-password");
    await user.click(within(dialog).getByRole("button", { name: KINDS.postgresql }));
    expect(within(dialog).getByLabelText("Name")).toHaveValue("");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();

    // A click next to a form does not close it; the cross does.
    await fill(user, dialog, "Password", "another-made-up-one");
    clickOutside();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(dialog).getByLabelText("Password")).toHaveValue("another-made-up-one");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await closed();
    expect(everythingHeld(client)).not.toContain("another-made-up-one");
    expect(await open(user)).toHaveAccessibleName("New connection");
  });

  it("is forgotten when the person leaves the page", async () => {
    const user = userEvent.setup();
    serve([existing], {
      "POST /api/v1/connections": errorResponse(500, "internal_error", "Something went wrong."),
    });
    const visit = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <main>
          <ConnectionsView />
        </main>
      </Activity>
    );
    const { client, rerender } = renderWithClient(visit("visible"));
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);
    await within(dialog).findByRole("alert");
    expect(everythingHeld(client)).toContain("made-up-password");

    rerender(<QueryClientProvider client={client}>{visit("hidden")}</QueryClientProvider>);
    rerender(<QueryClientProvider client={client}>{visit("visible")}</QueryClientProvider>);
    await screen.findByRole("heading", { level: 2, name: "Sales channel" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    expect(everythingHeld(client)).not.toContain("made-up-password");
    // It opens at its start again.
    expect(await open(user)).toHaveAccessibleName("New connection");
  });
});

describe("a server that cannot store connections", () => {
  it("says so plainly, keeps what was typed, and stops saying it when a save works", async () => {
    const user = userEvent.setup();
    const said = "Connections are not set up on this server, so sign-in details cannot be stored.";
    let key = false;
    serve([existing], (state) => ({
      "POST /api/v1/connections": (call) =>
        key ? stores(state)(call) : errorResponse(503, "connections_not_configured", said),
    }));
    show();
    const dialog = await open(user, "postgresql");
    await typeDatabase(user, dialog);
    await save(user, dialog);

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(said);
    expect(alert).toHaveTextContent(
      "Whoever runs this server has to give it a key for encrypting sign-in details: the setting CREDENTIALS_KEYS.",
    );
    expect(alert).toHaveTextContent("Nothing is wrong with what you typed");
    expect(within(dialog).getByLabelText("Password")).toHaveValue("made-up-password");
    expect(await axe(dialog)).toHaveNoViolations();

    // The page says it too, and the next person who starts a connection reads it before typing.
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await closed();
    expect(screen.getByText(said)).toBeVisible();
    expect(screen.getByText(/Until then nothing can be saved or tried out here/)).toBeVisible();
    const again = await open(user);
    expect(within(again).getByText(said)).toBeVisible();
    expect(within(again).getByText(/Until then a new connection cannot be saved/)).toBeVisible();

    // Whoever runs the server has set the key meanwhile.
    key = true;
    await user.click(within(again).getByRole("button", { name: KINDS.postgresql }));
    await typeDatabase(user, again);
    await save(user, again);
    await closed();
    expect(screen.queryByText(said)).not.toBeInTheDocument();
    expect(screen.queryByText(/CREDENTIALS_KEYS/)).not.toBeInTheDocument();
  });
});

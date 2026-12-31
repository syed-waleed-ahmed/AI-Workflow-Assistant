import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { RefreshNotice } from "@/components/common/refresh-notice";
import { axe } from "@/test/axe";
import { connection, TRIED_AT } from "@/test/connection-fixtures";
import { user as account } from "@/test/fixtures";
import { page, serve, show, tries } from "@/test/connections-page";
import { emptyResponse, errorResponse, jsonResponse, renderWithClient } from "@/test/utils";
import { ConnectionsView } from "./connections-view";

const database = connection("postgresql", { name: "Shop database" });
const TRY = "/api/v1/connections/conn-postgresql/test";
const NOT_SET_UP = errorResponse(
  503,
  "connections_not_configured",
  "Connections are not set up on this server, so none can be tried out.",
);

const rowOf = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li")!;

describe("ConnectionsView", () => {
  it("shows what each connection is, where it leads and how the last try went", async () => {
    const unreachable = "'hooks.slack.com' cannot be reached at the moment.";
    serve([
      connection("postgresql", { name: "Shop database", tested_at: TRIED_AT }),
      connection("slack", { name: "Sales channel", tested_at: TRIED_AT, test_error: unreachable }),
      connection("webhook", { name: "Orders hook" }),
    ]);
    const { container } = show();

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const [worked, failed, untried] = rows.map((row) => within(row));

    expect(worked!.getByRole("heading", { level: 2, name: "Shop database" })).toBeVisible();
    expect(rows[0]).toHaveTextContent("PostgreSQL database");
    expect(rows[0]).toHaveTextContent("shop on db.example.com");
    expect(worked!.getByText("Worked")).toBeVisible();
    expect(worked!.getByText(/^Tried out/).querySelector("time")).toHaveAttribute(
      "datetime",
      TRIED_AT,
    );
    expect(worked!.getByRole("status")).toBeEmptyDOMElement();

    expect(rows[1]).toHaveTextContent("Slack channel");
    expect(rows[1]).toHaveTextContent("#sales on Slack");
    expect(failed!.getByText("Failed")).toBeVisible();
    expect(failed!.getByRole("status")).toHaveTextContent(unreachable);

    expect(rows[2]).toHaveTextContent("Webhook");
    expect(rows[2]).toHaveTextContent("hooks.example.com");
    expect(untried!.getByText("Not tried out yet")).toBeVisible();
    expect(rows[2]).not.toHaveTextContent("Tried out");

    for (const name of ["Try it out", "Change", "Delete connection"]) {
      expect(untried!.getByRole("button", { name: `${name}: Orders hook` })).toBeEnabled();
    }
    // It is on the page for everybody, and a screen reader hears it at the button.
    expect(screen.getByText("Nobody gets a message from it.")).toBeVisible();
    expect(untried!.getByRole("button", { name: /^Try it out/ })).toHaveAccessibleDescription(
      "Nobody gets a message from it.",
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("says what a connection is for when there is none, and offers a new one once", async () => {
    serve([]);
    const { container } = show();
    expect(await screen.findByRole("heading", { name: "No connections yet" })).toBeVisible();
    const words = screen.getByText(/A connection holds the sign-in/);
    expect(words).toHaveTextContent("a place that a workflow reads data from or sends messages to");
    expect(words).toHaveTextContent("stored encrypted and are never shown again");
    expect(screen.getAllByRole("button", { name: "New connection" })).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows an error with another try when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve([], {
      "GET /api/v1/connections": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [database], total: 1 }),
    });
    show();
    expect(screen.getByRole("status")).toHaveTextContent("Loading connections");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your connections could not be loaded");
    fails = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the list and says so when it cannot be refreshed", async () => {
    let fails = false;
    serve([], {
      "GET /api/v1/connections": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [database], total: 1 }),
    });
    const { client } = renderWithClient(
      <>
        <RefreshNotice />
        {page}
      </>,
    );
    await rowOf("Shop database");

    fails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["connections"] });
      // The page hears of the failure a moment later.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText(/This page could not be refreshed/)).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "Shop database" })).toBeVisible();
    expect(screen.queryByText("Your connections could not be loaded")).not.toBeInTheDocument();
  });

  it("says how many more there are than it can list", async () => {
    serve([], { "GET /api/v1/connections": { items: [database], total: 130 } });
    show();
    expect(await screen.findByText("These are the newest 1 of 130.")).toBeVisible();
  });

  it("tries a connection out and shows what the API found", async () => {
    const user = userEvent.setup();
    let answer: (response: Response) => void = () => {};
    const { state, sent } = serve([database], {
      [`POST ${TRY}`]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    show();
    const row = await rowOf("Shop database");
    const status = within(row).getByRole("status");
    const button = within(row).getByRole("button", { name: "Try it out: Shop database" });
    expect(row).toHaveTextContent("Not tried out yet");

    button.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(status).toHaveTextContent("Trying it out…"));
    // Busy, but not disabled: a disabled button would drop the focus of whoever uses the keyboard.
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toBeEnabled();
    expect(button).toHaveFocus();
    // A second press while it runs starts nothing.
    await user.keyboard("{Enter}");
    await user.click(button);

    const tried = { ...database, tested_at: TRIED_AT };
    state.items = [tried];
    const message = "Signed in to shop on db.example.com.";
    await act(async () => answer(jsonResponse({ ok: true, message, connection: tried })));

    await waitFor(() => expect(status).toHaveTextContent(message));
    expect(within(row).getByText("Worked")).toBeVisible();
    expect(row.querySelector("time")).toHaveAttribute("datetime", TRIED_AT);
    expect(row).not.toHaveTextContent("Not tried out yet");
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(button).not.toHaveAttribute("aria-busy");
    expect(button).toHaveFocus();
    expect(sent("POST")).toHaveLength(1);
    expect(sent("POST")[0]?.body).toBeUndefined();
  });

  it("shows why a connection does not work, and keeps saying it", async () => {
    const user = userEvent.setup();
    const refused = "The database does not accept this user name or password.";
    serve([database], (state) => ({
      [`POST ${TRY}`]: tries(state, "conn-postgresql", false, refused),
    }));
    const { client } = show();
    const row = await rowOf("Shop database");
    await user.click(within(row).getByRole("button", { name: /^Try it out/ }));

    const status = within(row).getByRole("status");
    await waitFor(() => expect(status).toHaveTextContent(refused));
    expect(status).toHaveClass("text-destructive-text");
    expect(within(row).getByText("Failed")).toBeVisible();

    // The list is read again, and says the same.
    await act(() => client.refetchQueries({ queryKey: ["connections"] }));
    expect(status).toHaveTextContent(refused);
  });

  it("says when a connection could not be tried out at all, and leaves its state alone", async () => {
    const user = userEvent.setup();
    const slow = "Too many requests. Please slow down and try again shortly.";
    const { api } = serve([{ ...database, tested_at: TRIED_AT }], {
      [`POST ${TRY}`]: errorResponse(429, "rate_limited", slow),
    });
    show();
    const row = await rowOf("Shop database");
    const lists = () =>
      api.calls.filter((call) => call.method === "GET" && call.path === "/api/v1/connections");
    const before = lists().length;
    await user.click(within(row).getByRole("button", { name: /^Try it out/ }));

    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent(slow));
    expect(within(row).getByText("Worked")).toBeVisible();
    // It may have been deleted elsewhere, so the list is read again.
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
  });

  it("does not come back to what an old try said", async () => {
    const user = userEvent.setup();
    const message = "Signed in to shop on db.example.com.";
    serve([database], (state) => ({
      [`POST ${TRY}`]: tries(state, "conn-postgresql", true, message),
    }));
    // Another page is opened: this one is hidden, not removed.
    const visit = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <main>
          <ConnectionsView />
        </main>
      </Activity>
    );
    const { client, rerender } = renderWithClient(visit("visible"));
    await user.click(await screen.findByRole("button", { name: "Try it out: Shop database" }));
    expect(await screen.findByText(message)).toBeVisible();

    rerender(<QueryClientProvider client={client}>{visit("hidden")}</QueryClientProvider>);
    rerender(<QueryClientProvider client={client}>{visit("visible")}</QueryClientProvider>);
    const row = await rowOf("Shop database");
    expect(within(row).getByText("Worked")).toBeVisible();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });

  it("says nothing about a try whose details were replaced while it ran", async () => {
    const user = userEvent.setup();
    // The API tried the details that it had. When it came back there were others, so it kept no
    // result, and the connection counts as never tried.
    const { sent } = serve([database], {
      [`POST ${TRY}`]: {
        ok: true,
        message: "Signed in to shop on db.example.com.",
        connection: database,
      },
    });
    show();
    const row = await rowOf("Shop database");
    const button = within(row).getByRole("button", { name: /^Try it out/ });
    await user.click(button);
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));

    expect(within(row).getByRole("status")).toBeEmptyDOMElement();
    expect(within(row).getByText("Not tried out yet")).toBeVisible();
  });

  it("deletes after a confirmation that names the workflows that use it", async () => {
    const user = userEvent.setup();
    const hook = connection("webhook", { name: "Orders hook" });
    const { state, sent } = serve([database, hook], {
      "GET /api/v1/connections/conn-postgresql/uses": {
        workflows: [
          { workflow_id: "w-1", name: "Monthly orders", in_draft: true, in_published: true },
          { workflow_id: "w-2", name: "Stock check", in_draft: true, in_published: false },
          { workflow_id: "w-3", name: "Weekly sales", in_draft: false, in_published: true },
        ],
      },
      "DELETE /api/v1/connections/conn-postgresql": () => {
        state.items = [hook];
        return emptyResponse();
      },
    });
    show();
    const button = await screen.findByRole("button", { name: "Delete connection: Shop database" });
    await user.click(button);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this connection?" });
    expect(dialog).toHaveTextContent("Shop database");
    expect(await within(dialog).findByText("3 workflows use it:")).toBeVisible();
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Monthly orders, in its published version and its draft",
      "Stock check, in its draft, which is not published",
      "Weekly sales, in its published version",
    ]);
    expect(dialog).toHaveTextContent(
      "A run fails at the step with this connection until you choose another one there",
    );
    // The names are part of what a screen reader says when the question opens.
    expect(dialog).toHaveAccessibleDescription(/Monthly orders/);
    expect(await axe(dialog)).toHaveNoViolations();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(button).toHaveFocus());
    expect(sent("DELETE")).toHaveLength(0);

    await user.click(button);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete connection",
      }),
    );
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(screen.queryByText("Shop database")).not.toBeInTheDocument();
    expect(sent("DELETE")).toHaveLength(1);
    // The row with the button that opened the question is gone.
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Connections" })).toHaveFocus(),
    );
  });

  it("says so when no workflow uses the connection, or only a draft does", async () => {
    const user = userEvent.setup();
    const uses = { workflows: [] as object[] };
    serve([database], { "GET /api/v1/connections/conn-postgresql/uses": () => jsonResponse(uses) });
    show();
    const button = await screen.findByRole("button", { name: "Delete connection: Shop database" });
    await user.click(button);
    let dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText("No workflow uses it.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // Asked again every time: a workflow was saved with this connection in the meantime.
    uses.workflows = [
      { workflow_id: "w-2", name: "Stock check", in_draft: true, in_published: false },
    ];
    await user.click(button);
    dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText("One workflow uses it:")).toBeVisible();
    expect(dialog).toHaveTextContent("Stock check, in its draft, which is not published");
    expect(dialog).toHaveTextContent(
      "A draft cannot be published until its step has another connection.",
    );
  });

  it("still warns when the workflows cannot be named", async () => {
    const user = userEvent.setup();
    serve([database], {
      "GET /api/v1/connections/conn-postgresql/uses": () =>
        errorResponse(500, "internal_error", "Something went wrong."),
    });
    show();
    await user.click(
      await screen.findByRole("button", { name: "Delete connection: Shop database" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      await within(dialog).findByText(/A workflow that uses this connection fails at that step/),
    ).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Delete connection" })).toBeEnabled();
  });

  it("keeps the connection when the API refuses to delete it", async () => {
    const user = userEvent.setup();
    const said = vi.spyOn(toast, "error");
    serve([database], {
      "GET /api/v1/connections/conn-postgresql/uses": { workflows: [] },
      "DELETE /api/v1/connections/conn-postgresql": errorResponse(
        500,
        "internal_error",
        "Something went wrong on our side. Please try again.",
      ),
    });
    show();
    const button = await screen.findByRole("button", { name: "Delete connection: Shop database" });
    await user.click(button);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete connection",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(said).toHaveBeenCalledWith("Something went wrong on our side. Please try again.");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("says before anything is typed that the server has no key, until a request shows it has one", async () => {
    const user = userEvent.setup();
    serve([database], (state) => ({
      "GET /api/v1/auth/me": { ...account, connections_ready: false },
      [`POST ${TRY}`]: tries(state, "conn-postgresql", true, "Signed in."),
    }));
    show();
    const row = await rowOf("Shop database");

    const notice = await screen.findByText(/Whoever runs this server/);
    expect(notice).toHaveTextContent("CREDENTIALS_KEYS");
    expect(screen.getByText("Connections are not set up on this server.")).toBeVisible();

    // The key was set since the account was read: a request that needs it has worked.
    await user.click(within(row).getByRole("button", { name: /^Try it out/ }));
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent("Signed in."));
    expect(screen.queryByText(/CREDENTIALS_KEYS/)).not.toBeInTheDocument();
  });

  it("says plainly when the server cannot work with connections, until it can", async () => {
    const user = userEvent.setup();
    let key = false;
    serve([database], (state) => ({
      [`POST ${TRY}`]: (call) =>
        key ? tries(state, "conn-postgresql", true, "Signed in.")(call) : NOT_SET_UP.clone(),
    }));
    const { container } = show();
    const row = await rowOf("Shop database");
    expect(screen.queryByText(/CREDENTIALS_KEYS/)).not.toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: /^Try it out/ }));
    // At the row, in the words of the API.
    await waitFor(() =>
      expect(within(row).getByRole("status")).toHaveTextContent(
        "Connections are not set up on this server, so none can be tried out.",
      ),
    );
    // And for the page as a whole, with who can change it.
    const notice = screen.getByText(/Whoever runs this server/);
    expect(notice).toHaveTextContent("a key for encrypting sign-in details");
    expect(notice).toHaveTextContent("CREDENTIALS_KEYS");
    expect(notice).toHaveTextContent("Until then nothing can be saved or tried out here.");
    expect(row).toHaveTextContent("Not tried out yet");
    expect(await axe(container)).toHaveNoViolations();

    key = true;
    await user.click(within(row).getByRole("button", { name: /^Try it out/ }));
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent("Signed in."));
    expect(screen.queryByText(/CREDENTIALS_KEYS/)).not.toBeInTheDocument();
  });
});

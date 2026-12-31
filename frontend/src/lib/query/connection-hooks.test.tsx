import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import { connectionsApi } from "@/lib/api/endpoints";
import type { ConnectionList, SavedConnection, User } from "@/lib/api/types";
import { connection, MADE_SECRET, TRIED_AT } from "@/test/connection-fixtures";
import { user as account } from "@/test/fixtures";
import { createTestQueryClient, renderWithClient } from "@/test/utils";
import {
  useChangeConnection,
  useConnections,
  useConnectionsNotSetUp,
  useCreateConnection,
  useDeleteConnection,
  useTestConnection,
} from "./connection-hooks";
import { queryKeys } from "./keys";

const database = connection("postgresql");
const channel = connection("slack");
const TYPED = "typed-pass-7f3a";
const NO_KEY = new ApiError(
  503,
  "connections_not_configured",
  "Connections are not set up on this server, so sign-in details cannot be stored.",
);

/** A client that knows the account, and the list if there is one. */
function clientWith(items: ConnectionList["items"] | null, workflows = true): QueryClient {
  const client = createTestQueryClient();
  client.setQueryData<User>(queryKeys.me, { ...account, workflows_enabled: workflows });
  if (items) {
    client.setQueryData<ConnectionList>(queryKeys.connections, { items, total: items.length });
  }
  return client;
}

const cached = (client: QueryClient) => client.getQueryData<ConnectionList>(queryKeys.connections);

/** Everything that the client still holds, as text. */
function held(client: QueryClient): string {
  return JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);
}

/** Long enough for what nobody looks at any more to be thrown away. */
const moment = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

function ListProbe() {
  const connections = useConnections();
  return <p>{connections.data ? `listed ${connections.data.total}` : "nothing listed"}</p>;
}

function Probe() {
  const create = useCreateConnection();
  const change = useChangeConnection();
  const test = useTestConnection();
  const remove = useDeleteConnection();
  const notSetUp = useConnectionsNotSetUp();
  const hook = { kind: "webhook", url: `https://hooks.example.com/in/${TYPED}` } as const;
  const login = { ...hook, signing_secret: TYPED };
  return (
    <>
      <button onClick={() => create.mutate({ name: "Hook", details: hook })}>Create</button>
      <button onClick={() => change.mutate({ id: database.id, name: "Shop" })}>Rename</button>
      <button onClick={() => change.mutate({ id: database.id, details: login })}>Replace</button>
      <button onClick={() => test.mutate(database.id)}>Try</button>
      <button onClick={() => remove.mutate(database.id)}>Delete</button>
      <p>shown {create.data?.signing_secret ?? change.data?.signing_secret ?? "nothing"}</p>
      <p>said {test.data?.message ?? "nothing"}</p>
      <p>create {create.status}</p>
      <p>server {notSetUp ?? "fine"}</p>
    </>
  );
}

const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("useConnections", () => {
  it("asks for every connection at once", async () => {
    const list = vi
      .spyOn(connectionsApi, "list")
      .mockResolvedValue({ items: [database], total: 1 });
    renderWithClient(<ListProbe />, clientWith(null));
    expect(await screen.findByText("listed 1")).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith({ limit: 100 });
  });

  it("asks nothing on a server without workflows", async () => {
    const list = vi.spyOn(connectionsApi, "list").mockResolvedValue({ items: [], total: 0 });
    renderWithClient(<ListProbe />, clientWith(null, false));
    await moment();
    expect(screen.getByText("nothing listed")).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });
});

describe("changes to connections", () => {
  it("puts a new connection first, and keeps its signing secret out of the list", async () => {
    const saved: SavedConnection = {
      ...connection("webhook", { id: "new", name: "Hook" }),
      signing_secret: MADE_SECRET,
    };
    vi.spyOn(connectionsApi, "create").mockResolvedValue(saved);
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Create");

    // The form that sent it can show the secret once.
    expect(await screen.findByText(`shown ${MADE_SECRET}`)).toBeInTheDocument();
    expect(cached(client)).toEqual({
      items: [connection("webhook", { id: "new", name: "Hook" }), database],
      total: 2,
    });
    expect(client.getQueryState(queryKeys.connections)?.isInvalidated).toBe(true);
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state),
      ),
    ).not.toContain(MADE_SECRET);
  });

  it("forgets what was typed and what was shown once, as soon as nobody looks at it", async () => {
    const saved = { ...connection("webhook", { id: "new" }), signing_secret: MADE_SECRET };
    vi.spyOn(connectionsApi, "create").mockResolvedValue(saved);
    const client = clientWith([database]);
    const { unmount } = renderWithClient(<Probe />, client);
    await click("Create");
    await screen.findByText(`shown ${MADE_SECRET}`);
    expect(held(client)).toContain(TYPED);

    unmount();
    await moment();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(held(client)).not.toContain(MADE_SECRET);
    expect(held(client)).not.toContain(TYPED);
  });

  it("forgets what was typed into a request that was refused, when it is sent again", async () => {
    const create = vi
      .spyOn(connectionsApi, "create")
      .mockRejectedValueOnce(new ApiError(429, "connection_limit_reached", "Delete one."))
      .mockReturnValue(new Promise(() => {}));
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Create");
    expect(await screen.findByText("create error")).toBeInTheDocument();
    await click("Create");
    await moment();
    expect(create).toHaveBeenCalledTimes(2);
    // Only the request that is on its way is still there.
    expect(client.getMutationCache().getAll()).toHaveLength(1);
  });

  it("puts a changed connection where it stood", async () => {
    const renamed = { ...database, name: "Shop", signing_secret: null };
    const change = vi.spyOn(connectionsApi, "change").mockResolvedValue(renamed);
    const client = clientWith([channel, database]);
    renderWithClient(<Probe />, client);
    await click("Rename");
    await waitFor(() =>
      expect(cached(client)).toEqual({ items: [channel, { ...database, name: "Shop" }], total: 2 }),
    );
    expect(change).toHaveBeenCalledWith(database.id, { name: "Shop" });
    expect(client.getQueryState(queryKeys.connections)?.isInvalidated).toBe(true);
  });

  it("hands on a signing secret that new details brought, and keeps it out of the list", async () => {
    const replaced = { ...database, summary: "hooks.example.com", signing_secret: MADE_SECRET };
    vi.spyOn(connectionsApi, "change").mockResolvedValue(replaced);
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Replace");
    expect(await screen.findByText(`shown ${MADE_SECRET}`)).toBeInTheDocument();
    expect(cached(client)?.items).toEqual([{ ...database, summary: "hooks.example.com" }]);
  });

  it("reads the list again when a connection could not be changed", async () => {
    vi.spyOn(connectionsApi, "change").mockRejectedValue(
      new ApiError(404, "not_found", "Connection not found."),
    );
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Rename");
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.connections)?.isInvalidated).toBe(true),
    );
    expect(cached(client)?.total).toBe(1);
  });

  it("shows the state of a connection that was tried out", async () => {
    const tried = { ...database, tested_at: TRIED_AT, test_error: "Refused." };
    vi.spyOn(connectionsApi, "test").mockResolvedValue({
      ok: false,
      message: "Refused.",
      connection: tried,
    });
    const client = clientWith([channel, database]);
    renderWithClient(<Probe />, client);
    await click("Try");
    expect(await screen.findByText("said Refused.")).toBeInTheDocument();
    expect(cached(client)?.items).toEqual([channel, tried]);
  });

  it("reads the list again when a connection could not be tried out", async () => {
    vi.spyOn(connectionsApi, "test").mockRejectedValue(
      new ApiError(404, "not_found", "Connection not found."),
    );
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Try");
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.connections)?.isInvalidated).toBe(true),
    );
  });

  it("takes a deleted connection off the list at once", async () => {
    const remove = vi.spyOn(connectionsApi, "remove").mockResolvedValue(undefined);
    const client = clientWith([channel, database]);
    renderWithClient(<Probe />, client);
    await click("Delete");
    await waitFor(() => expect(cached(client)).toEqual({ items: [channel], total: 1 }));
    expect(remove).toHaveBeenCalledWith(database.id);
  });

  it("keeps the list and reads it again when a connection could not be deleted", async () => {
    vi.spyOn(connectionsApi, "remove").mockRejectedValue(
      new ApiError(404, "not_found", "Connection not found."),
    );
    const client = clientWith([database]);
    renderWithClient(<Probe />, client);
    await click("Delete");
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.connections)?.isInvalidated).toBe(true),
    );
    expect(cached(client)?.total).toBe(1);
  });
});

describe("a server without a key for connections", () => {
  it("is remembered from the answer that said so, until a request that needs the key works", async () => {
    vi.spyOn(connectionsApi, "create").mockRejectedValue(NO_KEY);
    vi.spyOn(connectionsApi, "change").mockResolvedValue({ ...database, name: "Shop" });
    vi.spyOn(connectionsApi, "test").mockResolvedValue({
      ok: true,
      message: "Signed in.",
      connection: { ...database, tested_at: TRIED_AT },
    });
    renderWithClient(<Probe />, clientWith([database]));
    expect(screen.getByText("server fine")).toBeInTheDocument();

    await click("Create");
    expect(await screen.findByText(`server ${NO_KEY.message}`)).toBeInTheDocument();

    // A name is stored without the key, so this says nothing about it.
    await click("Rename");
    await moment();
    expect(screen.getByText(`server ${NO_KEY.message}`)).toBeInTheDocument();

    await click("Try");
    expect(await screen.findByText("server fine")).toBeInTheDocument();
  });

  it("is also learned from a connection that could not be tried out", async () => {
    vi.spyOn(connectionsApi, "test").mockRejectedValue(
      new ApiError(503, "connections_not_configured", "None can be tried out."),
    );
    renderWithClient(<Probe />, clientWith([database]));
    await click("Try");
    expect(await screen.findByText("server None can be tried out.")).toBeInTheDocument();
  });

  it("is not assumed after another refusal", async () => {
    vi.spyOn(connectionsApi, "create").mockRejectedValue(
      new ApiError(503, "server_busy", "The server is busy."),
    );
    renderWithClient(<Probe />, clientWith([database]));
    await click("Create");
    expect(await screen.findByText("create error")).toBeInTheDocument();
    expect(screen.getByText("server fine")).toBeInTheDocument();
  });
});

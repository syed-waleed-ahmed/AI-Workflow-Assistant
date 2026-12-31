import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  AssistantConversation,
  AssistantMessage,
  WorkflowDefinition,
  WorkflowStep,
} from "@/lib/api/types";
import { isWaiting } from "@/lib/query/assistant-hooks";
import { axe } from "@/test/axe";
import { PATH, serveBuilder, showBuilder, stepNames } from "@/test/builder";
import { user as account } from "@/test/fixtures";
import { emptyResponse, errorResponse, jsonResponse, type Route } from "@/test/utils";
import { definition } from "@/test/workflow-fixtures";

const SAVE = { timeout: 3000 };
/** An answer is looked for every two seconds. */
const ANSWERED = { timeout: 4500 };
const NOW = definition.steps as WorkflowStep[];
const STEPS = ["Sales", "Revenue", "Big drop", "Approve", "Notify"];
const ASSISTANT = `${PATH}/assistant`;
const IDS = [1, 2, 3].map((number) => `a0000000-0000-4000-8000-00000000000${number}`);

/** Another limit for the drop, a new total, no approval, and the message right after the drop. */
const PROPOSAL: WorkflowDefinition = {
  format: 1,
  steps: [
    NOW[0]!,
    NOW[1]!,
    { ...NOW[2]!, config: { ...NOW[2]!.config, value: -20 } } as WorkflowStep,
    { ...NOW[4]!, needs: [{ step: "big_drop", branch: "yes" }] } as WorkflowStep,
    {
      id: "total",
      name: "Total",
      type: "compute",
      needs: [{ step: "sales" }],
      config: { input: "sales", tool: "aggregate", args: {} },
    },
  ],
};

function message(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: IDS[0]!,
    request: "Alert me at a drop of 20% without asking, and add the total.",
    status: "answered",
    answer: "I changed the limit, removed the approval and added the total.",
    proposal: PROPOSAL,
    problems: [],
    for_person: [],
    error: null,
    decision: null,
    created_at: "2026-12-31T10:00:00Z",
    finished_at: "2026-12-31T10:00:20Z",
    ...overrides,
  };
}

/** An assistant that keeps its conversation like the real one, and answers when the test says so. */
function assistant(items: AssistantMessage[] = [], changes: Partial<AssistantConversation> = {}) {
  const talk: AssistantConversation = {
    items,
    requests_today: items.length,
    daily_limit: 20,
    available_at: null,
    ...changes,
  };
  const routes: Record<string, Route> = {
    [`GET ${ASSISTANT}`]: () => jsonResponse(talk),
    [`POST ${ASSISTANT}`]: ({ body }) => {
      const asked = message({
        id: IDS[talk.items.length]!,
        request: (body as { request: string }).request,
        status: "queued",
        answer: null,
        proposal: null,
        finished_at: null,
      });
      talk.items = [...talk.items, asked];
      talk.requests_today += 1;
      return jsonResponse(asked, 202);
    },
    [`DELETE ${ASSISTANT}`]: () => {
      talk.items = talk.items.filter(isWaiting);
      return emptyResponse();
    },
  };
  for (const id of IDS) {
    routes[`PATCH ${ASSISTANT}/${id}`] = ({ body }) => {
      const { decision } = body as { decision: "accepted" | "rejected" };
      talk.items = talk.items.map((item) => (item.id === id ? { ...item, decision } : item));
      return jsonResponse(talk.items.find((item) => item.id === id));
    };
    routes[`DELETE ${ASSISTANT}/${id}`] = () => {
      talk.items = talk.items.filter((item) => item.id !== id);
      return emptyResponse();
    };
  }
  /** The worker has answered what was waiting. */
  const answer = (changes: Partial<AssistantMessage>) => {
    talk.items = talk.items.map((item) =>
      isWaiting(item)
        ? { ...item, status: "answered", finished_at: "2026-12-31T10:00:20Z", ...changes }
        : item,
    );
  };
  return { talk, routes, answer };
}

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Assistant" }));
  return screen.findByRole("dialog", { name: "Assistant" });
};

const changes = (proposal: HTMLElement) =>
  within(within(proposal).getAllByRole("list")[0]!)
    .getAllByRole("listitem")
    .map((item) => item.textContent);

describe("the assistant of the builder", () => {
  it("is asked about the draft of the page and shows the answer once it is there", async () => {
    const user = userEvent.setup();
    const helper = assistant();
    const served = serveBuilder(undefined, helper.routes);
    const { container } = showBuilder();

    // Nothing is asked for until the panel is opened.
    await screen.findByRole("button", { name: "Assistant" });
    expect(served.sent("GET", ASSISTANT)).toHaveLength(0);

    const panel = await open(user);
    const field = within(panel).getByRole("textbox", { name: "Your request" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(await within(panel).findByText("20 of 20 requests left in 24 hours.")).toBeVisible();
    expect(panel).toHaveTextContent("Rows of your data are not sent.");
    expect(within(panel).getByRole("button", { name: "Ask" })).toBeDisabled();

    // An example is written into the field and not sent.
    await user.click(
      within(panel).getByRole("button", { name: "Stop the run when the data has no rows." }),
    );
    expect(field).toHaveValue("Stop the run when the data has no rows.");
    expect(field).toHaveFocus();
    expect(served.sent("POST", ASSISTANT)).toHaveLength(0);
    expect(await axe(container.ownerDocument.body)).toHaveNoViolations();

    await user.clear(field);
    await user.type(field, "  What does it do?{Enter}");
    await waitFor(() => expect(served.sent("POST", ASSISTANT)).toHaveLength(1));
    expect(served.sent("POST", ASSISTANT)[0]!.body).toEqual({
      request: "What does it do?",
      definition,
    });
    expect(await within(panel).findByText(/^Waiting for its turn\./)).toBeVisible();
    expect(field).toHaveValue("");
    expect(panel).toHaveTextContent("The assistant answers one request at a time.");
    await user.type(field, "And then?{Enter}");
    expect(served.sent("POST", ASSISTANT)).toHaveLength(1);

    helper.answer({ answer: "It watches the revenue of the last month." });
    expect(
      await within(panel).findByText("It watches the revenue of the last month.", {}, ANSWERED),
    ).toBeVisible();
    expect(panel).toHaveTextContent("19 of 20 requests left in 24 hours.");
    expect(within(panel).queryByRole("region", { name: "Proposal" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Ask" })).toBeEnabled();
  }, 15_000);

  it("shows a proposal as what it changes in the draft, and taking it is one change", async () => {
    const user = userEvent.setup();
    const helper = assistant([
      message({
        problems: ["'Total' cannot run as it is. Choose what to add up."],
        for_person: ["'Notify' needs a connection."],
      }),
    ]);
    const served = serveBuilder(undefined, helper.routes);
    const { container } = showBuilder();
    const panel = await open(user);
    const proposal = await within(panel).findByRole("region", { name: "Proposal" });
    expect(changes(proposal)).toEqual([
      "Big drop · Condition: its settingsChanged",
      "Notify · Send a message: what it runs afterChanged",
      "Total · ComputeNew",
      "Approve · ApprovalRemoved",
    ]);
    expect(proposal).toHaveTextContent("Still wrong in the proposal");
    expect(proposal).toHaveTextContent("'Total' cannot run as it is. Choose what to add up.");
    expect(proposal).toHaveTextContent("Left for you to choose");
    expect(proposal).toHaveTextContent("'Notify' needs a connection.");
    expect(proposal).toHaveTextContent("Undo takes that back.");
    expect(await axe(container.ownerDocument.body)).toHaveNoViolations();

    await user.click(within(proposal).getByRole("button", { name: "Take the proposal" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Assistant" })).toHaveFocus();
    expect(await stepNames()).toEqual(["Sales", "Revenue", "Big drop", "Notify", "Total"]);
    expect(await screen.findByText("The draft has the steps of the proposal now.")).toBeVisible();
    await waitFor(() =>
      expect(served.sent("PATCH", `${ASSISTANT}/${IDS[0]}`).map((call) => call.body)).toEqual([
        { decision: "accepted" },
      ]),
    );
    // Saved like any other edit, and not published.
    await waitFor(() => expect(served.state.workflow.definition).toEqual(PROPOSAL), SAVE);
    expect(served.sent("POST", `${PATH}/publish`)).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await stepNames()).toEqual(STEPS);

    const again = await open(user);
    expect(await within(again).findByText("You took this proposal.")).toBeVisible();
    expect(within(again).queryByRole("button", { name: "Take the proposal" })).toBeNull();
  }, 15_000);

  it("compares a proposal with the draft of this moment", async () => {
    const user = userEvent.setup();
    const same = message({ proposal: definition as WorkflowDefinition });
    serveBuilder(undefined, assistant([same]).routes);
    showBuilder();
    const panel = await open(user);
    const proposal = await within(panel).findByRole("region", { name: "Proposal" });
    expect(proposal).toHaveTextContent("The draft has these steps already.");
    expect(within(proposal).queryByRole("button", { name: "Take the proposal" })).toBeNull();
    expect(within(proposal).getByRole("button", { name: "Dismiss" })).toBeVisible();
  });

  it("dismisses a proposal, removes a failed request, stops a waiting one and clears the rest", async () => {
    const user = userEvent.setup();
    const helper = assistant([
      message(),
      message({
        id: IDS[1]!,
        request: "Send it to the board.",
        status: "failed",
        answer: null,
        proposal: null,
        error: "The AI model could not be reached.",
      }),
      message({
        id: IDS[2]!,
        request: "Add the margin.",
        status: "running",
        answer: null,
        proposal: null,
        finished_at: null,
      }),
    ]);
    const served = serveBuilder(undefined, helper.routes);
    showBuilder();
    const panel = await open(user);

    await user.click(await within(panel).findByRole("button", { name: "Dismiss" }));
    expect(await within(panel).findByText("You dismissed this proposal.")).toBeVisible();
    expect(served.sent("PATCH", `${ASSISTANT}/${IDS[0]}`)[0]!.body).toEqual({
      decision: "rejected",
    });
    expect(within(panel).getByRole("alert")).toHaveTextContent(
      "The AI model could not be reached.",
    );
    await user.click(within(panel).getByRole("button", { name: "Remove this request" }));
    await waitFor(() => expect(within(panel).queryByText("Send it to the board.")).toBeNull());

    expect(within(panel).getByText(/^The assistant reads the draft/)).toBeVisible();
    expect(within(panel).getByRole("button", { name: "Ask" })).toBeDisabled();
    await user.click(within(panel).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(within(panel).queryByText("Add the margin.")).toBeNull());
    expect(served.sent("DELETE", `${ASSISTANT}/${IDS[2]}`)).toHaveLength(1);
    expect(panel).toHaveTextContent("17 of 20 requests left in 24 hours.");

    await user.click(within(panel).getByRole("button", { name: "Clear the conversation" }));
    expect(
      await within(panel).findByRole("button", { name: "Stop the run when the data has no rows." }),
    ).toBeVisible();
    expect(helper.talk.items).toEqual([]);
    // Nothing of all this touched the draft.
    expect(served.saves()).toEqual([]);
  }, 15_000);

  it("takes Stop away when a waiting request fails, and does not turn it into Remove", async () => {
    const user = userEvent.setup();
    const helper = assistant([
      message({ status: "running", answer: null, proposal: null, finished_at: null }),
    ]);
    serveBuilder(undefined, helper.routes);
    showBuilder();
    const panel = await open(user);
    const stop = await within(panel).findByRole("button", { name: "Stop" });

    helper.answer({ status: "failed", error: "The AI model could not be reached." });
    const remove = await within(panel).findByRole(
      "button",
      { name: "Remove this request" },
      ANSWERED,
    );
    // A finger on its way to Stop must not find another button under it: Remove is a new one.
    expect(stop).not.toBeInTheDocument();
    expect(remove).toBeVisible();
  }, 10_000);

  it("says why no request can be sent, and what the API refused", async () => {
    const user = userEvent.setup();
    const used = assistant([], { requests_today: 20 });
    serveBuilder(undefined, used.routes);
    const first = showBuilder();
    let panel = await open(user);
    expect(
      await within(panel).findByText("You have used all 20 requests of the last 24 hours."),
    ).toBeVisible();
    await user.type(within(panel).getByRole("textbox", { name: "Your request" }), "Add a total");
    expect(within(panel).getByRole("button", { name: "Ask" })).toBeDisabled();
    first.unmount();

    const site = assistant([], { available_at: "2027-01-01T08:00:00Z" });
    serveBuilder(undefined, site.routes);
    const second = showBuilder();
    panel = await open(user);
    expect(
      await within(panel).findByText(/^The AI model's daily allowance for this site is used up\./),
    ).toBeVisible();
    second.unmount();

    const busy = "The assistant is still working on your last request. Wait for its answer first.";
    const refusing = assistant();
    serveBuilder(undefined, {
      ...refusing.routes,
      [`POST ${ASSISTANT}`]: errorResponse(409, "assistant_busy", busy),
    });
    showBuilder();
    panel = await open(user);
    const field = within(panel).getByRole("textbox", { name: "Your request" });
    await within(panel).findByText("20 of 20 requests left in 24 hours.");
    await user.type(field, "Add a total{Enter}");
    expect(await within(panel).findByRole("alert")).toHaveTextContent(busy);
    expect(field).toHaveValue("Add a total");
  }, 15_000);

  it("is not offered on a server without one", async () => {
    serveBuilder(undefined, { "GET /api/v1/auth/me": { ...account, assistant_enabled: false } });
    showBuilder();
    await screen.findByRole("button", { name: "Versions" });
    expect(screen.queryByRole("button", { name: "Assistant" })).toBeNull();
  });
});

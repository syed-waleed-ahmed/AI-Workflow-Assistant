import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { describe, expect, it } from "vitest";
import type { Approval, Run } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { errorResponse, jsonResponse, mockApi, renderWithClient, type Route } from "@/test/utils";
import { approval, RUN_ID, waitingRun } from "@/test/workflow-fixtures";
import { ApprovalsView } from "./approvals-view";

const first = approval();
const second = approval({ id: "step-other", name: "Order more stock", is_test: true, message: "" });

const ANSWERED = {
  approve: waitingRun({ status: "running" }),
  reject: waitingRun({ status: "cancelled", finished_at: "2026-12-30T10:05:00Z" }),
};

/** An API with these approvals; an answered one is gone from the next list. */
function serve(waiting: Approval[], overrides: Record<string, Route> = {}) {
  let items = waiting;
  const answer =
    (id: string) =>
    ({ body }: { body: unknown }) => {
      items = items.filter((item) => item.id !== id);
      return jsonResponse(ANSWERED[(body as { decision: "approve" | "reject" }).decision] as Run);
    };
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/approvals": () => jsonResponse({ items, total: items.length }),
    ...Object.fromEntries(
      waiting.map(({ id }) => [`POST /api/v1/approvals/${id}`, answer(id)] as const),
    ),
    ...overrides,
  });
  return { api, remove: (id: string) => (items = items.filter((item) => item.id !== id)) };
}

const show = () =>
  renderWithClient(
    <main>
      <ApprovalsView />
    </main>,
  );

describe("ApprovalsView", () => {
  it("lists what waits in the order of the API, each with its workflow and its run", async () => {
    serve([first, second]);
    const { container } = show();

    const items = await screen.findAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole("heading")).toHaveTextContent("Approve the alert");
    expect(items[0]).toHaveTextContent("Weekly sales check");
    expect(items[0]).toHaveTextContent(/Waits since/);
    expect(items[0]).toHaveTextContent("Revenue fell by 15.75%.");
    expect(within(items[0]!).getByRole("link", { name: "Open the run" })).toHaveAttribute(
      "href",
      `/app/runs/${RUN_ID}`,
    );
    expect(items[0]).not.toHaveTextContent("Test");
    expect(within(items[1]!).getByText("Test: nothing is sent")).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("approves with a comment, and says that the run goes on", async () => {
    const user = userEvent.setup();
    const { api } = serve([first, second]);
    show();

    const item = (await screen.findAllByRole("listitem"))[0]!;
    await user.type(within(item).getByLabelText("Comment (optional)"), "Looks right");
    await user.click(within(item).getByRole("button", { name: "Approve: Approve the alert" }));

    const outcome = await screen.findByText(/You approved “Approve the alert”\. The run goes on\./);
    expect(outcome.closest("[tabindex]")).toHaveFocus();
    expect(within(outcome).getByRole("link", { name: "Open the run" })).toHaveAttribute(
      "href",
      `/app/runs/${RUN_ID}`,
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      decision: "approve",
      comment: "Looks right",
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Order more stock" })).toBeInTheDocument();
  });

  it("says after a refusal that nothing after it runs", async () => {
    const user = userEvent.setup();
    serve([first]);
    const { container } = show();
    await user.click(await screen.findByRole("button", { name: "Reject: Approve the alert" }));

    const outcome = await screen.findByText(
      /You rejected “Approve the alert”\. Nothing after it runs\. The run has ended\./,
    );
    expect(outcome.closest("[tabindex]")).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "Nothing waits for you" })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows the message of the API when it was answered already, and reads the list again", async () => {
    const user = userEvent.setup();
    const { api, remove } = serve([first, second], {
      "POST /api/v1/approvals/step-approve": () => {
        remove("step-approve");
        return errorResponse(
          409,
          "already_decided",
          "This approval has already been answered or cancelled.",
        );
      },
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Approve: Approve the alert" }));

    const outcome = await screen.findByText(
      /“Approve the alert”: This approval has already been answered or cancelled\./,
    );
    expect(outcome.closest("[tabindex]")).toHaveFocus();
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(api.calls.filter((call) => call.path === "/api/v1/approvals")).toHaveLength(2);
  });

  it("keeps the approval and the comment when the answer could not be saved", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve([first], {
      "POST /api/v1/approvals/step-approve": () =>
        fails
          ? errorResponse(503, "unavailable", "The service is not available. Please try again.")
          : jsonResponse(ANSWERED.approve),
    });
    show();
    const comment = await screen.findByLabelText("Comment (optional)");
    await user.type(comment, "Looks right");
    await user.click(screen.getByRole("button", { name: "Approve: Approve the alert" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The service is not available.");
    expect(comment).toHaveValue("Looks right");
    fails = false;
    await user.click(screen.getByRole("button", { name: "Approve: Approve the alert" }));
    expect(await screen.findByText(/You approved/)).toBeInTheDocument();
  });

  it("cannot be answered twice while the first answer is on its way", async () => {
    const user = userEvent.setup();
    let answer: ((response: Response) => void) | null = null;
    serve([first], {
      "POST /api/v1/approvals/step-approve": () =>
        new Promise<Response>((resolve) => (answer = resolve)),
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Approve: Approve the alert" }));
    expect(screen.getByRole("button", { name: "Approve: Approve the alert" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Reject: Approve the alert" })).toBeDisabled();
    await waitFor(() => expect(answer).not.toBeNull());
    answer!(jsonResponse(ANSWERED.approve));
    expect(await screen.findByText(/You approved/)).toBeInTheDocument();
  });

  it("does not take the second half of a double click for an answer", async () => {
    // The next approval has moved under the pointer when the first one is gone.
    const { api } = serve([first]);
    show();
    const reject = await screen.findByRole("button", { name: "Reject: Approve the alert" });
    fireEvent.click(reject, { detail: 2 });
    expect(reject).toBeEnabled();
    expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(0);
    fireEvent.click(reject, { detail: 1 });
    expect(await screen.findByText(/You rejected “Approve the alert”/)).toBeInTheDocument();
  });

  it("does not come back to an old answer, nor take the focus for it", async () => {
    const user = userEvent.setup();
    serve([first, second]);
    // Another page is opened: this one is hidden, not removed.
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <ApprovalsView />
      </Activity>
    );
    const { client, rerender } = renderWithClient(page("visible"));
    await user.click(await screen.findByRole("button", { name: "Approve: Approve the alert" }));
    const outcome = await screen.findByText(/You approved “Approve the alert”/);
    expect(outcome.closest("[tabindex]")).toHaveFocus();

    rerender(<QueryClientProvider client={client}>{page("hidden")}</QueryClientProvider>);
    rerender(<QueryClientProvider client={client}>{page("visible")}</QueryClientProvider>);
    expect(await screen.findByRole("heading", { name: "Order more stock" })).toBeVisible();
    expect(screen.queryByText(/You approved/)).not.toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it("says how many more there are than it can list", async () => {
    serve([], { "GET /api/v1/approvals": { items: [first], total: 130 } });
    show();
    expect(await screen.findByText("These are the oldest 1 of 130.")).toBeInTheDocument();
  });

  it("says when nothing waits", async () => {
    serve([]);
    const { container } = show();
    expect(await screen.findByRole("heading", { name: "Nothing waits for you" })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows an error with another try when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    serve([], {
      "GET /api/v1/approvals": () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong on our side.")
          : jsonResponse({ items: [first], total: 1 }),
    });
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your approvals could not be loaded");
    fails = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Approve the alert" })).toBeInTheDocument();
  });
});

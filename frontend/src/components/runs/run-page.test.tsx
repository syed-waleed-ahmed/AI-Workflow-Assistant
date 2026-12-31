import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Run, RunEvent, StepRun } from "@/lib/api/types";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import {
  emptyResponse,
  errorResponse,
  jsonResponse,
  mockApi,
  renderWithClient,
  type Route,
} from "@/test/utils";
import {
  dropFound,
  eventsOf,
  idleStep,
  revenueDone,
  run,
  RUN_ID,
  runEvent,
  salesDone,
  stepRun,
  TABLE_ID,
  waitingRun,
  WORKFLOW_ID,
} from "@/test/workflow-fixtures";
import { RunPage } from "./run-page";

const PATH = `/api/v1/runs/${RUN_ID}`;

/** An API with one run. `state.run` is what it answers from then on. */
function serve(first: Run, overrides: Record<string, Route> = {}, events: RunEvent[] = []) {
  const state = { run: first };
  const api = mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/approvals": { items: [], total: 0 },
    [`GET ${PATH}`]: () => jsonResponse(state.run),
    [`GET ${PATH}/events`]: ({ query }) =>
      jsonResponse(
        eventsOf(
          state.run,
          events.filter((event) => event.id > Number(query.get("after"))),
        ),
      ),
    ...overrides,
  });
  const sent = (method: string) => api.calls.filter((call) => call.method === method);
  return { state, api, sent };
}

const show = () =>
  renderWithClient(
    <main>
      <RunPage runId={RUN_ID} />
    </main>,
  );

const box = () => screen.findByRole("region", { name: "State of the run" });

/** The row of a step, found by its name. */
async function row(name: string): Promise<HTMLElement> {
  const heading = await screen.findByRole("heading", { level: 3, name });
  return heading.closest("li")!;
}

const failedNotify = (overrides: Partial<StepRun> = {}) =>
  stepRun("notify", "deliver", {
    status: "failed",
    attempts: 3,
    error: "The service answered with an error (500).",
    delivery: {
      status: "failed",
      target: "hooks.example.com",
      detail: null,
      finished_at: "2026-12-30T10:00:07Z",
    },
    ...overrides,
  });

const uncertainNotify = failedNotify({
  attempts: 1,
  error: "The connection ended before the answer came.",
  delivery: {
    status: "unknown",
    target: "hooks.example.com",
    detail: null,
    finished_at: null,
  },
});

const approved = stepRun("approve", "approval", {
  output: { summary: "Approved by Ada Lovelace.", message: "Send the alert?" },
});

const failedRun = (last: StepRun) =>
  run([salesDone, revenueDone, dropFound, approved, last], { status: "failed" });

beforeEach(() => router.push.mockReset());

describe("RunPage", () => {
  it("shows where the run stands and what each step did", async () => {
    const user = userEvent.setup();
    const events = [
      runEvent("The run has started."),
      runEvent("'Revenue': the service is away.", { level: "warning", step_id: "revenue" }),
    ];
    serve(
      run([salesDone, revenueDone, dropFound, approved, failedNotify({ status: "succeeded" })]),
      {},
      events,
    );
    const { container } = show();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Weekly sales check" }),
    ).toBeVisible();
    expect(screen.getByText("Version 2")).toBeInTheDocument();
    expect(screen.getByText("Started by hand")).toBeInTheDocument();
    expect(screen.getByText("1m 15s").parentElement).toHaveTextContent("Took 1m 15s");
    expect(screen.getByRole("link", { name: "Open the workflow" })).toHaveAttribute(
      "href",
      `/app/workflows/${WORKFLOW_ID}`,
    );
    expect(within(await box()).getByRole("status")).toHaveTextContent("The run is finished.");
    expect(within(await box()).getByText("5 of 5 steps ended")).toBeInTheDocument();

    const names = within(screen.getByRole("region", { name: "Steps" }))
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(names).toEqual(["Sales", "Revenue", "Big drop", "Approve", "Notify"]);
    expect(await row("Big drop")).toHaveTextContent("Took the Yes branch: “Approve”.");
    expect(await row("Notify")).toHaveTextContent("3 attempts");
    expect(await row("Sales")).not.toHaveTextContent("attempts");
    // The kind of each step, in the words that the builder uses for it.
    expect(await row("Sales")).toHaveTextContent("Get data");
    expect(await row("Notify")).toHaveTextContent("Send a message");

    // The results stay closed until somebody wants them.
    const sales = await row("Sales");
    const details = within(sales).getByRole("button", { name: "Details of Sales" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    expect(within(sales).queryByRole("table")).not.toBeInTheDocument();
    await user.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(within(sales).getByRole("table")).toBeInTheDocument();
    expect(within(sales).getByRole("link", { name: "Open the data" })).toHaveAttribute(
      "href",
      `/app/datasets/${TABLE_ID}`,
    );

    const log = screen.getByRole("region", { name: "Log" });
    const lines = await within(log).findAllByRole("listitem");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toHaveTextContent(/Warning.*the service is away/);

    expect(await axe(container)).toHaveNoViolations();
  });

  it("says until when the whole table of a step is kept, and offers no link to a deleted one", async () => {
    const user = userEvent.setup();
    const kept = { ...salesDone, data_until: "2027-01-13T10:01:15Z" };
    const deleted = stepRun("old_table", "transform", {
      data_gone: true,
      output: { summary: "2 rows and 1 column.", references: { dataset_id: TABLE_ID } },
    });
    serve(run([kept, deleted]));
    show();

    const sales = await row("Sales");
    await user.click(within(sales).getByRole("button", { name: "Details of Sales" }));
    expect(within(sales).getByRole("link", { name: "Open the data" })).toBeInTheDocument();
    expect(sales).toHaveTextContent(/The whole table is kept until Jan 13, 2027/);

    const old = await row("Old table");
    await user.click(within(old).getByRole("button", { name: "Details of Old table" }));
    expect(old).toHaveTextContent("The whole table has been deleted.");
    expect(within(old).queryByRole("link", { name: "Open the data" })).not.toBeInTheDocument();
  });

  it("says that a test sends nothing", async () => {
    serve(run([salesDone], { is_test: true, version: null, trigger: "test" }));
    show();
    expect(await screen.findByText("Test: nothing is sent")).toBeInTheDocument();
    expect(screen.queryByText(/Version/)).not.toBeInTheDocument();
  });

  it("explains why steps were left out", async () => {
    serve(
      run([
        salesDone,
        revenueDone,
        stepRun("big_drop", "condition", {
          output: { summary: "2.4 is not less than -10.", values: { result: "no" }, branch: "no" },
        }),
        idleStep("approve", "approval", { status: "skipped", skip_reason: "branch_not_taken" }),
        idleStep("notify", "deliver", { status: "skipped", skip_reason: "branch_not_taken" }),
      ]),
    );
    show();
    expect(await row("Big drop")).toHaveTextContent("Took the No branch, which has no step.");
    expect(await row("Approve")).toHaveTextContent(
      "Did not run, because the answer of “Big drop” was No.",
    );
    expect(await row("Notify")).toHaveTextContent(
      "Did not run, because a condition before it went the other way.",
    );
  });

  it("says when a step is tried again, and why", async () => {
    const again = new Date(Date.now() + 42_000).toISOString();
    serve(
      run([salesDone, idleStep("revenue", "compute", { status: "queued", available_at: again })], {
        status: "running",
        finished_at: null,
      }),
      {},
      [
        runEvent("'Revenue': The service is away. Trying again in 42 seconds.", {
          step_id: "revenue",
          level: "warning",
        }),
      ],
    );
    show();
    const revenue = await row("Revenue");
    expect(within(revenue).getByText("Queued")).toBeInTheDocument();
    // The log repeats the name of the step and a pause that no longer holds; the row does not.
    await waitFor(() =>
      expect(revenue).toHaveTextContent(/The service is away\. Next try in 4\ds\./),
    );
    expect(revenue).not.toHaveTextContent("Trying again");
  });

  it("keeps the details of a step open when its result arrives", async () => {
    const user = userEvent.setup();
    const analysis_id = "88888888-8888-4888-8888-888888888888";
    const report_id = "99999999-9999-4999-8999-999999999999";
    const { state } = serve(
      run(
        [
          salesDone,
          stepRun("question", "analyse", {
            status: "waiting",
            finished_at: null,
            output: { summary: "The analysis is in progress.", references: { analysis_id } },
          }),
          stepRun("revenue", "compute", { status: "running", finished_at: null, output: null }),
        ],
        { status: "running", finished_at: null },
      ),
    );
    show();
    const question = await row("Question");
    const details = within(question).getByRole("button", { name: "Details of Question" });
    await user.click(details);
    expect(within(question).getByRole("link", { name: "Open the analysis" })).toBeInTheDocument();

    state.run = run([
      salesDone,
      stepRun("question", "analyse", {
        output: { summary: "LATAM falls behind.", references: { analysis_id, report_id } },
      }),
      revenueDone,
    ]);
    expect(
      await within(question).findByRole("link", { name: "Open the report" }, { timeout: 4000 }),
    ).toHaveAttribute("href", `/app/reports/${report_id}`);
    expect(question).toHaveTextContent("LATAM falls behind.");
    expect(details).toHaveAttribute("aria-expanded", "true");
  });

  it("shows texts from outside as text, never as HTML or as a link", async () => {
    const user = userEvent.setup();
    const text =
      '<img src=x onerror="alert(1)"> https://evil.example/ [click](https://evil.example)';
    serve(
      run([
        stepRun("sales", "get_data", {
          name: "<b>Sales</b>",
          output: { summary: text, values: { note: text }, notes: [text], message: text },
        }),
      ]),
      {},
      [runEvent(text)],
    );
    const { container } = show();
    await user.click(await screen.findByRole("button", { name: "Details of <b>Sales</b>" }));

    expect((await screen.findAllByText(text)).length).toBe(5);
    expect(container.querySelector("img, b")).toBeNull();
    expect(container.querySelector('a[href*="evil"]')).toBeNull();
  });
});

describe("RunPage with an approval that waits", () => {
  it("takes the answer and goes on, with the focus on the state of the run", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve(waitingRun(), {
      "POST /api/v1/approvals/step-approve": () => {
        state.run = run(
          [salesDone, revenueDone, dropFound, approved, idleStep("notify", "deliver")],
          { status: "running", finished_at: null },
        );
        return jsonResponse(state.run);
      },
    });
    const { container } = show();

    expect(within(await box()).getByRole("status")).toHaveTextContent(
      "The run waits for your answer: “Approve”.",
    );
    // The message stands next to the buttons and is not repeated in the row of the step.
    expect(screen.getByText(/Revenue fell by 15\.75%/)).toBeInTheDocument();
    const waiting = await row("Approve");
    expect(within(waiting).getByText("Waits for an answer")).toBeInTheDocument();
    expect(within(waiting).queryByRole("button")).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    await user.type(screen.getByLabelText("Comment (optional)"), " Checked with sales ");
    await user.click(screen.getByRole("button", { name: "Approve: Approve" }));

    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0]!.body).toEqual({
      decision: "approve",
      comment: "Checked with sales",
    });
    await waitFor(async () => expect(await box()).toHaveFocus());
    expect(within(await box()).getByRole("status")).toHaveTextContent("The run is in progress.");
    expect(screen.queryByLabelText("Comment (optional)")).not.toBeInTheDocument();
  });

  it("says what a refusal means", async () => {
    const user = userEvent.setup();
    const { state } = serve(waitingRun(), {
      "POST /api/v1/approvals/step-approve": () => {
        state.run = run(
          [
            salesDone,
            revenueDone,
            dropFound,
            stepRun("approve", "approval", {
              status: "cancelled",
              output: {
                summary: "Rejected by Ada Lovelace. Too early",
                values: { decided_by: "Ada Lovelace", comment: "Too early" },
              },
            }),
            idleStep("notify", "deliver", {
              status: "skipped",
              skip_reason: "earlier_step_cancelled",
            }),
          ],
          { status: "cancelled" },
        );
        return jsonResponse(state.run);
      },
    });
    show();

    await user.click(await screen.findByRole("button", { name: "Reject: Approve" }));

    await waitFor(async () =>
      expect(within(await box()).getByRole("status")).toHaveTextContent(
        "The run has ended: “Approve” was rejected, so nothing after it ran.",
      ),
    );
    expect(await box()).toHaveFocus();
    const step = await row("Approve");
    expect(within(step).getByText("Rejected")).toBeInTheDocument();
    expect(step).toHaveTextContent("Rejected by Ada Lovelace. Too early");
    expect(await row("Notify")).toHaveTextContent(
      "Did not run, because a step before it was rejected or cancelled.",
    );
  });

  it("shows the message of the API when it was answered already, and reads the run again", async () => {
    const user = userEvent.setup();
    const { state } = serve(waitingRun(), {
      "POST /api/v1/approvals/step-approve": () => {
        // Somebody approved it in another tab, and the run went on to its end.
        state.run = run([salesDone, revenueDone, dropFound, approved, failedNotify()], {
          status: "failed",
        });
        return errorResponse(
          409,
          "already_decided",
          "This approval has already been answered or cancelled.",
        );
      },
      [`POST ${PATH}/retry`]: () => {
        state.run = { ...state.run, status: "running", finished_at: null };
        return jsonResponse(state.run, 202);
      },
    });
    show();

    await user.click(await screen.findByRole("button", { name: "Approve: Approve" }));

    const refusal = "“Approve”: This approval has already been answered or cancelled.";
    expect(await screen.findByText(refusal)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Approve: Approve" })).not.toBeInTheDocument(),
    );
    expect(await box()).toHaveFocus();

    // Whoever goes on from here does not keep reading about the approval.
    await user.click(screen.getByRole("button", { name: "Retry from the failed step" }));
    await waitFor(() => expect(screen.queryByText(refusal)).not.toBeInTheDocument());
  });

  it("does not ask before the message is there", async () => {
    // The poll knows that the approval waits; its message comes with the results of the run.
    const before = run([salesDone, revenueDone, dropFound, idleStep("approve", "approval")], {
      status: "running",
      finished_at: null,
    });
    let reads = 0;
    serve(waitingRun(), {
      [`GET ${PATH}`]: () => {
        reads += 1;
        return reads === 1 ? jsonResponse(before) : new Promise<Response>(() => undefined);
      },
    });
    show();
    expect(await screen.findByText("Loading its message…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
  });
});

describe("RunPage with a failed run", () => {
  it("shows the error and tries again from the failed step", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve(failedRun(failedNotify()), {
      [`POST ${PATH}/retry`]: () => {
        state.run = run(
          [salesDone, revenueDone, dropFound, approved, idleStep("notify", "deliver")],
          { status: "running", finished_at: null },
        );
        return jsonResponse(state.run, 202);
      },
    });
    const { container } = show();

    expect(await row("Notify")).toHaveTextContent("The service answered with an error (500).");
    expect(within(await box()).getByRole("status")).toHaveTextContent(
      "The run has failed at “Notify”.",
    );
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole("button", { name: "Retry from the failed step" }));

    await waitFor(() => expect(sent("POST")[0]?.body).toEqual({ send_again: false }));
    await waitFor(async () => expect(await box()).toHaveFocus());
    expect(
      screen.queryByRole("button", { name: "Retry from the failed step" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel run" })).toBeInTheDocument();
  });

  it("offers a retry only once the reason of the failure is known", async () => {
    // The poll reports the end; what failed, and whether a message was on its way, is still read.
    const before = run(
      [salesDone, revenueDone, dropFound, approved, idleStep("notify", "deliver")],
      {
        status: "running",
        finished_at: null,
      },
    );
    let answer: (() => void) | null = null;
    let reads = 0;
    serve(failedRun(uncertainNotify), {
      [`GET ${PATH}`]: () => {
        reads += 1;
        if (reads === 1) return jsonResponse(before);
        return new Promise<Response>((resolve) => {
          answer = () => resolve(jsonResponse(failedRun(uncertainNotify)));
        });
      },
    });
    show();

    await waitFor(async () =>
      expect(within(await box()).getByRole("status")).toHaveTextContent("The run has ended."),
    );
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();

    await waitFor(() => expect(answer).not.toBeNull());
    act(() => answer!());
    expect(
      await screen.findByRole("heading", { name: "Did the message of “Notify” arrive?" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
  });
});

describe("RunPage with a message that may have arrived", () => {
  it("asks instead of offering a plain retry, and goes on when it arrived", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve(failedRun(uncertainNotify), {
      [`POST ${PATH}/steps/step-notify/confirm-delivery`]: () => {
        state.run = run([
          salesDone,
          revenueDone,
          dropFound,
          approved,
          stepRun("notify", "deliver", { output: { summary: "Marked as sent by Ada Lovelace." } }),
        ]);
        return jsonResponse(state.run);
      },
    });
    const { container } = show();

    expect(
      await screen.findByRole("heading", { name: "Did the message of “Notify” arrive?" }),
    ).toBeInTheDocument();
    expect(within(await box()).getByRole("status")).toHaveTextContent(
      "The run has stopped: a message may or may not have arrived.",
    );
    expect(await box()).toHaveTextContent("It was on its way to hooks.example.com");
    expect(within(await row("Notify")).getByText("Not certain")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole("button", { name: "It arrived, go on: Notify" }));

    await waitFor(async () =>
      expect(within(await box()).getByRole("status")).toHaveTextContent("The run is finished."),
    );
    expect(await box()).toHaveFocus();
    expect(sent("POST")).toHaveLength(1);
    expect(screen.queryByText(/Did the message/)).not.toBeInTheDocument();
  });

  it("sends it again only after a confirmation that names the recipient", async () => {
    const user = userEvent.setup();
    const { state, sent } = serve(failedRun(uncertainNotify), {
      [`POST ${PATH}/retry`]: () => {
        state.run = run(
          [salesDone, revenueDone, dropFound, approved, idleStep("notify", "deliver")],
          { status: "running", finished_at: null },
        );
        return jsonResponse(state.run, 202);
      },
    });
    show();

    const again = await screen.findByRole("button", { name: "Send it again: Notify" });
    await user.click(again);
    const dialog = await screen.findByRole("alertdialog", { name: "Send the message again?" });
    expect(dialog).toHaveTextContent(
      "If the first message did arrive, hooks.example.com gets it twice.",
    );

    // Thinking twice costs nothing: no request, and the focus is where it was.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(again).toHaveFocus());
    expect(sent("POST")).toHaveLength(0);

    await user.click(again);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send it again" }),
    );
    await waitFor(() => expect(sent("POST")[0]?.body).toEqual({ send_again: true }));
    await waitFor(async () => expect(await box()).toHaveFocus());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("waits with the question until the other steps have ended", async () => {
    const { container } = (() => {
      serve(
        run([salesDone, uncertainNotify, stepRun("revenue", "compute", { status: "running" })], {
          status: "running",
          finished_at: null,
        }),
      );
      return show();
    })();
    expect(
      await screen.findByText("You can answer as soon as the other steps of this run have ended."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /It arrived/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send it again/ })).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("asks nothing about a message that is on its way for a second time", async () => {
    // The record of the first message stays until the new one has ended.
    serve(
      run([salesDone, { ...uncertainNotify, status: "running", error: null, finished_at: null }], {
        status: "running",
        finished_at: null,
      }),
    );
    show();
    expect(within(await row("Notify")).getByText("Running")).toBeInTheDocument();
    expect(screen.queryByText(/Did the message/)).not.toBeInTheDocument();
    expect(screen.queryByText("hooks.example.com")).not.toBeInTheDocument();
  });
});

describe("RunPage: cancel and delete", () => {
  it("cancels an active run, says so while a step still ends, and then offers to delete it", async () => {
    const user = userEvent.setup();
    const running = run([salesDone, stepRun("revenue", "compute", { status: "running" })], {
      status: "running",
      finished_at: null,
    });
    const { state, sent } = serve(running, {
      [`POST ${PATH}/cancel`]: () => {
        state.run = { ...running, cancel_requested: true };
        return jsonResponse(state.run);
      },
    });
    show();

    expect(screen.queryByRole("button", { name: "Delete run" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Cancel run" }));

    expect(await screen.findByRole("button", { name: "Cancelling" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(sent("POST")).toHaveLength(1);
    expect(within(await box()).getByRole("status")).toHaveTextContent(
      "The run is being cancelled. The step that is running now still ends.",
    );
    // The button cannot be used any more and is about to go.
    expect(await box()).toHaveFocus();

    state.run = { ...running, status: "cancelled", cancel_requested: true };
    expect(
      await screen.findByRole("button", { name: "Delete run" }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(within(await box()).getByRole("status")).toHaveTextContent("The run was cancelled.");
  });

  it("deletes a run and goes back to the list without asking for it again", async () => {
    const user = userEvent.setup();
    const { api, sent } = serve(failedRun(failedNotify()), {
      [`DELETE ${PATH}`]: emptyResponse(),
    });
    show();

    await user.click(await screen.findByRole("button", { name: "Delete run" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this run?" });
    expect(dialog).toHaveTextContent("Analyses and reports that it made stay.");
    await user.click(within(dialog).getByRole("button", { name: "Delete run" }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/runs"));
    expect(sent("DELETE")).toHaveLength(1);
    const deleted = api.calls.findIndex((call) => call.method === "DELETE");
    expect(api.calls.slice(deleted + 1).filter((call) => call.path.startsWith(PATH))).toEqual([]);
  });

  it("says that a deleted run is not there when somebody goes back to its page", async () => {
    const user = userEvent.setup();
    let gone = false;
    const missing = () => errorResponse(404, "not_found", "Run not found.");
    const { state } = serve(failedRun(failedNotify()), {
      [`GET ${PATH}`]: () => (gone ? missing() : jsonResponse(state.run)),
      [`GET ${PATH}/events`]: () => (gone ? missing() : jsonResponse(eventsOf(state.run))),
      [`DELETE ${PATH}`]: () => {
        gone = true;
        return emptyResponse();
      },
    });
    // The list is opened: this page is hidden, not removed.
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <RunPage runId={RUN_ID} />
      </Activity>
    );
    const { client, rerender } = renderWithClient(page("visible"));
    await user.click(await screen.findByRole("button", { name: "Delete run" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete run" }),
    );
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app/runs"));
    expect(screen.getByText("Loading your runs")).toBeInTheDocument();

    rerender(<QueryClientProvider client={client}>{page("hidden")}</QueryClientProvider>);
    rerender(<QueryClientProvider client={client}>{page("visible")}</QueryClientProvider>);
    expect(await screen.findByRole("heading", { name: "Run not found" })).toBeInTheDocument();
  });
});

describe("RunPage when something cannot be loaded", () => {
  it("keeps the page, says that the progress is lost, and tries again on request", async () => {
    const user = userEvent.setup();
    let lost = false;
    const running = run([salesDone, stepRun("revenue", "compute", { status: "running" })], {
      status: "running",
      finished_at: null,
    });
    const { state } = serve(running, {
      [`GET ${PATH}/events`]: () =>
        lost
          ? errorResponse(503, "unavailable", "The service is not available.")
          : jsonResponse(eventsOf(state.run)),
    });
    show();
    expect(within(await box()).getByRole("status")).toHaveTextContent("The run is in progress.");

    lost = true;
    expect(
      await screen.findByText(/progress cannot be loaded right now/, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    // One live region says both, so that they are heard in one piece.
    expect(within(await box()).getByRole("status")).toHaveTextContent(
      "The run is in progress.Its progress cannot be loaded right now",
    );
    expect(await row("Sales")).toBeInTheDocument();

    lost = false;
    await user.click(screen.getByRole("button", { name: "Try now" }));
    await waitFor(() =>
      expect(screen.queryByText(/progress cannot be loaded right now/)).not.toBeInTheDocument(),
    );
  });

  it("has a page of its own for a run that is not there", async () => {
    const gone = errorResponse(404, "not_found", "Run not found.");
    serve(waitingRun(), { [`GET ${PATH}`]: gone, [`GET ${PATH}/events`]: gone });
    show();
    expect(await screen.findByRole("heading", { name: "Run not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to runs" })).toHaveAttribute("href", "/app/runs");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers another try when the run could not be loaded", async () => {
    const user = userEvent.setup();
    let fails = true;
    const { state } = serve(waitingRun(), {
      [`GET ${PATH}`]: () =>
        fails
          ? errorResponse(500, "internal_error", "Something went wrong.")
          : jsonResponse(state.run),
    });
    show();
    expect(await screen.findByText("The run could not be loaded")).toBeInTheDocument();
    fails = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await box()).toBeInTheDocument();
  });
});

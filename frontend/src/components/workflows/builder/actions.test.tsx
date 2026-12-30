import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  NEW_RUN_ID,
  PATH,
  serveBuilder,
  showBuilder,
  stepButton,
  TEST_RUN_ID,
  workflow,
  type Served,
} from "@/test/builder";
import { router } from "@/test/next-navigation";
import { errorResponse, jsonResponse } from "@/test/utils";
import { run } from "@/test/workflow-fixtures";

const BEFORE = "Tells sales when revenue drops.";
const REFUSED = "Something went wrong on our side. Please try again.";
const UNPUBLISHED = "Runs use version 2. The changes made since then are not published.";

const button = (name: string) => screen.findByRole("button", { name });
const description = () => screen.findByRole("textbox", { name: "Description" });

/** What the page asked the API to do, in order. Reading is left out. */
const asked = (served: Served) =>
  served.api.calls
    .filter((call) => call.method !== "GET")
    .map((call) => `${call.method} ${call.path}`);

describe("testing a draft", () => {
  it("saves the draft first, runs it as it is saved and opens the run", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await user.type(await description(), " Weekly.");
    await user.click(await button("Test"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/app/runs/${TEST_RUN_ID}`));
    expect(asked(served)).toEqual([`PATCH ${PATH}`, `POST ${PATH}/test`]);
    expect(served.saves()[0]).toEqual({ revision: 3, description: `${BEFORE} Weekly.` });
    // The whole draft, in the revision that the save returned.
    expect(served.sent("POST", `${PATH}/test`)[0]?.body).toEqual({ revision: 4 });
  });

  it("runs the steps up to one step from that step's settings", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    await user.click(await stepButton("Revenue"));
    await screen.findByRole("heading", { level: 2, name: "Revenue" });
    await user.click(await button("Test up to here"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/app/runs/${TEST_RUN_ID}`));
    expect(asked(served)).toEqual([`POST ${PATH}/test`]);
    expect(served.sent("POST", `${PATH}/test`)[0]?.body).toEqual({
      revision: 3,
      until: "revenue",
    });
  });

  it("does not start while the last changes cannot be saved, and says why", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.refusal = errorResponse(500, "internal_error", REFUSED);
    showBuilder();

    await user.type(await description(), " Weekly.");
    await user.click(await button("Test"));

    const message = await screen.findByText(
      "The test did not start, because the last changes are not saved.",
    );
    expect(message.closest("li")).toHaveTextContent(REFUSED);
    expect(served.sent("POST")).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
    // The button is there for the next try.
    expect(await button("Test")).not.toHaveAttribute("aria-busy");
  });

  it("starts once, however often the buttons are pressed while it is on its way", async () => {
    const user = userEvent.setup();
    let answer: (response: Response) => void = () => undefined;
    const waiting = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const served = serveBuilder(workflow(), { [`POST ${PATH}/test`]: () => waiting });
    showBuilder();

    const test = await button("Test");
    await user.click(test);
    await waitFor(() => expect(test).toHaveAttribute("aria-busy", "true"));

    // The other actions wait, and stay where the keyboard reaches them.
    const start = await button("Run");
    expect(start).toHaveAttribute("aria-disabled", "true");
    expect(start).toBeEnabled();
    start.focus();
    await user.keyboard("{Enter}");
    const upTo = await button("Test up to here");
    expect(upTo).toHaveAttribute("aria-disabled", "true");
    upTo.focus();
    await user.keyboard("{Enter}");
    expect(asked(served)).toEqual([`POST ${PATH}/test`]);

    answer(
      jsonResponse(run([], { id: TEST_RUN_ID, is_test: true, version: null, status: "running" })),
    );
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/app/runs/${TEST_RUN_ID}`));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(asked(served)).toEqual([`POST ${PATH}/test`]);
    await waitFor(() => expect(start).not.toHaveAttribute("aria-disabled"));
  });
});

describe("publishing", () => {
  it("saves the draft, publishes it and names the version that runs use from then on", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    // A change to a step is a change that is not published, saved or not.
    await user.click(await stepButton("Approve"));
    await user.type(await screen.findByRole("textbox", { name: "Message" }), " Please.");
    expect(screen.getByText(UNPUBLISHED)).toBeInTheDocument();
    const publish = await button("Publish");
    expect(publish).not.toHaveAttribute("aria-disabled");
    expect(publish).toHaveAccessibleDescription(UNPUBLISHED);

    await user.click(publish);

    expect(await screen.findByText("Version 3 is published.")).toBeInTheDocument();
    expect(screen.getByText("Runs use it from now on.")).toBeInTheDocument();
    expect(asked(served)).toEqual([`PATCH ${PATH}`, `POST ${PATH}/publish`]);
    expect(served.sent("POST", `${PATH}/publish`)[0]?.body).toEqual({ revision: 4 });
    expect(
      await screen.findByText("Runs use version 3. Nothing has changed since it was published."),
    ).toBeInTheDocument();
    expect(screen.getByText("Version 3")).toBeInTheDocument();
    expect(publish).toHaveAttribute("aria-disabled", "true");
  });

  it("says that there is nothing new when the published version has these steps", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    // The button is dimmed and takes no click then. The keyboard still reaches it.
    (await button("Publish")).focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByText("There is nothing new to publish.")).toBeInTheDocument();
    expect(screen.getByText("Version 2 has these steps already.")).toBeInTheDocument();
    expect(served.sent("POST")).toHaveLength(0);
  });

  it("says what the API says when it refuses", async () => {
    const user = userEvent.setup();
    const changed =
      "This workflow was changed in another tab or window. Reload it to see the latest version.";
    serveBuilder(workflow({ has_unpublished_changes: true }), {
      [`POST ${PATH}/publish`]: errorResponse(409, "workflow_changed", changed),
    });
    showBuilder();

    await user.click(await button("Publish"));

    expect(await screen.findByText(changed)).toBeInTheDocument();
    expect(screen.queryByText(/is published/)).not.toBeInTheDocument();
    expect(await button("Publish")).not.toHaveAttribute("aria-busy");
  });
});

describe("running a workflow", () => {
  it("starts the published version and opens the run", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    showBuilder();

    const start = await button("Run");
    expect(start).toHaveAccessibleDescription(
      "Runs use version 2. Nothing has changed since it was published.",
    );
    await user.click(start);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/app/runs/${NEW_RUN_ID}`));
    expect(asked(served)).toEqual([`POST ${PATH}/runs`]);
    // The draft is what the run uses, so there is nothing to add.
    expect(screen.queryByText("Your run has started")).not.toBeInTheDocument();
  });

  it("says that the run uses the published version when the draft has changed since", async () => {
    const user = userEvent.setup();
    serveBuilder(workflow({ has_unpublished_changes: true }));
    showBuilder();

    const start = await button("Run");
    expect(start).toHaveAccessibleDescription(UNPUBLISHED);
    await user.click(start);

    expect(await screen.findByText("Your run has started")).toBeInTheDocument();
    expect(
      screen.getByText("It uses version 2. The changes made since then are not published."),
    ).toBeInTheDocument();
    expect(router.push).toHaveBeenCalledWith(`/app/runs/${NEW_RUN_ID}`);
  });

  it("says what the API says when a run cannot start", async () => {
    const user = userEvent.setup();
    const busy = "3 runs are already in progress. Wait for one to end or cancel it.";
    serveBuilder(workflow(), {
      [`POST ${PATH}/runs`]: errorResponse(409, "too_many_active_runs", busy),
    });
    showBuilder();

    await user.click(await button("Run"));

    expect(await screen.findByText(busy)).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(await button("Run")).not.toHaveAttribute("aria-busy");
  });
});

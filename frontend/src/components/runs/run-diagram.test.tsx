import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { Run } from "@/lib/api/types";
import { narrowScreen, wideScreen } from "@/test/builder";
import { user as account } from "@/test/fixtures";
import { jsonResponse, mockApi, renderWithClient } from "@/test/utils";
import {
  definition,
  dropFound,
  eventsOf,
  idleStep,
  revenueDone,
  run,
  RUN_ID,
  salesDone,
  stepRun,
  waitingRun,
} from "@/test/workflow-fixtures";
import { RunPage } from "./run-page";

const CHOICE = "awa.run.diagram";
const PATH = `/api/v1/runs/${RUN_ID}`;
// The diagram is loaded when it is asked for, which takes longer than a render.
const LOADED = { timeout: 5000 };

function serve(shown: Run) {
  mockApi({
    "GET /api/v1/auth/me": account,
    "GET /api/v1/approvals": { items: [], total: 0 },
    [`GET ${PATH}`]: () => jsonResponse(shown),
    [`GET ${PATH}/events`]: () => jsonResponse(eventsOf(shown, [])),
  });
}

const show = () =>
  renderWithClient(
    <main>
      <RunPage runId={RUN_ID} />
    </main>,
  );

const diagram = () => screen.findByRole("region", { name: "Diagram of the steps" }, LOADED);
const boxOf = (picture: HTMLElement, name: string) =>
  within(picture).getByRole("group", { name: new RegExp(`: ${name}, `) });
const rowOf = (name: string) =>
  screen.getByRole("heading", { level: 3, name }).closest("li") as HTMLElement;

beforeEach(() => window.localStorage.clear());

describe("the diagram of a run", () => {
  it("stands beside the list when it is asked for, with how each step went", async () => {
    const user = userEvent.setup();
    wideScreen();
    serve(waitingRun());
    show();
    const button = await screen.findByRole("button", { name: "Diagram" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("region", { name: "Diagram of the steps" })).not.toBeInTheDocument();

    await user.click(button);

    const picture = await diagram();
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem(CHOICE)).toBe("on");
    expect(boxOf(picture, "Sales")).toHaveTextContent("Done");
    // What a step waits for stands in the list and at the top of the page.
    expect(boxOf(picture, "Approve")).toHaveTextContent("Waiting");
    expect(boxOf(picture, "Approve")).not.toHaveTextContent("Waits for an answer");
    expect(boxOf(picture, "Notify")).toHaveTextContent("Not started");
    // The list stays, with everything it said before.
    expect(rowOf("Approve")).toHaveTextContent("Waits for an answer");
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(5);

    await user.click(button);
    expect(screen.queryByRole("region", { name: "Diagram of the steps" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(CHOICE)).toBe("off");
  });

  it("goes to the step in the list that is chosen on it", async () => {
    window.localStorage.setItem(CHOICE, "on");
    wideScreen();
    serve(waitingRun());
    show();
    const picture = await diagram();
    expect(rowOf("Revenue").className).not.toContain("bg-accent-soft");

    fireEvent.click(boxOf(picture, "Revenue"));

    expect(screen.getByRole("heading", { level: 3, name: "Revenue" })).toHaveFocus();
    expect(rowOf("Revenue").className).toContain("bg-accent-soft");
    expect(rowOf("Sales").className).not.toContain("bg-accent-soft");
    expect(boxOf(picture, "Revenue").className).toContain("selected");
  });

  it("numbers the steps as the list does and draws a step that was left out with a dashed line", async () => {
    window.localStorage.setItem(CHOICE, "on");
    wideScreen();
    // The condition said no: the approval and the message behind it were left out.
    const skipped = { status: "skipped", skip_reason: "branch_not_taken" } as const;
    serve(
      run([
        salesDone,
        revenueDone,
        { ...dropFound, output: { ...dropFound.output!, branch: "no" } },
        stepRun("approve", "approval", skipped),
        stepRun("notify", "deliver", skipped),
      ]),
    );
    show();
    const picture = await diagram();

    definition.steps!.forEach((step, index) => {
      expect(
        within(picture).getByRole("group", {
          name: new RegExp(`^Step ${index + 1}: ${step.name},`),
        }),
      ).toBeInTheDocument();
    });
    const left = boxOf(picture, "Approve");
    expect(left).toHaveTextContent("Skipped");
    expect(left.querySelector("[data-step]")!.className).toContain("border-dashed");
    expect(boxOf(picture, "Sales").querySelector("[data-step]")!.className).not.toContain(
      "border-dashed",
    );
  });

  it("is not offered on a narrow screen, also when it was asked for on a wide one", async () => {
    window.localStorage.setItem(CHOICE, "on");
    narrowScreen();
    serve(
      run([
        salesDone,
        revenueDone,
        dropFound,
        idleStep("approve", "approval"),
        idleStep("notify", "deliver"),
      ]),
    );
    show();

    expect(await screen.findByRole("heading", { level: 3, name: "Sales" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Diagram" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Diagram of the steps" })).not.toBeInTheDocument();
  });
});

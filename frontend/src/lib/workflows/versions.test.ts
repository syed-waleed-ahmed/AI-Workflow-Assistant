import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@/lib/api/types";
import { compareWithDraft, differenceInWords, sameStep } from "./versions";

const sales: WorkflowStep = {
  id: "sales",
  name: "Sales",
  type: "get_data",
  needs: [],
  config: { source: "newest_dataset", name: "sales" },
};
const report: WorkflowStep = {
  id: "report",
  name: "Monthly report",
  type: "analyse",
  needs: [{ step: "sales" }],
  config: { input: "sales", question: "What changed?" },
};
const ask: WorkflowStep = {
  id: "ask",
  name: "Ask me",
  type: "approval",
  needs: [{ step: "report" }],
  config: { message: "Send it?" },
};

describe("sameStep", () => {
  it("passes over what the API fills in and over the order of the settings", () => {
    const stored: WorkflowStep = {
      ...report,
      config: { question: "What changed?", setup_id: null, input: "sales" },
    };
    expect(sameStep(report, stored)).toBe(true);
    expect(sameStep(sales, { ...sales, needs: undefined })).toBe(true);
    expect(
      sameStep(
        { id: "t", name: "T", type: "transform", config: { input: "sales", operations: [] } },
        { id: "t", name: "T", type: "transform", needs: [], config: { input: "sales" } },
      ),
    ).toBe(true);
  });

  it("sees another name, another setting and another step to run after", () => {
    expect(sameStep(report, { ...report, name: "Report" })).toBe(false);
    expect(sameStep(report, { ...report, config: { ...report.config, question: "Why?" } })).toBe(
      false,
    );
    expect(sameStep(ask, { ...ask, needs: [{ step: "sales" }] })).toBe(false);
    expect(sameStep(report, { ...report, config: { ...report.config, setup_id: "setup-1" } })).toBe(
      false,
    );
  });

  it("keeps the order of a list, which can matter", () => {
    const first = { type: "select_columns" as const, columns: ["a", "b"] };
    const second = { type: "select_columns" as const, columns: ["b", "a"] };
    const step = (operation: typeof first): WorkflowStep => ({
      id: "t",
      name: "T",
      type: "transform",
      config: { input: "sales", operations: [operation] },
    });
    expect(sameStep(step(first), step(second))).toBe(false);
  });
});

describe("compareWithDraft", () => {
  it("finds nothing when the draft has the steps of the version in another order", () => {
    const result = compareWithDraft([sales, report, ask], [ask, sales, report]);
    expect(result.same).toBe(true);
    expect(differenceInWords(result)).toBe("The draft has these steps as they are here.");
  });

  it("names what is different, what is gone and what is new", () => {
    const extra: WorkflowStep = { ...ask, id: "send", name: "Send" };
    const result = compareWithDraft(
      [sales, report, ask],
      [sales, { ...report, name: "Report" }, extra],
    );
    expect([...result.changed]).toEqual(["report"]);
    expect([...result.missing]).toEqual(["ask"]);
    expect(result.added).toEqual([extra]);
    expect(result.same).toBe(false);
    expect(differenceInWords(result)).toBe(
      "1 step is different in the draft, 1 step is not in the draft and the draft has 1 step that this version does not have.",
    );
  });

  it("counts in the plural, and says one thing alone as a sentence", () => {
    const changed = compareWithDraft(
      [sales, report],
      [
        { ...sales, name: "Data" },
        { ...report, name: "Report" },
      ],
    );
    expect(differenceInWords(changed)).toBe("2 steps are different in the draft.");
    const more = compareWithDraft([sales], [sales, report, ask]);
    expect(differenceInWords(more)).toBe("The draft has 2 steps that this version does not have.");
    const fewer = compareWithDraft([sales, report, ask], [sales]);
    expect(differenceInWords(fewer)).toBe("2 steps are not in the draft.");
  });
});

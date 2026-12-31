import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { limitCheck, limitsInWords, refusalOf, requestOf, saysSomething, valuesOf } from "./form";

const typed = {
  name: " Monthly review ",
  instructions: " Be brief.\n",
  maxRounds: "",
  maxToolCalls: "",
};

describe("the form of a set-up", () => {
  it("sends what was typed, with empty limits as the limits of the server", () => {
    expect(requestOf(typed, null)).toEqual({
      name: "Monthly review",
      instructions: "Be brief.",
      tools: null,
      max_rounds: null,
      max_tool_calls: null,
    });
    const limited = requestOf({ ...typed, maxRounds: " 2 ", maxToolCalls: "6" }, ["aggregate"]);
    expect(limited).toMatchObject({ tools: ["aggregate"], max_rounds: 2, max_tool_calls: 6 });
  });

  it("starts from the set-up that is changed", () => {
    const setup = {
      id: "s",
      name: "Short",
      instructions: "",
      tools: null,
      max_rounds: 1,
      max_tool_calls: null,
      created_at: "2026-12-30T09:00:00Z",
      updated_at: "2026-12-30T09:00:00Z",
    };
    expect(valuesOf(setup)).toEqual({
      name: "Short",
      instructions: "",
      maxRounds: "1",
      maxToolCalls: "",
    });
    expect(valuesOf(null)).toEqual({ name: "", instructions: "", maxRounds: "", maxToolCalls: "" });
  });

  it("knows a set-up that tells the analyst nothing", () => {
    expect(saysSomething(requestOf({ ...typed, instructions: "  " }, null))).toBe(false);
    expect(saysSomething(requestOf({ ...typed, instructions: "" }, ["aggregate"]))).toBe(true);
    expect(saysSomething(requestOf({ ...typed, instructions: "", maxRounds: "1" }, null))).toBe(
      true,
    );
  });

  it("takes a limit that is empty or a whole number up to the server's", () => {
    const check = limitCheck(5, "rounds");
    expect([check(""), check(" "), check("1"), check("5")]).toEqual([true, true, true, true]);
    expect(check("6")).toBe("This server allows at most 5 rounds.");
    for (const wrong of ["0", "-1", "1.5", "two"]) {
      expect(check(wrong)).toBe("Enter a whole number from 1, or nothing.");
    }
    // Until the server has said its limit, only the form of the number is checked.
    expect(limitCheck(undefined, "rounds")("99")).toBe(true);
  });

  it("puts each sentence of a refusal where it belongs", () => {
    const refused = new ApiError(422, "validation_error", "The request is not valid.", {
      details: [
        { field: "name", message: "Give the set-up a name." },
        { field: "max_rounds", message: "Input should be greater than or equal to 1" },
        { field: "tools", message: "Unknown tool: run_code." },
        { field: "", message: "A set-up needs instructions, a choice of tools or a limit." },
      ],
    });
    expect(refusalOf(refused, "fallback")).toEqual({
      fields: {
        name: "Give the set-up a name.",
        maxRounds: "Input should be greater than or equal to 1",
        tools: "Unknown tool: run_code.",
      },
      general: "A set-up needs instructions, a choice of tools or a limit.",
    });
    const limit = new ApiError(
      429,
      "setup_limit_reached",
      "You have reached the limit of 20 set-ups.",
    );
    expect(refusalOf(limit, "fallback")).toEqual({
      fields: {},
      general: "You have reached the limit of 20 set-ups.",
    });
    expect(refusalOf(new Error("offline"), "fallback").general).toBe("fallback");
  });

  it("says in a few words what a set-up limits", () => {
    expect(limitsInWords({ tools: null, max_rounds: null, max_tool_calls: null })).toBe("");
    expect(limitsInWords({ tools: ["a", "b"], max_rounds: 1, max_tool_calls: 6 })).toBe(
      "2 tools · 1 round · 6 computations",
    );
    expect(limitsInWords({ max_rounds: 3, max_tool_calls: 1 })).toBe("3 rounds · 1 computation");
  });
});

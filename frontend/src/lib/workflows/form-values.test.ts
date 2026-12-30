import { describe, expect, it } from "vitest";
import {
  calculationsOf,
  choiceLabel,
  constantFor,
  constantText,
  FILTER_OPS,
  filtersOf,
  filterTexts,
  filterValue,
  filterValueFor,
  metricsOf,
  namesOf,
  takesOf,
} from "./form-values";

describe("the value of a filter", () => {
  it("is one text, two for a range, a list for a choice, and nothing for an empty test", () => {
    expect(filterValue("eq", ["Europe"])).toBe("Europe");
    expect(filterValue("between", ["10", "20"])).toEqual(["10", "20"]);
    expect(filterValue("in", ["a", "", "b"])).toEqual(["a", "b"]);
    expect(filterValue("is_null", ["left over"])).toBeNull();
  });

  it("is missing, so that the API asks for it, while a part of it is not there", () => {
    expect(filterValue("eq", [""])).toBeNull();
    expect(filterValue("eq", [])).toBeNull();
    expect(filterValue("between", ["10", ""])).toBeNull();
    expect(filterValue("between", ["10"])).toBeNull();
    expect(filterValue("in", [])).toBeNull();
  });

  it("is shown as texts, whatever it was stored as", () => {
    expect(filterTexts(12.5)).toEqual(["12.5"]);
    expect(filterTexts(["a", 2])).toEqual(["a", "2"]);
    expect(filterTexts(null)).toEqual([]);
    expect(filterTexts(undefined)).toEqual([]);
    expect(filterTexts(false)).toEqual(["false"]);
  });

  it("stays as far as it fits when the operator changes", () => {
    expect(filterValueFor("gt", "10")).toBe("10");
    expect(filterValueFor("in", "Europe")).toEqual(["Europe"]);
    expect(filterValueFor("eq", ["Europe", "Asia"])).toBe("Europe");
    expect(filterValueFor("between", ["1", "2"])).toEqual(["1", "2"]);
    expect(filterValueFor("between", "1")).toBeNull();
    expect(filterValueFor("not_null", "1")).toBeNull();
  });

  it("has a wording for every operator of the API", () => {
    expect(FILTER_OPS.map((item) => item.op).toSorted()).toEqual(
      [
        "between",
        "contains",
        "ends_with",
        "eq",
        "gt",
        "gte",
        "in",
        "is_null",
        "lt",
        "lte",
        "ne",
        "not_in",
        "not_null",
        "starts_with",
      ].toSorted(),
    );
    expect(takesOf("something_new")).toBe("one");
  });
});

describe("what a condition compares with", () => {
  it("is a number for greater and less, and the text as written otherwise", () => {
    expect(constantFor("lt", "-10")).toBe(-10);
    expect(constantFor("gte", " 2.5 ")).toBe(2.5);
    expect(constantFor("gt", "a lot")).toBe("a lot");
    expect(constantFor("eq", "007")).toBe("007");
    expect(constantFor("ne", "won")).toBe("won");
  });

  it("is missing when the field is empty or the test needs none", () => {
    expect(constantFor("eq", "  ")).toBeNull();
    expect(constantFor("is_empty", "10")).toBeNull();
  });

  it("is shown as text", () => {
    expect(constantText(-10)).toBe("-10");
    expect(constantText(true)).toBe("true");
    expect(constantText(null)).toBe("");
    expect(constantText(undefined)).toBe("");
  });
});

describe("settings that a program may have written", () => {
  it("are read as rows, whatever stands in them", () => {
    expect(filtersOf([{ column: "region", op: "eq", value: "Europe" }, "nonsense", null])).toEqual([
      { column: "region", op: "eq", value: "Europe" },
      { column: "", op: "eq", value: null },
      { column: "", op: "eq", value: null },
    ]);
    expect(filtersOf("no list")).toEqual([]);
    expect(metricsOf([{ column: 7 }, { column: "price", agg: "mean", extra: 1 }])).toEqual([
      { column: "7", agg: "sum" },
      { column: "price", agg: "mean", extra: 1 },
    ]);
    expect(calculationsOf([{ name: "total" }])).toEqual([{ name: "total", expression: "" }]);
    expect(namesOf(["a", 2, null])).toEqual(["a", "2", ""]);
    expect(namesOf(undefined)).toEqual([]);
  });

  it("name a choice in words where there are words for it", () => {
    expect(choiceLabel("mean")).toBe("Average");
    expect(choiceLabel("M")).toBe("M");
    expect(choiceLabel("toString")).toBe("toString");
  });
});

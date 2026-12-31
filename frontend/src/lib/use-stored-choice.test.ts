import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useStoredChoice } from "./use-stored-choice";

const VIEWS = ["list", "canvas"] as const;

beforeEach(() => window.localStorage.clear());

describe("useStoredChoice", () => {
  it("starts with the usual value and remembers what is chosen", () => {
    const first = renderHook(() => useStoredChoice("test.view.a", VIEWS, "list"));
    expect(first.result.current[0]).toBe("list");

    act(() => first.result.current[1]("canvas"));

    expect(first.result.current[0]).toBe("canvas");
    expect(window.localStorage.getItem("test.view.a")).toBe("canvas");
    // Another part of the page that asks for the same choice gets it too.
    const second = renderHook(() => useStoredChoice("test.view.a", VIEWS, "list"));
    expect(second.result.current[0]).toBe("canvas");
  });

  it("takes the usual value for something stored that is not one of the choices", () => {
    window.localStorage.setItem("test.view.b", "grid");

    const { result } = renderHook(() => useStoredChoice("test.view.b", VIEWS, "list"));

    expect(result.current[0]).toBe("list");
  });

  it("reads what an earlier visit stored", () => {
    window.localStorage.setItem("test.view.c", "canvas");

    const { result } = renderHook(() => useStoredChoice("test.view.c", VIEWS, "list"));

    expect(result.current[0]).toBe("canvas");
  });
});

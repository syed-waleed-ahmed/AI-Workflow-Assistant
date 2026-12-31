import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

  it("follows what another tab stores after a choice was made here", () => {
    const { result } = renderHook(() => useStoredChoice("test.view.d", VIEWS, "list"));
    act(() => result.current[1]("canvas"));

    act(() => {
      window.localStorage.setItem("test.view.d", "list");
      window.dispatchEvent(new StorageEvent("storage", { key: "test.view.d" }));
    });

    expect(result.current[0]).toBe("list");
  });

  it("keeps a choice for the visit when the browser stores nothing", () => {
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    try {
      const first = renderHook(() => useStoredChoice("test.view.e", VIEWS, "list"));
      act(() => first.result.current[1]("canvas"));

      expect(first.result.current[0]).toBe("canvas");
      expect(window.localStorage.getItem("test.view.e")).toBeNull();
      const second = renderHook(() => useStoredChoice("test.view.e", VIEWS, "list"));
      expect(second.result.current[0]).toBe("canvas");
    } finally {
      refuse.mockRestore();
    }
  });
});

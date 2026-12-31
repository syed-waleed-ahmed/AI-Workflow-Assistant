import { describe, expect, it } from "vitest";
import { usageHistory } from "@/test/fixtures";
import {
  activityChart,
  dayLabel,
  formatElapsed,
  hasActivity,
  isPeriod,
  tokensChart,
  tokenTotals,
} from "./usage-history";

describe("usage history", () => {
  it("names a day without moving it to the reader's time zone", () => {
    expect(dayLabel("2026-12-31")).toBe("Dec 31");
    expect(dayLabel("2026-01-01")).toBe("Jan 1");
    expect(dayLabel("soon")).toBe("soon");
  });

  it("writes a short time in milliseconds, a longer one in seconds or minutes", () => {
    expect(formatElapsed(0)).toBe("0 ms");
    expect(formatElapsed(940)).toBe("940 ms");
    expect(formatElapsed(1000)).toBe("1.0s");
    expect(formatElapsed(41_250)).toBe("41.3s");
    expect(formatElapsed(60_000)).toBe("1m 00s");
    expect(formatElapsed(3_723_000)).toBe("1h 02m");
  });

  it("adds up the requests and tokens of all models", () => {
    expect(tokenTotals(usageHistory())).toEqual({
      calls: 21,
      failed: 2,
      prompt: 61_000,
      cached: 12_500,
      completion: 9_400,
    });
  });

  it("knows a period in which nothing happened", () => {
    expect(hasActivity(usageHistory())).toBe(true);
    const idle = usageHistory({
      analyses: { ...usageHistory().analyses, total: 0 },
      models: [],
      runs: null,
    });
    expect(hasActivity(idle)).toBe(false);
    expect(hasActivity({ ...idle, runs: { ...usageHistory().runs!, total: 1 } })).toBe(true);
  });

  it("draws runs only where the server has workflows", () => {
    const withRuns = activityChart(usageHistory());
    expect(withRuns.title).toBe("Analyses and workflow runs by day");
    expect(withRuns.series?.map((series) => series.key)).toEqual(["analyses", "runs"]);
    expect(withRuns.data?.[1]).toEqual({ day: "Dec 30", analyses: 3, runs: 4 });

    const without = activityChart(usageHistory({ runs: null }));
    expect(without.title).toBe("Analyses by day");
    expect(without.series?.map((series) => series.key)).toEqual(["analyses"]);
    expect(without.data?.[1]).toEqual({ day: "Dec 30", analyses: 3 });
  });

  it("draws the tokens sent and written for each day", () => {
    expect(tokensChart(usageHistory()).data).toEqual([
      { day: "Dec 29", sent: 0, written: 0 },
      { day: "Dec 30", sent: 41_000, written: 6_400 },
      { day: "Dec 31", sent: 20_000, written: 3_000 },
    ]);
  });

  it("offers three periods", () => {
    expect([7, 30, 90].every(isPeriod)).toBe(true);
    expect(isPeriod(14)).toBe(false);
  });
});

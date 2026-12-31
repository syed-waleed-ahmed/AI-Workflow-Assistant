import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserZone,
  readSchedule,
  scheduleValues,
  timeZones,
  type ScheduleValues,
} from "./schedule-form";

const values = (changes: Partial<ScheduleValues> = {}): ScheduleValues => ({
  ...scheduleValues(null, "Europe/Rome"),
  ...changes,
});

afterEach(() => vi.restoreAllMocks());

describe("what the form of a schedule starts with", () => {
  it("is every day at nine in the zone of the browser for a new schedule", () => {
    expect(scheduleValues(null, "Europe/Rome")).toEqual({
      frequency: "daily",
      minute: "0",
      time: "09:00",
      weekday: "0",
      day: "1",
      timezone: "Europe/Rome",
    });
  });

  it.each([
    [
      { frequency: "hourly", minute: 5, timezone: "UTC" } as const,
      { frequency: "hourly", minute: "5", time: "09:05", weekday: "0", day: "1", timezone: "UTC" },
    ],
    [
      { frequency: "daily", minute: 0, hour: 7, timezone: "Asia/Karachi" } as const,
      { frequency: "daily", minute: "0", time: "07:00", weekday: "0", day: "1" },
    ],
    [
      { frequency: "weekly", minute: 30, hour: 18, weekday: 4, timezone: "UTC" } as const,
      { frequency: "weekly", minute: "30", time: "18:30", weekday: "4", day: "1" },
    ],
    [
      { frequency: "monthly", minute: 15, hour: 0, day: 31, timezone: "UTC" } as const,
      { frequency: "monthly", minute: "15", time: "00:15", weekday: "0", day: "31" },
    ],
  ])("shows a schedule that exists as it is: %o", (schedule, shown) => {
    expect(scheduleValues(schedule, "Europe/Rome")).toEqual({
      timezone: schedule.timezone,
      ...shown,
    });
  });

  it("reads a schedule back as it was", () => {
    const schedules = [
      { frequency: "hourly", minute: 5, timezone: "UTC" },
      { frequency: "daily", minute: 0, hour: 7, timezone: "Asia/Karachi" },
      { frequency: "weekly", minute: 30, hour: 18, weekday: 4, timezone: "UTC" },
      { frequency: "monthly", minute: 15, hour: 0, day: 31, timezone: "UTC" },
    ] as const;
    for (const schedule of schedules) {
      expect(readSchedule(scheduleValues(schedule, "Europe/Rome"))).toEqual({ schedule });
    }
  });
});

describe("the schedule that a form describes", () => {
  it("leaves out what its frequency does not use", () => {
    // The fields of the other frequencies keep what was typed, and none of it is sent.
    const typed = { minute: "45", time: "06:20", weekday: "6", day: "28", timezone: "UTC" };
    expect(readSchedule(values({ ...typed, frequency: "hourly" }))).toEqual({
      schedule: { frequency: "hourly", minute: 45, timezone: "UTC" },
    });
    expect(readSchedule(values({ ...typed, frequency: "daily" }))).toEqual({
      schedule: { frequency: "daily", minute: 20, hour: 6, timezone: "UTC" },
    });
    expect(readSchedule(values({ ...typed, frequency: "weekly" }))).toEqual({
      schedule: { frequency: "weekly", minute: 20, hour: 6, weekday: 6, timezone: "UTC" },
    });
    expect(readSchedule(values({ ...typed, frequency: "monthly" }))).toEqual({
      schedule: { frequency: "monthly", minute: 20, hour: 6, day: 28, timezone: "UTC" },
    });
  });

  it("takes midnight, the last minute of the day and a time with seconds", () => {
    expect(readSchedule(values({ time: "00:00" })).schedule).toMatchObject({ hour: 0, minute: 0 });
    expect(readSchedule(values({ time: "23:59" })).schedule).toMatchObject({
      hour: 23,
      minute: 59,
    });
    expect(readSchedule(values({ time: "07:05:00" })).schedule).toMatchObject({
      hour: 7,
      minute: 5,
    });
  });

  it.each(["", " ", "60", "-1", "1.5", "5e1", "abc", "007"])(
    "refuses the minute “%s” of an hourly schedule",
    (minute) => {
      expect(readSchedule(values({ frequency: "hourly", minute }))).toEqual({
        errors: { minute: "Enter a minute from 0 to 59." },
      });
    },
  );

  it.each(["", "9", "24:00", "12:60", "noon"])("refuses the time “%s”", (time) => {
    expect(readSchedule(values({ time }))).toEqual({
      errors: { time: "Enter a time of day, such as 09:00." },
    });
  });

  it.each(["", "0", "32", "1.5", "first"])("refuses the day “%s” of a month", (day) => {
    expect(readSchedule(values({ frequency: "monthly", day }))).toEqual({
      errors: { day: "Enter a day from 1 to 31." },
    });
  });

  it("does not look at a field that the frequency does not use", () => {
    expect(readSchedule(values({ frequency: "daily", minute: "99", day: "99" })).errors).toBe(
      undefined,
    );
    expect(readSchedule(values({ frequency: "hourly", time: "", day: "" })).errors).toBe(undefined);
  });

  it("names every field that is wrong at once", () => {
    expect(
      readSchedule(values({ frequency: "monthly", time: "", day: "40", timezone: " " })),
    ).toEqual({
      errors: {
        time: "Enter a time of day, such as 09:00.",
        day: "Enter a day from 1 to 31.",
        timezone: "Choose a time zone.",
      },
    });
    expect(readSchedule(values({ frequency: "hourly", minute: "", timezone: "" }))).toEqual({
      errors: { minute: "Enter a minute from 0 to 59.", timezone: "Choose a time zone." },
    });
  });
});

describe("the time zones to choose from", () => {
  it("start with UTC and are in the order of the alphabet after it", () => {
    const zones = timeZones("Europe/Rome");
    expect(zones[0]).toBe("UTC");
    expect(zones.filter((zone) => zone === "UTC")).toHaveLength(1);
    expect(zones).toContain("Europe/Rome");
    expect(zones).toContain(browserZone());
    const rest = zones.slice(1);
    expect(rest).toEqual([...rest].sort());
    expect(new Set(zones).size).toBe(zones.length);
  });

  it("contain the zone of a schedule that this browser does not know", () => {
    expect(timeZones("Mars/Olympus_Mons")).toContain("Mars/Olympus_Mons");
    expect(timeZones("")).not.toContain("");
  });

  it("are UTC, the own zone and the zone of the schedule in a browser without a list", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockImplementation(() => {
      throw new RangeError("not supported");
    });
    const rest = [...new Set([browserZone(), "Asia/Karachi"])].filter((zone) => zone !== "UTC");
    expect(timeZones("Asia/Karachi")).toEqual(["UTC", ...rest.sort()]);
  });
});

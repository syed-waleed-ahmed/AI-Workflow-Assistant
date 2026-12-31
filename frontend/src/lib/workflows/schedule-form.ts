import type { Schedule } from "@/lib/api/types";

export type Frequency = Schedule["frequency"];

export const FREQUENCIES: readonly { value: Frequency; label: string }[] = [
  { value: "hourly", label: "Every hour" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
];

/** In the order of the API, which counts from Monday as 0. */
export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/**
 * A schedule as its form holds it: text in every field, also in those that the chosen frequency
 * does not use, so that they are still there when the frequency is changed back.
 */
export interface ScheduleValues {
  frequency: Frequency;
  /** The minute of the hour, for a schedule that runs every hour. */
  minute: string;
  /** The time of day on a 24-hour clock, "09:00", as a time field gives it. */
  time: string;
  weekday: string;
  /** The day of the month. */
  day: string;
  timezone: string;
}

export type ScheduleField = "minute" | "time" | "day" | "timezone";
export type ScheduleErrors = Partial<Record<ScheduleField, string>>;

const two = (value: number) => String(value).padStart(2, "0");

/** The time zone of this browser, or UTC where it does not say. */
export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * The time zones to choose from: UTC, then every zone that this browser knows by name. `current`
 * is among them whatever it is, so that a schedule from elsewhere keeps its zone.
 */
export function timeZones(current: string): string[] {
  let known: string[] = [];
  try {
    known = Intl.supportedValuesOf("timeZone");
  } catch {
    // An older browser has no list: UTC, its own zone and the zone of the schedule are left.
  }
  const zones = new Set([...known, browserZone(), current]);
  zones.delete("");
  zones.delete("UTC");
  return ["UTC", ...[...zones].sort()];
}

/** What the form starts with: the schedule as it is, or every day at nine in `zone`. */
export function scheduleValues(schedule: Schedule | null, zone: string): ScheduleValues {
  if (!schedule) {
    return {
      frequency: "daily",
      minute: "0",
      time: "09:00",
      weekday: "0",
      day: "1",
      timezone: zone,
    };
  }
  return {
    frequency: schedule.frequency,
    minute: String(schedule.minute),
    time: `${two(schedule.hour ?? 9)}:${two(schedule.minute)}`,
    weekday: String(schedule.weekday ?? 0),
    day: String(schedule.day ?? 1),
    timezone: schedule.timezone,
  };
}

/** A whole number from `least` to `most` that is written in digits only, or null. */
function wholeNumber(text: string, least: number, most: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= least && value <= most ? value : null;
}

/**
 * The schedule that the form describes, or what is wrong with the fields that its frequency
 * uses. The API refuses a field that a frequency does not need, so those are left out.
 */
export function readSchedule(
  values: ScheduleValues,
): { schedule: Schedule; errors?: undefined } | { schedule?: undefined; errors: ScheduleErrors } {
  const errors: ScheduleErrors = {};
  const { frequency } = values;
  const timezone = values.timezone.trim();
  if (!timezone) errors.timezone = "Choose a time zone.";

  if (frequency === "hourly") {
    const minute = wholeNumber(values.minute, 0, 59);
    if (minute === null) errors.minute = "Enter a minute from 0 to 59.";
    if (minute === null || errors.timezone) return { errors };
    return { schedule: { frequency, minute, timezone } };
  }

  // A time field may add seconds, which a schedule does not have.
  const time = /^([01]\d|2[0-3]):([0-5]\d)(?::\d{2})?$/.exec(values.time.trim());
  if (!time) errors.time = "Enter a time of day, such as 09:00.";
  const day = frequency === "monthly" ? wholeNumber(values.day, 1, 31) : null;
  if (frequency === "monthly" && day === null) errors.day = "Enter a day from 1 to 31.";
  if (!time || Object.keys(errors).length > 0) return { errors };

  const schedule: Schedule = {
    frequency,
    minute: Number(time[2]),
    hour: Number(time[1]),
    timezone,
  };
  if (frequency === "weekly") schedule.weekday = wholeNumber(values.weekday, 0, 6) ?? 0;
  if (day !== null) schedule.day = day;
  return { schedule };
}

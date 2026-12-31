import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { browserZone } from "@/lib/workflows/schedule-form";
import { TRIGGER_INFO } from "@/lib/workflows/triggers";
import { axe } from "@/test/axe";
import { clickOutside, everythingHeld } from "@/test/connections-page";
import {
  HOOK_ADDRESS,
  HOOK_SECRET,
  lastRun,
  NEW_HOOK_ADDRESS,
  NEW_HOOK_SECRET,
  serveTriggers,
  showTriggers,
  trigger,
  triggerPath,
  TRIGGERS_PATH,
} from "@/test/triggers";
import { errorResponse, jsonResponse } from "@/test/utils";
import { RUN_ID } from "@/test/workflow-fixtures";

const schedule = trigger("schedule");
const webhook = trigger("webhook");
const upload = trigger("dataset");
const MONDAYS_AT_NINE = "Every Monday at 09:00 (Europe/Rome)";
const HOOK = "Webhook, address ending in x7Qd";
const UPLOAD = "Upload of a dataset named “Sales”";
const SWITCHED_OFF =
  "Switched off: its last 5 runs failed. Switch it on again when the cause is solved.";
const BUSY = "The server is busy. Try again in a moment.";
const busy = () => errorResponse(503, "service_unavailable", BUSY);

const opener = () => screen.findByRole("button", { name: /^Triggers/ });
const dialogNamed = (name: string) => screen.findByRole("dialog", { name });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const rows = (dialog: HTMLElement) => within(dialog).getAllByRole("listitem");
const titles = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
const button = (scope: HTMLElement, name: string) => within(scope).getByRole("button", { name });

/** Opens the dialog and waits for the list in it. */
async function open(user: UserEvent): Promise<HTMLElement> {
  await user.click(await opener());
  const dialog = await dialogNamed("Triggers");
  await waitFor(() => expect(within(dialog).queryByText("Loading triggers")).toBeNull());
  return dialog;
}

/** Opens the form for a new trigger, with one of the three kinds chosen. */
async function newTrigger(user: UserEvent, kind?: string): Promise<HTMLElement> {
  const dialog = await open(user);
  await user.click(button(dialog, "Add a trigger"));
  const form = await dialogNamed("New trigger");
  if (kind) await user.click(within(form).getByRole("radio", { name: kind }));
  return form;
}

const REQUEST = "A request from another program";
const UPLOADED = "The upload of a dataset";

const setTime = (form: HTMLElement, time: string) =>
  fireEvent.change(within(form).getByLabelText("Time of day"), { target: { value: time } });

async function type(user: UserEvent, form: HTMLElement, label: string, text: string) {
  const field = within(form).getByLabelText(label);
  await user.clear(field);
  if (text) await user.type(field, text);
}

describe("the button that opens the triggers", () => {
  it("says how many triggers are switched on", async () => {
    serveTriggers([schedule, webhook, trigger("dataset", { enabled: false })]);
    showTriggers();
    const found = await screen.findByRole("button", { name: "Triggers, 2 switched on" });
    expect(found).toHaveTextContent(/^Triggers\s*2$/);
  });

  it("asks nothing of the API for a workflow that was never published, and says what to do", async () => {
    const user = userEvent.setup();
    const { api } = serveTriggers();
    showTriggers({ published: false });
    const dialog = await open(user);

    expect(within(dialog).getByText(/This workflow is not published yet/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Add a trigger" })).toBeNull();
    expect(api.calls).toHaveLength(0);
    expect(await axe(dialog)).toHaveNoViolations();

    await user.click(button(dialog, "Done"));
    await closed();
    expect(await opener()).toHaveFocus();
  });
});

describe("the list of triggers", () => {
  it("shows what starts a run, whether it is on, and what it did last", async () => {
    const user = userEvent.setup();
    const skipped = "Skipped on 28 December 2026 at 09:00 UTC: the limit of runs for a day.";
    serveTriggers([
      trigger("schedule", { last_run: lastRun("failed"), note: skipped }),
      trigger("webhook", { require_signature: false }),
      trigger("dataset", { enabled: false, note: SWITCHED_OFF }),
    ]);
    showTriggers();
    const dialog = await open(user);

    expect(within(dialog).getByRole("heading", { name: "Triggers" })).toHaveFocus();
    expect(titles(dialog)).toEqual([MONDAYS_AT_NINE, HOOK, UPLOAD]);
    const [first, second, third] = rows(dialog) as [HTMLElement, HTMLElement, HTMLElement];

    expect(first).toHaveTextContent("Schedule");
    expect(within(first).getByText("On")).toBeInTheDocument();
    expect(first).toHaveTextContent("Next run");
    expect(first.querySelector("time[datetime='2027-01-04T08:00:00Z']")).not.toBeNull();
    expect(within(first).getByText(skipped)).toBeInTheDocument();
    expect(within(first).getByText("Failed")).toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "Open the run" })).toHaveAttribute(
      "href",
      `/app/runs/${RUN_ID}`,
    );

    expect(second).toHaveTextContent("Takes requests without a signature");
    expect(second).toHaveTextContent("Has not started a run yet.");

    expect(within(third).getByText("Off")).toBeInTheDocument();
    expect(within(third).getByText(SWITCHED_OFF)).toBeInTheDocument();
    expect(within(third).queryByRole("button", { name: /^New address/ })).toBeNull();
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it("gives no next time for a schedule that is switched off, and says that a webhook wants a signature", async () => {
    const user = userEvent.setup();
    serveTriggers([trigger("schedule", { enabled: false, next_at: null }), webhook]);
    showTriggers();
    const [first, second] = rows(await open(user)) as [HTMLElement, HTMLElement];
    expect(first).not.toHaveTextContent("Next run");
    expect(second).toHaveTextContent("Takes signed requests only");
  });

  it.each([
    {
      name: "a schedule on a server that sleeps",
      items: [trigger("schedule", { schedules_exact: false })],
      said: true,
    },
    { name: "a schedule on a server that is always awake", items: [schedule], said: false },
    { name: "no schedule", items: [trigger("webhook", { schedules_exact: false })], said: false },
  ])("says that a run can start late only where that is so: $name", async ({ items, said }) => {
    const user = userEvent.setup();
    serveTriggers(items);
    showTriggers();
    const dialog = await open(user);
    const sentence = within(dialog).queryByText(/This server sleeps while nobody uses it/);
    expect(sentence !== null).toBe(said);
  });

  it("says so when there are none", async () => {
    const user = userEvent.setup();
    serveTriggers();
    showTriggers();
    expect(await opener()).toHaveAccessibleName("Triggers");
    const dialog = await open(user);
    expect(within(dialog).getByText(/^No triggers yet\./)).toBeInTheDocument();
    expect(button(dialog, "Add a trigger")).toBeEnabled();
  });

  it("says so when they cannot be loaded, and loads them on a new try", async () => {
    const user = userEvent.setup();
    let works = false;
    serveTriggers([schedule], {
      [`GET ${TRIGGERS_PATH}`]: () => (works ? jsonResponse({ items: [schedule] }) : busy()),
    });
    showTriggers();
    const dialog = await open(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("The triggers could not be loaded");
    expect(alert).toHaveTextContent(BUSY);

    works = true;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(titles(dialog)).toEqual([MONDAYS_AT_NINE]));
  });
});

describe("switching a trigger off and on", () => {
  it("switches it off, and on again without the note that it had", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([trigger("schedule", { note: "Skipped on 28 December." })]);
    showTriggers();
    const dialog = await open(user);

    await user.click(button(dialog, `Switch off: ${MONDAYS_AT_NINE}`));
    const on = await within(dialog).findByRole("button", { name: `Switch on: ${MONDAYS_AT_NINE}` });
    expect(on).toHaveFocus();
    expect(sent("PATCH")[0]?.body).toEqual({ enabled: false });
    const [row] = rows(dialog) as [HTMLElement];
    expect(within(row).getByText("Off")).toBeInTheDocument();
    expect(row).not.toHaveTextContent("Next run");
    expect(row).toHaveTextContent("Skipped on 28 December.");

    await user.click(on);
    await within(dialog).findByRole("button", { name: `Switch off: ${MONDAYS_AT_NINE}` });
    expect(sent("PATCH")[1]?.body).toEqual({ enabled: true });
    expect(rows(dialog)[0]).not.toHaveTextContent("Skipped on 28 December.");

    // The button on the page counts those that are on.
    await user.click(button(dialog, "Done"));
    await closed();
    expect(await opener()).toHaveAccessibleName("Triggers, 1 switched on");
  });

  it("says what the API says when it cannot be switched, and can be tried again", async () => {
    const user = userEvent.setup();
    let works = false;
    const served = serveTriggers([upload], {
      [`PATCH ${triggerPath(upload.id)}`]: () => {
        if (!works) return busy();
        served.state.items = [{ ...upload, enabled: false }];
        return jsonResponse(served.state.items[0]);
      },
    });
    const { sent } = served;
    showTriggers();
    const dialog = await open(user);
    const [row] = rows(dialog) as [HTMLElement];

    await user.click(button(row, `Switch off: ${UPLOAD}`));
    await waitFor(() => expect(within(row).getByRole("status")).toHaveTextContent(BUSY));
    expect(within(row).getByText("On")).toBeInTheDocument();

    works = true;
    await user.click(button(row, `Switch off: ${UPLOAD}`));
    await within(row).findByRole("button", { name: `Switch on: ${UPLOAD}` });
    expect(within(row).getByRole("status")).toBeEmptyDOMElement();
    expect(sent("PATCH")).toHaveLength(2);
  });
});

describe("a new schedule", () => {
  it("starts as every day at nine in the time zone of the browser", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user);
    const zone = browserZone();

    const chosen = within(form).getByRole("radio", { name: "A time that comes round" });
    expect(chosen).toHaveAccessibleDescription(TRIGGER_INFO.schedule.description);
    expect(chosen).toBeChecked();
    expect(chosen).toHaveFocus();
    expect(within(form).getAllByRole("radio")).toHaveLength(3);
    expect(within(form).getByLabelText("Repeats")).toHaveValue("daily");
    expect(within(form).getByLabelText("Time of day")).toHaveValue("09:00");
    expect(within(form).getByLabelText("Time zone")).toHaveValue(zone);
    expect(within(form).queryByLabelText("Day of the week")).toBeNull();
    expect(within(form).queryByLabelText("Day of the month")).toBeNull();
    expect(within(form).queryByLabelText("Minute of the hour")).toBeNull();
    expect(await axe(form)).toHaveNoViolations();

    await user.click(button(form, "Add trigger"));
    const list = await dialogNamed("Triggers");
    expect(sent("POST")[0]?.body).toEqual({
      kind: "schedule",
      schedule: { frequency: "daily", minute: 0, hour: 9, timezone: zone },
    });
    expect(titles(list)).toEqual([`Every day at 09:00 (${zone})`]);
    expect(await screen.findByText("Trigger added")).toBeInTheDocument();
    expect(button(list, "Add a trigger")).toHaveFocus();
  });

  it("asks for the day of the week of a schedule that runs every week", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user);

    await user.selectOptions(within(form).getByLabelText("Repeats"), "Every week");
    await user.selectOptions(within(form).getByLabelText("Day of the week"), "Friday");
    setTime(form, "18:30");
    await user.selectOptions(within(form).getByLabelText("Time zone"), "UTC");
    await user.click(button(form, "Add trigger"));

    expect(titles(await dialogNamed("Triggers"))).toEqual(["Every Friday at 18:30 (UTC)"]);
    expect(sent("POST")[0]?.body).toEqual({
      kind: "schedule",
      schedule: { frequency: "weekly", minute: 30, hour: 18, weekday: 4, timezone: "UTC" },
    });
  });

  it("asks for the day of a schedule that runs every month, and says what a short month does", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user);

    await user.selectOptions(within(form).getByLabelText("Repeats"), "Every month");
    const day = within(form).getByLabelText("Day of the month");
    expect(day).toHaveAccessibleDescription(
      "In a month that does not have this day, the run starts on its last day.",
    );
    await type(user, form, "Day of the month", "31");
    setTime(form, "07:05");
    await user.selectOptions(within(form).getByLabelText("Time zone"), "UTC");
    await user.click(button(form, "Add trigger"));

    await dialogNamed("Triggers");
    expect(sent("POST")[0]?.body).toEqual({
      kind: "schedule",
      schedule: { frequency: "monthly", minute: 5, hour: 7, day: 31, timezone: "UTC" },
    });
  });

  it("asks only for the minute of a schedule that runs every hour", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user);

    await user.selectOptions(within(form).getByLabelText("Repeats"), "Every hour");
    expect(within(form).queryByLabelText("Time of day")).toBeNull();
    await type(user, form, "Minute of the hour", "15");
    await user.selectOptions(within(form).getByLabelText("Time zone"), "UTC");
    await user.click(button(form, "Add trigger"));

    expect(titles(await dialogNamed("Triggers"))).toEqual(["Every hour at :15 (UTC)"]);
    expect(sent("POST")[0]?.body).toEqual({
      kind: "schedule",
      schedule: { frequency: "hourly", minute: 15, timezone: "UTC" },
    });
  });

  it("names what is wrong at its field, puts the cursor there and sends nothing", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user);

    await user.selectOptions(within(form).getByLabelText("Repeats"), "Every month");
    await type(user, form, "Day of the month", "40");
    await user.click(button(form, "Add trigger"));

    const day = within(form).getByLabelText("Day of the month");
    expect(day).toBeInvalid();
    expect(day).toHaveFocus();
    expect(day).toHaveAccessibleDescription(/^Enter a day from 1 to 31\./);
    expect(within(form).getByRole("alert")).toHaveTextContent("Enter a day from 1 to 31.");
    expect(sent("POST")).toHaveLength(0);
    expect(await axe(form)).toHaveNoViolations();

    await type(user, form, "Day of the month", "28");
    await user.click(button(form, "Add trigger"));
    await dialogNamed("Triggers");
    expect(sent("POST")).toHaveLength(1);
  });

  it("shows what the API says when it refuses, and keeps what was chosen", async () => {
    const user = userEvent.setup();
    const limit = "A workflow can have 5 triggers. Delete one to add another.";
    serveTriggers([], {
      [`POST ${TRIGGERS_PATH}`]: errorResponse(429, "trigger_limit_reached", limit),
    });
    showTriggers();
    const form = await newTrigger(user);
    await user.selectOptions(within(form).getByLabelText("Repeats"), "Every week");
    await user.click(button(form, "Add trigger"));

    expect(await within(form).findByRole("alert")).toHaveTextContent(limit);
    expect(form).toHaveAccessibleName("New trigger");
    expect(within(form).getByLabelText("Repeats")).toHaveValue("weekly");
    expect(button(form, "Add trigger")).toBeEnabled();
  });

  it("says at the field when the server does not know the time zone", async () => {
    const user = userEvent.setup();
    const raw = "Value error, unknown time zone; use an IANA name such as Europe/Rome";
    serveTriggers([], {
      [`POST ${TRIGGERS_PATH}`]: errorResponse(422, "validation_error", raw, [
        { field: "schedule.schedule.timezone", message: raw },
      ]),
    });
    showTriggers();
    const form = await newTrigger(user);
    await user.click(button(form, "Add trigger"));

    const zone = within(form).getByLabelText("Time zone");
    await waitFor(() => expect(zone).toBeInvalid());
    expect(zone).toHaveAccessibleDescription(
      /^This server does not know this time zone\. Choose another one, or UTC\./,
    );
    expect(form).not.toHaveTextContent("Value error");
  });
});

describe("a trigger for a new dataset", () => {
  it("fills in the name that a step asks for, and wants a name", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers({ datasetNames: ["Weekly sales", "Returns"] });
    const form = await newTrigger(user, UPLOADED);

    const name = within(form).getByLabelText("Name of the dataset");
    expect(name).toHaveValue("Weekly sales");
    expect(within(form).queryByLabelText("Repeats")).toBeNull();

    await user.clear(name);
    await user.click(button(form, "Add trigger"));
    expect(name).toBeInvalid();
    expect(name).toHaveFocus();
    expect(within(form).getByRole("alert")).toHaveTextContent("Enter the name of the dataset.");
    expect(sent("POST")).toHaveLength(0);

    await user.type(name, "  Returns ");
    await user.click(button(form, "Add trigger"));
    expect(titles(await dialogNamed("Triggers"))).toEqual(["Upload of a dataset named “Returns”"]);
    expect(sent("POST")[0]?.body).toEqual({ kind: "dataset", dataset_name: "Returns" });
  });
});

describe("a new webhook", () => {
  it("shows its address and its signing secret once, and keeps neither", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    const { client } = showTriggers();
    const form = await newTrigger(user, REQUEST);
    const full = `${window.location.origin}${HOOK_ADDRESS}`;

    expect(within(form).getByLabelText("Requests must be signed")).toBeChecked();
    expect(within(form).queryByText(/anyone who learns the address/)).toBeNull();
    await user.click(button(form, "Add trigger"));

    const shown = await dialogNamed("Copy the address and the signing secret now");
    expect(sent("POST")[0]?.body).toEqual({ kind: "webhook", require_signature: true });
    const address = within(shown).getByLabelText("Address");
    expect(address).toHaveValue(full);
    expect(address).toHaveFocus();
    expect(within(shown).getByLabelText("Signing secret")).toHaveValue(HOOK_SECRET);
    for (const header of ["X-Workflow-Timestamp", "X-Workflow-Signature", "Idempotency-Key"]) {
      expect(shown).toHaveTextContent(header);
    }
    expect(await axe(shown)).toHaveNoViolations();

    // Nothing closes it by accident: no cross, no Escape, no click next to it.
    expect(within(shown).queryByRole("button", { name: "Close" })).toBeNull();
    await user.keyboard("{Escape}");
    clickOutside();
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Copy the address and the signing secret now",
    );

    await user.click(button(shown, "Copy the address"));
    expect(await navigator.clipboard.readText()).toBe(full);
    await user.click(button(shown, "Copy the secret"));
    expect(await navigator.clipboard.readText()).toBe(HOOK_SECRET);
    expect(within(shown).getAllByText("Copied.")).toHaveLength(2);

    await user.click(button(shown, "Done"));
    const list = await dialogNamed("Triggers");
    expect(titles(list)).toEqual(["Webhook, address ending in 7Hq2"]);
    expect(button(list, "Add a trigger")).toHaveFocus();
    await waitFor(() => {
      const held = everythingHeld(client);
      expect(held).not.toContain(HOOK_SECRET);
      expect(held).not.toContain(HOOK_ADDRESS);
    });
  });

  it("warns before it is set up without a signature, and leaves the signature out of the steps", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers();
    showTriggers();
    const form = await newTrigger(user, REQUEST);

    await user.click(within(form).getByLabelText("Requests must be signed"));
    expect(
      within(form).getByText("Without a signature, anyone who learns the address can start a run."),
    ).toBeInTheDocument();
    await user.click(button(form, "Add trigger"));

    const shown = await dialogNamed("Copy the address and the signing secret now");
    expect(sent("POST")[0]?.body).toEqual({ kind: "webhook", require_signature: false });
    expect(shown).not.toHaveTextContent("X-Workflow-Signature");
    expect(shown).toHaveTextContent("Requests do not have to be signed at the moment");
    expect(shown).toHaveTextContent("anyone who learns the address can start a run");
    expect(shown).toHaveTextContent("Idempotency-Key");
  });

  it("shows the address alone where the server could not make a signing secret", async () => {
    const user = userEvent.setup();
    const made = trigger("webhook", {
      id: "new-1",
      require_signature: false,
      address_hint: "7Hq2",
    });
    serveTriggers([], {
      [`POST ${TRIGGERS_PATH}`]: jsonResponse(
        { ...made, address: HOOK_ADDRESS, signing_secret: null },
        201,
      ),
    });
    showTriggers();
    const form = await newTrigger(user, REQUEST);
    await user.click(within(form).getByLabelText("Requests must be signed"));
    await user.click(button(form, "Add trigger"));

    const shown = await dialogNamed("Copy the address now");
    expect(shown).toHaveAccessibleDescription(
      "The webhook is set up. This is the only time that its address is shown.",
    );
    expect(within(shown).queryByLabelText("Signing secret")).toBeNull();
  });

  it("says who can help when the server has no key to store a signing secret with", async () => {
    const user = userEvent.setup();
    const said =
      "This server has no key to store a signing secret with, so a webhook that requires a signature cannot be set up.";
    serveTriggers([], {
      [`POST ${TRIGGERS_PATH}`]: errorResponse(503, "connections_not_configured", said),
    });
    showTriggers();
    const form = await newTrigger(user, REQUEST);
    await user.click(button(form, "Add trigger"));

    const alert = await within(form).findByRole("alert");
    expect(alert).toHaveTextContent(said);
    expect(alert).toHaveTextContent("CREDENTIALS_KEYS");
    expect(alert).toHaveTextContent("Until then a webhook can only be set up without a signature.");
    expect(within(form).getByLabelText("Requests must be signed")).toBeChecked();
  });
});

describe("changing a trigger", () => {
  it("shows a schedule as it is and saves what was changed", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([schedule, upload]);
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `Change: ${MONDAYS_AT_NINE}`));

    const form = await dialogNamed("Change trigger");
    expect(form).toHaveAccessibleDescription(`${MONDAYS_AT_NINE}.`);
    // The kind of a trigger stays, so it is not asked for.
    expect(within(form).queryAllByRole("radio")).toHaveLength(0);
    const repeats = within(form).getByLabelText("Repeats");
    expect(repeats).toHaveValue("weekly");
    expect(repeats).toHaveFocus();
    expect(within(form).getByLabelText("Day of the week")).toHaveValue("0");
    expect(within(form).getByLabelText("Time of day")).toHaveValue("09:00");
    expect(within(form).getByLabelText("Time zone")).toHaveValue("Europe/Rome");
    expect(await axe(form)).toHaveNoViolations();

    await user.selectOptions(repeats, "Every day");
    setTime(form, "06:15");
    await user.click(button(form, "Save changes"));

    const list = await dialogNamed("Triggers");
    const after = "Every day at 06:15 (Europe/Rome)";
    expect(titles(list)).toEqual([after, UPLOAD]);
    expect(sent("PATCH")[0]?.path).toBe(triggerPath(schedule.id));
    expect(sent("PATCH")[0]?.body).toEqual({
      schedule: { frequency: "daily", minute: 15, hour: 6, timezone: "Europe/Rome" },
    });
    expect(await screen.findByText("Trigger changed")).toBeInTheDocument();
    expect(button(list, `Change: ${after}`)).toHaveFocus();
  });

  it("keeps the time zone of a schedule that this browser does not know", async () => {
    const user = userEvent.setup();
    const elsewhere = {
      frequency: "daily",
      minute: 0,
      hour: 9,
      timezone: "Mars/Olympus_Mons",
    } as const;
    const { sent } = serveTriggers([
      trigger("schedule", {
        schedule: elsewhere,
        schedule_text: "every day at 09:00 (Mars/Olympus_Mons)",
      }),
    ]);
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, "Change: Every day at 09:00 (Mars/Olympus_Mons)"));
    const form = await dialogNamed("Change trigger");
    expect(within(form).getByLabelText("Time zone")).toHaveValue("Mars/Olympus_Mons");
    setTime(form, "10:00");
    await user.click(button(form, "Save changes"));
    await dialogNamed("Triggers");
    expect(sent("PATCH")[0]?.body).toEqual({ schedule: { ...elsewhere, hour: 10 } });
  });

  it("changes the name that an upload has to have", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([upload]);
    showTriggers({ datasetNames: ["Weekly sales"] });
    const dialog = await open(user);
    await user.click(button(dialog, `Change: ${UPLOAD}`));

    const form = await dialogNamed("Change trigger");
    const name = within(form).getByLabelText("Name of the dataset");
    // The name of the trigger, not the one that a step suggests.
    expect(name).toHaveValue("Sales");
    expect(name).toHaveFocus();
    await type(user, form, "Name of the dataset", "Returns");
    await user.click(button(form, "Save changes"));

    expect(titles(await dialogNamed("Triggers"))).toEqual(["Upload of a dataset named “Returns”"]);
    expect(sent("PATCH")[0]?.body).toEqual({ dataset_name: "Returns" });
  });

  it("changes whether a webhook wants a signature, and says why not when it has no secret", async () => {
    const user = userEvent.setup();
    const missing =
      "This webhook has no signing secret. Replace its address to get one, and then require the signature.";
    const open_ = trigger("webhook", {
      id: "t-open",
      require_signature: false,
      address_hint: "aB3d",
    });
    const { sent } = serveTriggers([webhook, open_], {
      [`PATCH ${triggerPath(open_.id)}`]: errorResponse(409, "signing_secret_missing", missing),
    });
    showTriggers();
    const dialog = await open(user);

    await user.click(button(dialog, `Change: ${HOOK}`));
    let form = await dialogNamed("Change trigger");
    const signed = within(form).getByLabelText("Requests must be signed");
    expect(signed).toBeChecked();
    expect(signed).toHaveFocus();
    expect(signed).toHaveAccessibleDescription(/The address and the secret stay as they are\./);
    await user.click(signed);
    await user.click(button(form, "Save changes"));
    const list = await dialogNamed("Triggers");
    expect(sent("PATCH")[0]?.body).toEqual({ require_signature: false });
    expect(rows(list)[0]).toHaveTextContent("Takes requests without a signature");

    await user.click(button(list, "Change: Webhook, address ending in aB3d"));
    form = await dialogNamed("Change trigger");
    await user.click(within(form).getByLabelText("Requests must be signed"));
    await user.click(button(form, "Save changes"));
    expect(await within(form).findByRole("alert")).toHaveTextContent(missing);
    expect(sent("PATCH")[1]?.body).toEqual({ require_signature: true });
  });

  it("goes back to the list on Escape and on Cancel, and a click next to the form loses nothing", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([upload]);
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `Change: ${UPLOAD}`));
    let form = await dialogNamed("Change trigger");
    await type(user, form, "Name of the dataset", "Half typed");

    clickOutside();
    expect(within(form).getByLabelText("Name of the dataset")).toHaveValue("Half typed");

    await user.keyboard("{Escape}");
    let list = await dialogNamed("Triggers");
    expect(button(list, `Change: ${UPLOAD}`)).toHaveFocus();

    // What was typed and left is gone with the form.
    await user.click(button(list, `Change: ${UPLOAD}`));
    form = await dialogNamed("Change trigger");
    expect(within(form).getByLabelText("Name of the dataset")).toHaveValue("Sales");
    await user.click(button(form, "Cancel"));
    list = await dialogNamed("Triggers");
    expect(button(list, `Change: ${UPLOAD}`)).toHaveFocus();
    expect(sent("PATCH")).toHaveLength(0);

    // From the list, Escape closes the dialog.
    await user.keyboard("{Escape}");
    await closed();
    expect(await opener()).toHaveFocus();
  });
});

describe("a new address for a webhook", () => {
  it("asks first, and shows the new address and the new secret once", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([webhook]);
    const { client } = showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `New address: ${HOOK}`));

    const question = await dialogNamed("Replace the address of this webhook?");
    expect(question).toHaveAccessibleDescription(
      /The address ending in x7Qd and its secret stop working at once\./,
    );
    expect(button(question, "Cancel")).toHaveFocus();
    expect(sent("POST")).toHaveLength(0);
    expect(await axe(question)).toHaveNoViolations();

    await user.click(button(question, "Replace the address"));
    const shown = await dialogNamed("Copy the address and the signing secret now");
    expect(sent("POST")[0]?.path).toBe(`${triggerPath(webhook.id)}/rotate`);
    expect(shown).toHaveAccessibleDescription(/The ones before no longer work\./);
    expect(within(shown).getByLabelText("Address")).toHaveValue(
      `${window.location.origin}${NEW_HOOK_ADDRESS}`,
    );
    expect(within(shown).getByLabelText("Signing secret")).toHaveValue(NEW_HOOK_SECRET);

    await user.click(button(shown, "Done"));
    const list = await dialogNamed("Triggers");
    expect(button(list, "New address: Webhook, address ending in Zk81")).toHaveFocus();
    await waitFor(() => {
      const held = everythingHeld(client);
      expect(held).not.toContain(NEW_HOOK_SECRET);
      expect(held).not.toContain(NEW_HOOK_ADDRESS);
    });
  });

  it("keeps the address on Cancel, and says what the API says when it cannot be replaced", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([webhook], {
      [`POST ${triggerPath(webhook.id)}/rotate`]: busy(),
    });
    showTriggers();
    const dialog = await open(user);

    await user.click(button(dialog, `New address: ${HOOK}`));
    let question = await dialogNamed("Replace the address of this webhook?");
    await user.click(button(question, "Cancel"));
    const list = await dialogNamed("Triggers");
    expect(button(list, `New address: ${HOOK}`)).toHaveFocus();
    expect(sent("POST")).toHaveLength(0);

    await user.click(button(list, `New address: ${HOOK}`));
    question = await dialogNamed("Replace the address of this webhook?");
    await user.click(button(question, "Replace the address"));
    expect(await within(question).findByRole("alert")).toHaveTextContent(BUSY);
    expect(question).toHaveAccessibleName("Replace the address of this webhook?");
    expect(button(question, "Replace the address")).toBeEnabled();
  });
});

describe("deleting a trigger", () => {
  it("asks first, deletes it and says so", async () => {
    const user = userEvent.setup();
    const { sent, state } = serveTriggers([schedule, webhook]);
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `Delete trigger: ${HOOK}`));

    const question = await dialogNamed("Delete this trigger?");
    expect(question).toHaveAccessibleDescription(
      `${HOOK} will no longer start a run. A run that it has started goes on. Its address stops working at once and cannot be brought back.`,
    );
    expect(button(question, "Cancel")).toHaveFocus();
    expect(sent("DELETE")).toHaveLength(0);
    expect(await axe(question)).toHaveNoViolations();

    await user.click(button(question, "Delete trigger"));
    const list = await dialogNamed("Triggers");
    expect(sent("DELETE")[0]?.path).toBe(triggerPath(webhook.id));
    expect(state.items).toEqual([schedule]);
    expect(titles(list)).toEqual([MONDAYS_AT_NINE]);
    expect(await screen.findByText("Trigger deleted")).toBeInTheDocument();
    // Its button is gone with it, so the title of the list has the focus.
    expect(within(list).getByRole("heading", { name: "Triggers" })).toHaveFocus();
  });

  it("does not speak of an address for a trigger that has none, and keeps it on Cancel", async () => {
    const user = userEvent.setup();
    const { sent } = serveTriggers([schedule]);
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `Delete trigger: ${MONDAYS_AT_NINE}`));

    const question = await dialogNamed("Delete this trigger?");
    expect(question).toHaveAccessibleDescription(
      `${MONDAYS_AT_NINE} will no longer start a run. A run that it has started goes on.`,
    );
    await user.click(button(question, "Cancel"));
    const list = await dialogNamed("Triggers");
    expect(button(list, `Delete trigger: ${MONDAYS_AT_NINE}`)).toHaveFocus();
    expect(sent("DELETE")).toHaveLength(0);
  });

  it("says what the API says when it cannot be deleted", async () => {
    const user = userEvent.setup();
    serveTriggers([upload], { [`DELETE ${triggerPath(upload.id)}`]: busy() });
    showTriggers();
    const dialog = await open(user);
    await user.click(button(dialog, `Delete trigger: ${UPLOAD}`));
    const question = await dialogNamed("Delete this trigger?");
    await user.click(button(question, "Delete trigger"));

    expect(await within(question).findByRole("alert")).toHaveTextContent(BUSY);
    expect(button(question, "Delete trigger")).toBeEnabled();
  });
});

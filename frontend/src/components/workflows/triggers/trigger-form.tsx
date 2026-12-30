"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Field, fieldDescribedBy } from "@/components/common/form-field";
import { InlineError } from "@/components/common/states";
import { Notice, NotSetUpNotice } from "@/components/connections/notice";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, saidAboutPlaces } from "@/lib/api/client";
import type { NewTrigger, Trigger, TriggerKind } from "@/lib/api/types";
import { isNotSetUp } from "@/lib/query/connection-hooks";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import {
  browserZone,
  FREQUENCIES,
  readSchedule,
  scheduleValues,
  timeZones,
  WEEKDAYS,
  type Frequency,
  type ScheduleErrors,
  type ScheduleValues,
} from "@/lib/workflows/schedule-form";
import { TRIGGER_INFO, TRIGGER_KINDS, triggerTitle } from "@/lib/workflows/triggers";

type Errors = ScheduleErrors & { name?: string };

interface Refusal {
  /** Above the form. Null: what the API said belongs to a field. */
  general: string | null;
  timezone?: string;
  /** The server has no key to store a signing secret with. Nothing in the form is wrong then. */
  notSetUp: boolean;
}

/** Where the answer of the API to a refused form belongs. */
function refusalOf(error: unknown): Refusal {
  const notSetUp = isNotSetUp(error);
  // The zones to choose from are those of the browser, and the server may know fewer.
  if (saidAboutPlaces(error).some(({ field }) => field.endsWith("timezone"))) {
    const timezone = "This server does not know this time zone. Choose another one, or UTC.";
    return { general: null, timezone, notSetUp };
  }
  const general = errorMessage(error, "The trigger could not be saved. Please try again.");
  return { general, notSetUp };
}

const invalid = (error: string | undefined) => (error ? true : undefined);

interface ScheduleFieldsProps {
  id: string;
  /** Whether the first field takes the cursor: in a form that has nothing above it. */
  autoFocus: boolean;
  values: ScheduleValues;
  errors: Errors;
  onChange: (changes: Partial<ScheduleValues>) => void;
}

/** When a schedule is due: how often, at which time, and on the clocks of which time zone. */
function ScheduleFields({ id, autoFocus, values, errors, onChange }: ScheduleFieldsProps) {
  // The zone that the form started with stays in the list, whatever is chosen after it.
  const [first] = useState(values.timezone);
  const zones = useMemo(() => timeZones(first), [first]);
  const { frequency } = values;
  const dayHint = "In a month that does not have this day, the run starts on its last day.";
  const zoneHint =
    "The times are those on the clocks of this zone, also when they change for summer time.";
  return (
    <>
      <Field id={`${id}-frequency`} label="Repeats">
        <NativeSelect
          id={`${id}-frequency`}
          autoFocus={autoFocus}
          value={frequency}
          onChange={(event) => onChange({ frequency: event.target.value as Frequency })}
        >
          {FREQUENCIES.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {frequency === "hourly" ? (
        <Field
          id={`${id}-minute`}
          label="Minute of the hour"
          error={errors.minute}
          hint="0 is on the hour, 30 at half past."
        >
          <Input
            id={`${id}-minute`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            className="w-24"
            value={values.minute}
            aria-invalid={invalid(errors.minute)}
            aria-describedby={fieldDescribedBy(`${id}-minute`, errors.minute, true)}
            onChange={(event) => onChange({ minute: event.target.value })}
          />
        </Field>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {frequency === "weekly" ? (
            <Field id={`${id}-weekday`} label="Day of the week">
              <NativeSelect
                id={`${id}-weekday`}
                value={values.weekday}
                onChange={(event) => onChange({ weekday: event.target.value })}
              >
                {WEEKDAYS.map((name, index) => (
                  <option key={name} value={index}>
                    {name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {frequency === "monthly" ? (
            <Field id={`${id}-day`} label="Day of the month" error={errors.day} hint={dayHint}>
              <Input
                id={`${id}-day`}
                inputMode="numeric"
                autoComplete="off"
                maxLength={2}
                className="w-24"
                value={values.day}
                aria-invalid={invalid(errors.day)}
                aria-describedby={fieldDescribedBy(`${id}-day`, errors.day, true)}
                onChange={(event) => onChange({ day: event.target.value })}
              />
            </Field>
          ) : null}
          <Field id={`${id}-time`} label="Time of day" error={errors.time}>
            <Input
              id={`${id}-time`}
              type="time"
              className="w-36"
              value={values.time}
              aria-invalid={invalid(errors.time)}
              aria-describedby={fieldDescribedBy(`${id}-time`, errors.time)}
              onChange={(event) => onChange({ time: event.target.value })}
            />
          </Field>
        </div>
      )}
      <Field id={`${id}-zone`} label="Time zone" error={errors.timezone} hint={zoneHint}>
        <NativeSelect
          id={`${id}-zone`}
          value={values.timezone}
          aria-invalid={invalid(errors.timezone)}
          aria-describedby={fieldDescribedBy(`${id}-zone`, errors.timezone, true)}
          onChange={(event) => onChange({ timezone: event.target.value })}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </NativeSelect>
      </Field>
    </>
  );
}

interface TriggerFormProps {
  /** The trigger to change. Null: a new one. */
  trigger: Trigger | null;
  /** Names that the dataset of a new trigger is likely to have: the first is filled in. */
  datasetNames: readonly string[];
  pending: boolean;
  /** What the API answered when it refused the last try. */
  refusal: unknown;
  onSubmit: (request: NewTrigger) => void;
  onCancel: () => void;
}

/**
 * What a new trigger is, or the one setting of an existing trigger that can change. The kind
 * of a trigger stays: another kind is another trigger.
 */
export function TriggerForm({
  trigger,
  datasetNames,
  pending,
  refusal,
  onSubmit,
  onCancel,
}: TriggerFormProps) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<TriggerKind>(trigger?.kind ?? "schedule");
  const [schedule, setSchedule] = useState(() =>
    scheduleValues(trigger?.schedule ?? null, browserZone()),
  );
  const [name, setName] = useState(trigger?.dataset_name ?? datasetNames[0] ?? "");
  const [signed, setSigned] = useState(trigger?.require_signature ?? true);
  const [errors, setErrors] = useState<Errors>({});
  // Counts the tries that the form itself refused: after each, the first wrong field gets the cursor.
  const [refusedHere, setRefusedHere] = useState(0);
  useEffect(() => {
    if (refusedHere > 0) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [refusedHere]);

  const said = refusal ? refusalOf(refusal) : null;
  const shown: Errors = { ...errors, timezone: errors.timezone ?? said?.timezone };

  const refuse = (found: Errors) => {
    setErrors(found);
    setRefusedHere((count) => count + 1);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (kind === "schedule") {
      const read = readSchedule(schedule);
      if (read.errors) return refuse(read.errors);
      setErrors({});
      onSubmit({ kind, schedule: read.schedule });
    } else if (kind === "dataset") {
      const trimmed = name.trim();
      if (!trimmed) return refuse({ name: "Enter the name of the dataset." });
      setErrors({});
      onSubmit({ kind, dataset_name: trimmed });
    } else {
      setErrors({});
      onSubmit({ kind, require_signature: signed });
    }
  };

  return (
    <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{trigger ? "Change trigger" : "New trigger"}</DialogTitle>
        <DialogDescription>
          {trigger
            ? `${triggerTitle(trigger)}.`
            : "It starts a run of the version that is published at that moment."}
        </DialogDescription>
      </DialogHeader>
      {said?.general ? (
        said.notSetUp ? (
          <div role="alert">
            <NotSetUpNotice said={said.general}>
              Until then a webhook can only be set up without a signature.
            </NotSetUpNotice>
          </div>
        ) : (
          <InlineError>{said.general}</InlineError>
        )
      ) : null}
      {trigger ? null : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm leading-none font-medium">What starts a run</legend>
          {TRIGGER_KINDS.map((choice, index) => (
            <label
              key={choice}
              className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 has-checked:border-ring has-checked:bg-accent-soft"
            >
              <input
                type="radio"
                name={`${id}-kind`}
                value={choice}
                checked={kind === choice}
                autoFocus={index === 0}
                onChange={() => {
                  setKind(choice);
                  setErrors({});
                }}
                className="mt-1 accent-(--primary)"
              />
              <span className="min-w-0">
                <span className="block text-sm leading-5 font-medium">
                  {TRIGGER_INFO[choice].choice}
                </span>{" "}
                <span className="block text-sm leading-5 text-muted-foreground">
                  {TRIGGER_INFO[choice].description}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {kind === "schedule" ? (
        <ScheduleFields
          id={id}
          autoFocus={trigger !== null}
          values={schedule}
          errors={shown}
          onChange={(changes) => setSchedule((current) => ({ ...current, ...changes }))}
        />
      ) : null}
      {kind === "dataset" ? (
        <Field
          id={`${id}-name`}
          label="Name of the dataset"
          error={shown.name}
          hint="A run starts when a dataset with exactly this name is uploaded."
        >
          <Input
            id={`${id}-name`}
            list={datasetNames.length > 0 ? `${id}-names` : undefined}
            autoComplete="off"
            autoFocus={trigger !== null}
            maxLength={MAX_LENGTH.datasetName}
            value={name}
            aria-required="true"
            aria-invalid={invalid(shown.name)}
            aria-describedby={fieldDescribedBy(`${id}-name`, shown.name, true)}
            onChange={(event) => setName(event.target.value)}
          />
          {datasetNames.length > 0 ? (
            <datalist id={`${id}-names`}>
              {datasetNames.map((known) => (
                <option key={known} value={known} />
              ))}
            </datalist>
          ) : null}
        </Field>
      ) : null}
      {kind === "webhook" ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <input
              id={`${id}-signed`}
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              autoFocus={trigger !== null}
              checked={signed}
              aria-describedby={`${id}-signed-hint`}
              onChange={(event) => setSigned(event.target.checked)}
            />
            <Label htmlFor={`${id}-signed`}>Requests must be signed</Label>
          </div>
          <p id={`${id}-signed-hint`} className="text-xs leading-5 text-muted-foreground">
            {trigger
              ? "A request is then accepted only with a signature that is made with the signing secret of this webhook. The address and the secret stay as they are."
              : "A request is then accepted only with a signature that is made with a secret. You get the secret next, together with the address."}
          </p>
          {signed ? null : (
            <Notice tone="warning">
              <p>Without a signature, anyone who learns the address can start a run.</p>
            </Notice>
          )}
        </div>
      ) : null}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" loading={pending}>
          {trigger ? "Save changes" : "Add trigger"}
        </Button>
      </DialogFooter>
    </form>
  );
}

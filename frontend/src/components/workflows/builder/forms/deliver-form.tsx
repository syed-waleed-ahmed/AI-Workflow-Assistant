"use client";

import { NativeSelect } from "@/components/ui/input";
import type { StepOf } from "@/lib/api/types";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { CONNECTION_KINDS } from "../connection-kinds";
import { ConnectionSelect } from "../connection-select";
import { SettingField } from "../field";
import { TextWithValues } from "../text-with-values";
import type { FormProps } from "./form-props";

type Config = StepOf<"deliver">["config"];
type Channel = Config["channel"];

/** Where a message can go. Each is a kind of connection, and is called what that kind is called. */
const CHANNELS: readonly Channel[] = ["slack", "webhook", "email"];

/** The same message on another channel. A connection belongs to one channel, so it is chosen again. */
function onChannel(config: Config, channel: Channel): Config {
  const kept = { connection_id: null, message: config.message };
  return channel === "email"
    ? { ...kept, channel, subject: config.channel === "email" ? config.subject : "" }
    : { ...kept, channel };
}

/** A step that sends a message to Slack, a webhook or an email address. */
export function DeliverForm({ step, onChange }: FormProps<"deliver">) {
  const { config } = step;
  return (
    <>
      <SettingField label="Send to">
        {(control) => (
          <NativeSelect
            {...control}
            value={config.channel}
            onChange={(event) => onChange(onChannel(config, event.target.value as Channel))}
          >
            {CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {CONNECTION_KINDS[channel].label}
              </option>
            ))}
          </NativeSelect>
        )}
      </SettingField>
      <ConnectionSelect
        kind={config.channel}
        value={config.connection_id}
        onChange={(connection_id) => onChange({ ...config, connection_id })}
      />
      {config.channel === "email" ? (
        <TextWithValues
          oneLine
          label="Subject"
          place="config.subject"
          hint="Empty: the name of this step."
          maxLength={MAX_LENGTH.subject}
          value={config.subject}
          onChange={(subject) => onChange({ ...config, subject }, "config.subject")}
        />
      ) : null}
      <TextWithValues
        label="Message"
        place="config.message"
        hint="A test shows this message with its values filled in and sends nothing."
        maxLength={MAX_LENGTH.message}
        value={config.message}
        onChange={(message) => onChange({ ...config, message }, "config.message")}
      />
    </>
  );
}

"use client";

import { MAX_LENGTH } from "@/lib/workflows/limits";
import { TextWithValues } from "../text-with-values";
import type { FormProps } from "./form-props";

/** A step that waits until a person approves or rejects. */
export function ApprovalForm({ step, onChange }: FormProps<"approval">) {
  return (
    <TextWithValues
      label="Message"
      place="config.message"
      hint="What you are asked when the run gets here. The run waits until you approve or reject, and nothing after this step runs before that."
      maxLength={MAX_LENGTH.message}
      value={step.config.message}
      onChange={(message) => onChange({ ...step.config, message }, "config.message")}
    />
  );
}

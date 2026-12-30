"use client";

import { Check, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { StepRun } from "@/lib/api/types";

interface DeliveryQuestionProps {
  step: StepRun;
  /** False while other steps of the run still go on: the API takes no answer until then. */
  answerable: boolean;
  confirming: boolean;
  disabled: boolean;
  onArrived: () => void;
  onSendAgain: () => void;
}

/**
 * A message of which nobody knows whether it arrived. Only a person can find out, so there is no
 * plain retry: either it did arrive, or it is sent again on purpose.
 */
export function DeliveryQuestion({
  step,
  answerable,
  confirming,
  disabled,
  onArrived,
  onSendAgain,
}: DeliveryQuestionProps) {
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="space-y-1">
        <h2 className="text-sm leading-6 font-semibold wrap-break-word">
          Did the message of “{step.name}” arrive?
        </h2>
        <p className="max-w-2xl text-sm leading-6 wrap-break-word">
          It was on its way to <span className="font-medium">{step.delivery?.target}</span> when the
          connection ended. It may have arrived or not. Look there first, then say how to go on. A
          message that is sent twice cannot be taken back.
        </p>
      </div>
      {answerable ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            aria-label={`It arrived, go on: ${step.name}`}
            loading={confirming}
            disabled={disabled}
            onClick={onArrived}
          >
            {confirming ? null : <Check aria-hidden="true" />}
            It arrived, go on
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Send it again: ${step.name}`}
            disabled={disabled}
            onClick={onSendAgain}
          >
            <Send aria-hidden="true" />
            Send it again
          </Button>
        </div>
      ) : (
        <p className="text-sm leading-6 text-muted-foreground">
          You can answer as soon as the other steps of this run have ended.
        </p>
      )}
    </div>
  );
}

"use client";

import { Ban, Check } from "lucide-react";
import { useId, useState, type MouseEvent } from "react";
import { Field, fieldDescribedBy } from "@/components/common/form-field";
import { InlineError } from "@/components/common/states";
import { MessageText } from "@/components/runs/message-text";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { ApiError, errorMessage, isMissing } from "@/lib/api/client";
import type { Run } from "@/lib/api/types";
import { useDecide } from "@/lib/query/workflow-hooks";

export type Decision = "approve" | "reject";

/** The API keeps this many characters of a comment. */
const MAX_COMMENT_LENGTH = 1000;
/** What the two answers lead to. */
export const CONSEQUENCES =
  "Approve, and the run goes on. Reject, and nothing after the step runs.";

interface ApprovalAnswerProps {
  approval: { id: string; run_id: string; name: string; message: string };
  hint?: string;
  onAnswered: (decision: Decision, run: Run) => void;
  /** The approval waits no longer: it was answered elsewhere, or its run has ended. */
  onGone: (message: string) => void;
}

/** What an approval asks, and the answer to it. */
export function ApprovalAnswer({ approval, hint, onAnswered, onGone }: ApprovalAnswerProps) {
  const id = useId();
  const decide = useDecide();
  const [comment, setComment] = useState("");

  const answer = async (decision: Decision) => {
    let run: Run;
    try {
      run = await decide.mutateAsync({
        id: approval.id,
        runId: approval.run_id,
        decision,
        comment: comment.trim(),
      });
    } catch (error) {
      const gone = error instanceof ApiError && error.code === "already_decided";
      if (gone || isMissing(error)) onGone(errorMessage(error));
      return;
    }
    onAnswered(decision, run);
  };
  const pending = decide.isPending ? decide.variables.decision : null;
  /** In a list, the second half of a double click would answer the approval that has moved up. */
  const click = (decision: Decision) => (event: MouseEvent) => {
    if (event.detail < 2) void answer(decision);
  };

  return (
    <div className="space-y-3">
      <MessageText text={approval.message} label={`Message of ${approval.name}`} />
      <Field id={id} label="Comment (optional)" hint={hint}>
        <Textarea
          id={id}
          rows={2}
          className="min-h-16"
          maxLength={MAX_COMMENT_LENGTH}
          value={comment}
          disabled={decide.isPending}
          aria-describedby={fieldDescribedBy(id, undefined, hint)}
          onChange={(event) => setComment(event.target.value)}
        />
      </Field>
      {decide.isError ? (
        <InlineError>
          {errorMessage(decide.error, "Your answer could not be saved. Please try again.")}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          aria-label={`Approve: ${approval.name}`}
          loading={pending === "approve"}
          disabled={pending !== null}
          onClick={click("approve")}
        >
          {pending === "approve" ? null : <Check aria-hidden="true" />}
          Approve
        </Button>
        <Button
          size="sm"
          variant="destructive-outline"
          aria-label={`Reject: ${approval.name}`}
          loading={pending === "reject"}
          disabled={pending !== null}
          onClick={click("reject")}
        >
          {pending === "reject" ? null : <Ban aria-hidden="true" />}
          Reject
        </Button>
      </div>
    </div>
  );
}

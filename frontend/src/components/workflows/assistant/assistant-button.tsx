"use client";

import { MessagesSquare } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { InlineError } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type {
  AssistantConversation,
  AssistantMessage,
  WorkflowDefinition,
  WorkflowStep,
} from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import {
  isWaiting,
  useAskAssistant,
  useAssistantConversation,
  useClearAssistant,
  useDecideOnProposal,
  useRemoveAssistantMessage,
} from "@/lib/query/assistant-hooks";
import { useVisitState } from "@/lib/use-visit-state";
import { inOrder } from "@/lib/workflows/graph";
import { changesOf, type ProposedChange } from "@/lib/workflows/proposal";
import { STEP_INFO, stepsOf } from "@/lib/workflows/steps";

const MIN_REQUEST_LENGTH = 3;
const MAX_REQUEST_LENGTH = 1000;
/** Requests to start from. Choosing one writes it into the field; it is not sent. */
const EXAMPLES = [
  "Add a calculation of the total per month.",
  "Stop the run when the data has no rows.",
  "Ask me for approval before a message is sent.",
];
const CHANGE_WORD: Record<ProposedChange["kind"], string> = {
  new: "New",
  changed: "Changed",
  removed: "Removed",
};

interface AssistantProps {
  workflowId: string;
  /** The draft on this page, saved or not. It is what the assistant is asked about. */
  definition: WorkflowDefinition;
  /** Puts the steps of a proposal into the draft. The page takes that back with Undo. */
  onTake: (definition: WorkflowDefinition) => void;
}

interface PanelProps extends AssistantProps {
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

function Sentences({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs leading-5 font-medium">{title}</h4>
      <ul className="list-disc space-y-1 pl-5 text-sm leading-5 text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="wrap-break-word">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ProposalProps {
  message: AssistantMessage;
  proposal: WorkflowDefinition;
  draft: readonly WorkflowStep[];
  onTake: () => void;
  onDismiss: () => void;
}

/** What the assistant proposes, as the difference to the draft of this moment. */
function Proposal({ message, proposal, draft, onTake, onDismiss }: ProposalProps) {
  const id = useId();
  if (message.decision !== null) {
    return (
      <p className="text-xs leading-5 text-muted-foreground">
        {message.decision === "accepted"
          ? "You took this proposal."
          : "You dismissed this proposal."}
      </p>
    );
  }
  const changes = changesOf(inOrder(stepsOf(proposal)), draft);
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-md border border-border p-3"
    >
      <h3 id={`${id}-title`} className="text-sm leading-5 font-medium">
        Proposal
      </h3>
      {changes.length === 0 ? (
        <p className="text-sm leading-5 text-muted-foreground">
          The draft has these steps already.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {changes.map(({ kind, step, parts }) => (
            <li
              key={step.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-sm leading-6"
            >
              <span className="min-w-0 flex-1 wrap-break-word">
                <span className="font-medium">{step.name}</span>{" "}
                <span className="text-muted-foreground">
                  · {STEP_INFO[step.type].label}
                  {parts.length > 0 ? `: ${parts.join(", ")}` : ""}
                </span>
              </span>
              <Badge tone="outline">{CHANGE_WORD[kind]}</Badge>
            </li>
          ))}
        </ul>
      )}
      <Sentences title="Still wrong in the proposal" items={message.problems} />
      <Sentences title="Left for you to choose" items={message.for_person} />
      {changes.length > 0 ? (
        <p className="text-xs leading-5 text-muted-foreground">
          Taking it replaces the steps of the draft with the steps of the proposal. Undo takes that
          back.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {changes.length > 0 ? (
          <Button size="sm" onClick={onTake}>
            Take the proposal
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </section>
  );
}

interface ExchangeProps {
  message: AssistantMessage;
  draft: readonly WorkflowStep[];
  onTake: (message: AssistantMessage) => void;
  onDismiss: (message: AssistantMessage) => void;
  onRemove: (message: AssistantMessage) => void;
}

/** One request with what became of it. */
function Exchange({ message, draft, onTake, onDismiss, onRemove }: ExchangeProps) {
  return (
    <li className="flex flex-col gap-2">
      <p className="max-w-[85%] self-end rounded-md bg-muted px-3 py-2 text-sm leading-6 wrap-break-word">
        <span className="sr-only">You asked: </span>
        {message.request}
      </p>
      {/* The keys keep "Stop" from becoming "Remove this request" under a finger that is about to press it. */}
      {isWaiting(message) ? (
        <div key="waiting" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 text-sm leading-5 text-muted-foreground">
            {message.status === "queued"
              ? "Waiting for its turn. An analysis or a step that is running comes first."
              : "The assistant reads the draft and tries its steps on your data. This can take a minute."}
          </p>
          <Button variant="outline" size="sm" onClick={() => onRemove(message)}>
            Stop
          </Button>
        </div>
      ) : message.status === "failed" ? (
        <div key="failed" className="flex flex-col items-start gap-1">
          <InlineError>{message.error ?? "The assistant could not answer."}</InlineError>
          <Button variant="link" size="sm" onClick={() => onRemove(message)}>
            Remove this request
          </Button>
        </div>
      ) : (
        <>
          <p className="text-sm leading-6 wrap-break-word">
            <span className="sr-only">The assistant answered: </span>
            {message.answer}
          </p>
          {message.proposal ? (
            <Proposal
              message={message}
              proposal={message.proposal}
              draft={draft}
              onTake={() => onTake(message)}
              onDismiss={() => onDismiss(message)}
            />
          ) : null}
        </>
      )}
    </li>
  );
}

/** Why no request can be sent now, in a sentence. Null: one can. */
function blockedBecause(talk: AssistantConversation | undefined): string | null {
  if (!talk) return null;
  if (talk.items.some(isWaiting)) return "The assistant answers one request at a time.";
  if (talk.requests_today >= talk.daily_limit) {
    return `You have used all ${talk.daily_limit} requests of the last 24 hours.`;
  }
  if (talk.available_at) {
    return `The AI model's daily allowance for this site is used up. A request is possible again from ${formatDateTime(talk.available_at)}.`;
  }
  return null;
}

/**
 * The conversation with the assistant about one workflow. A request is about the draft as the
 * page has it. An answer can hold a proposal, and nothing changes until the person takes it.
 */
function AssistantPanel({ workflowId, definition, onTake, onClose, onCloseAutoFocus }: PanelProps) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const talk = useAssistantConversation(workflowId, true);
  const ask = useAskAssistant(workflowId);
  const decide = useDecideOnProposal(workflowId);
  const remove = useRemoveAssistantMessage(workflowId);
  const clear = useClearAssistant(workflowId);

  const items = talk.data?.items ?? [];
  const draft = stepsOf(definition);
  const blocked = blockedBecause(talk.data);
  const request = text.trim();
  const left = talk.data ? Math.max(0, talk.data.daily_limit - talk.data.requests_today) : null;
  const failure = [ask, decide, remove, clear].find((mutation) => mutation.isError);

  // The newest request is what the person wants to see, also when its answer arrives.
  const newest = items.at(-1);
  const newestState = newest ? `${newest.id} ${newest.status}` : "";
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [newestState]);

  const send = () => {
    if (request.length < MIN_REQUEST_LENGTH || blocked !== null || ask.isPending) return;
    ask.mutate({ request, definition }, { onSuccess: () => setText("") });
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        className="top-0 right-0 left-auto h-dvh max-h-dvh w-full max-w-md translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none border-y-0 border-r-0 p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="border-b border-border p-5 pr-12">
          <DialogTitle>Assistant</DialogTitle>
          <DialogDescription>
            Say what this workflow should do, or ask about its steps. The assistant answers with a
            proposal for the draft. Nothing changes until you take it.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
          {talk.isPending ? (
            <div role="status" aria-label="Loading the conversation" className="space-y-2">
              <Skeleton className="h-9 w-2/3 self-end" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : talk.isError ? (
            <InlineError>
              {errorMessage(talk.error, "The conversation could not be loaded.")}{" "}
              <Button variant="link" size="sm" onClick={() => void talk.refetch()}>
                Try again
              </Button>
            </InlineError>
          ) : items.length === 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm leading-6 text-muted-foreground">
                It can add, change and remove steps. An address, a query, a connection and a set-up
                stay yours to choose: it never writes them.
              </p>
              <p className="text-sm leading-5 font-medium">For example</p>
              <ul className="flex flex-col items-start gap-1">
                {EXAMPLES.map((example) => (
                  <li key={example}>
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto py-1 text-left whitespace-normal"
                      onClick={() => {
                        setText(example);
                        field.current?.focus();
                      }}
                    >
                      {example}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {/* A log: what is added to it is read out, what is there when it opens is not. */}
          <div role="log" aria-label="Conversation with the assistant">
            <ol className="flex flex-col gap-5">
              {items.map((message) => (
                <Exchange
                  key={message.id}
                  message={message}
                  draft={draft}
                  onTake={(taken) => {
                    if (!taken.proposal) return;
                    onTake(taken.proposal);
                    decide.mutate({ messageId: taken.id, decision: "accepted" });
                    onClose();
                  }}
                  onDismiss={(dismissed) =>
                    decide.mutate({ messageId: dismissed.id, decision: "rejected" })
                  }
                  onRemove={(removed) => remove.mutate(removed.id)}
                />
              ))}
            </ol>
          </div>
          {items.some((message) => !isWaiting(message)) ? (
            <Button
              variant="link"
              size="sm"
              className="self-start"
              loading={clear.isPending}
              onClick={() => clear.mutate()}
            >
              Clear the conversation
            </Button>
          ) : null}
          <div ref={end} />
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-2 border-t border-border p-5">
          {failure ? <InlineError>{errorMessage(failure.error)}</InlineError> : null}
          <Label htmlFor={`${id}-request`}>Your request</Label>
          <Textarea
            ref={field}
            id={`${id}-request`}
            value={text}
            rows={3}
            maxLength={MAX_REQUEST_LENGTH}
            aria-describedby={`${id}-hint ${id}-sent`}
            onChange={(event) => {
              setText(event.target.value);
              if (ask.isError) ask.reset();
            }}
            onKeyDown={onKeyDown}
          />
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p id={`${id}-hint`} className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
              {blocked ??
                (left === null
                  ? ""
                  : `${left} of ${talk.data?.daily_limit} requests left in 24 hours.`)}
            </p>
            <Button
              type="submit"
              size="sm"
              loading={ask.isPending}
              disabled={blocked !== null || request.length < MIN_REQUEST_LENGTH}
            >
              Ask
            </Button>
          </div>
          <p id={`${id}-sent`} className="text-xs leading-5 text-muted-foreground">
            Sent to the AI model: your request and the three before it with their answers, the steps
            of the draft without addresses, queries and connections, the names of your saved tables
            and of their columns, and what trying the steps on those tables found. Rows of your data
            are not sent.
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Opens the assistant of the builder. */
export function AssistantButton(props: AssistantProps) {
  const [open, setOpen] = useVisitState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <MessagesSquare aria-hidden="true" />
        Assistant
      </Button>
      {open ? (
        <AssistantPanel
          {...props}
          onClose={() => setOpen(false)}
          // The dialog takes the focus before it can note what had it, so it is named here.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

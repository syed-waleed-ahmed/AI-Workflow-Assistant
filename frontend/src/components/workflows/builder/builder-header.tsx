"use client";

import { FlaskConical, Play, Redo2, Undo2, Upload } from "lucide-react";
import { useId, type ReactNode } from "react";
import { BackLink } from "@/components/common/links";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_WORKFLOW_NAME_LENGTH } from "@/lib/validation";
import type { Draft, SaveState as SaveStateValue } from "@/lib/workflows/draft-saver";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { NameInput } from "./field";
import { SaveState } from "./save-state";

/** What is on its way after a click on one of the actions. "step": a test up to one step. */
export type Busy = "test" | "publish" | "run" | "step" | null;

interface BuilderHeaderProps {
  draft: Draft;
  /** The version that runs use. Null: not published yet. */
  version: number | null;
  /** Whether the steps differ from that version, saved or not. */
  unpublished: boolean;
  /** Whether the workflow has no step yet, so that there is nothing to test or publish. */
  empty: boolean;
  saveState: SaveStateValue;
  canUndo: boolean;
  canRedo: boolean;
  busy: Busy;
  /** The button that opens the triggers of the workflow. It stands after "Run". */
  triggers?: ReactNode;
  /** The button that opens the assistant, on a server that has one. It stands last. */
  assistant?: ReactNode;
  /** The button that opens the published versions. It stands after what is said about them. */
  versions?: ReactNode;
  onName: (name: string) => void;
  onDescription: (description: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onTest: () => void;
  onPublish: () => void;
  onRun: () => void;
  onRetrySave: () => void;
  onResolve: () => void;
}

function versionSentence(version: number | null, unpublished: boolean): string {
  if (version === null) return "Not published yet. Only a published workflow can run.";
  return unpublished
    ? `Runs use version ${version}. The changes made since then are not published.`
    : `Runs use version ${version}. Nothing has changed since it was published.`;
}

/** Name and description of the workflow, whether it is saved, and what can be done with it. */
export function BuilderHeader({
  draft,
  version,
  unpublished,
  empty,
  saveState,
  canUndo,
  canRedo,
  busy,
  triggers,
  assistant,
  versions,
  onName,
  onDescription,
  onUndo,
  onRedo,
  onTest,
  onPublish,
  onRun,
  onRetrySave,
  onResolve,
}: BuilderHeaderProps) {
  const id = useId();
  /** Whether an action has to wait because another one is on its way. */
  const waits = (own: Busy) => (busy !== null && busy !== own) || undefined;
  return (
    <header className="flex flex-col gap-3">
      <BackLink href="/app/workflows">Workflows</BackLink>
      <h1 className="sr-only">{draft.name}</h1>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-2 lg:max-w-2xl">
          <Label htmlFor={`${id}-name`} className="sr-only">
            Name of the workflow
          </Label>
          <NameInput
            id={`${id}-name`}
            autoComplete="off"
            maxLength={MAX_WORKFLOW_NAME_LENGTH}
            className="h-10 text-lg font-semibold tracking-tight"
            value={draft.name}
            onChange={onName}
            emptied={(hint) => (
              <p id={hint} className="text-xs leading-5 text-muted-foreground">
                A workflow needs a name. Until you type one, it stays “{draft.name}”.
              </p>
            )}
          />
          <Label htmlFor={`${id}-description`} className="sr-only">
            Description
          </Label>
          <Textarea
            id={`${id}-description`}
            rows={2}
            maxLength={MAX_LENGTH.description}
            placeholder="What this workflow is for (optional)"
            className="field-sizing-content max-h-40 min-h-0"
            value={draft.description}
            onChange={(event) => onDescription(event.target.value)}
          />
        </div>
        {/* The buttons stay in reach of the keyboard when they have nothing to do, and while
            another action is on its way: a button that is switched off while it has the focus
            would drop the focus. */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            aria-disabled={!canUndo || undefined}
            onClick={onUndo}
          >
            <Undo2 aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
            aria-disabled={!canRedo || undefined}
            onClick={onRedo}
          >
            <Redo2 aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-describedby={`${id}-test`}
            aria-disabled={waits("test")}
            loading={busy === "test"}
            disabled={empty}
            onClick={onTest}
          >
            {busy === "test" ? null : <FlaskConical aria-hidden="true" />}
            Test
          </Button>
          <Button
            size="sm"
            aria-describedby={`${id}-version`}
            aria-disabled={!unpublished || waits("publish")}
            loading={busy === "publish"}
            disabled={empty}
            onClick={onPublish}
          >
            {busy === "publish" ? null : <Upload aria-hidden="true" />}
            Publish
          </Button>
          {version === null ? null : (
            <Button
              variant="outline"
              size="sm"
              aria-describedby={`${id}-version`}
              aria-disabled={waits("run")}
              loading={busy === "run"}
              onClick={onRun}
            >
              {busy === "run" ? null : <Play aria-hidden="true" />}
              Run
            </Button>
          )}
          {triggers}
          {assistant}
        </div>
      </div>
      <div className="space-y-1 text-sm leading-6 text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {version === null ? (
            <Badge tone="outline">Draft</Badge>
          ) : (
            <Badge tone="neutral">Version {version}</Badge>
          )}
          <p id={`${id}-version`} className="min-w-0 wrap-break-word">
            {versionSentence(version, unpublished)}
          </p>
          {versions}
          <SaveState state={saveState} onRetry={onRetrySave} onResolve={onResolve} />
        </div>
        <p id={`${id}-test`} className="text-xs leading-5">
          A test runs this draft with real data and sends nothing.
        </p>
      </div>
    </header>
  );
}

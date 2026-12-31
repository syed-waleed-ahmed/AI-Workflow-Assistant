"use client";

import { List, Waypoints } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PageContainer } from "@/components/common/page-header";
import { AssistantButton } from "@/components/workflows/assistant/assistant-button";
import { TriggersButton } from "@/components/workflows/triggers/triggers-button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import type { StepNeed, StepOutput, Workflow, WorkflowStep } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { useAssistantEnabled } from "@/lib/query/assistant-hooks";
import { useLastOutputs, useSourceColumns } from "@/lib/query/builder-hooks";
import { useMediaQuery } from "@/lib/use-media-query";
import { useStoredChoice } from "@/lib/use-stored-choice";
import { cn } from "@/lib/utils";
import { useVisitState } from "@/lib/use-visit-state";
import type { SourceColumns } from "@/lib/workflows/columns";
import { stepsIn, withStep, withSteps } from "@/lib/workflows/editing";
import { connect, disconnect, inOrder, insertAfter, removeStep } from "@/lib/workflows/graph";
import { countProblems, listProblems, type Listed } from "@/lib/workflows/problems";
import { changesOf } from "@/lib/workflows/proposal";
import { newStep, stepsOf } from "@/lib/workflows/steps";
import { usersOf } from "@/lib/workflows/values";
import { BuilderHeader, type Busy } from "./builder-header";
import { ConflictDialog } from "./conflict-dialog";
import { focusOn, type FocusTarget } from "./focus";
import { AddButtons, FirstStep, Outline, type AddStep } from "./outline";
import { ProblemList } from "./problem-list";
import type { StepScope } from "./scope";
import { StepSettings } from "./step-settings";
import { useBuilderActions, type Action } from "./use-builder-actions";
import { useDraft, type DraftEditor } from "./use-draft";
import { useLeaveGuard } from "./use-leave-guard";
import { useUndoKeys } from "./use-undo-keys";
import { VersionsButton } from "./versions-button";

/** From this width on, the settings of a step stand beside the list of steps. */
const BESIDE = "(min-width: 768px)";
const VIEWS = ["list", "canvas"] as const;
type View = (typeof VIEWS)[number];

/** Drawn in the browser only, and loaded when someone asks for it: most visits never do. */
const WorkflowCanvas = dynamic(
  () =>
    import("@/components/workflows/canvas/workflow-canvas").then((module) => module.WorkflowCanvas),
  { ssr: false, loading: () => <Skeleton className="h-full w-full" /> },
);

/** The two ways to see the steps. Both show the same workflow and change it. */
function ViewSwitch({ view, onChange }: { view: View; onChange: (next: View) => void }) {
  const choices = [
    { value: "list", label: "List", icon: List },
    { value: "canvas", label: "Canvas", icon: Waypoints },
  ] as const;
  return (
    <div
      role="group"
      aria-label="How the steps are shown"
      className="inline-flex self-end overflow-hidden rounded-md border border-border"
    >
      {choices.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          onClick={() => onChange(value)}
          className={cn(
            "flex h-8 items-center gap-1.5 px-3 text-sm font-medium transition-colors focus-visible:-outline-offset-2",
            view === value
              ? "bg-accent-soft text-accent-text"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  );
}
/** How long a place that is not there yet may take to appear and still get the focus. */
const FOCUS_WAIT_MS = 5000;
const NO_CONFLICT = { seen: false, open: false };

/**
 * The workflow as the API returned it last. A read that was on its way during a save can end
 * after it and bring the state before: that one is passed over.
 */
function useNewest(read: Workflow): Workflow {
  const [newest, setNewest] = useState(read);
  if (read !== newest && read.revision >= newest.revision) setNewest(read);
  return read.revision >= newest.revision ? read : newest;
}

const quoted = (steps: readonly WorkflowStep[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(steps.map((step) => `“${step.name}”`));

function busyOf(action: Action | null): Busy {
  if (!action) return null;
  return action.kind === "test" && action.until !== null ? "step" : action.kind;
}

interface ShownStepProps {
  step: WorkflowStep;
  steps: readonly WorkflowStep[];
  problems: readonly Listed[];
  outputs: ReadonlyMap<string, StepOutput>;
  sources: SourceColumns;
  beside: boolean;
  edit: DraftEditor["edit"];
  testing: boolean;
  waiting: boolean;
  onTest: (id: string) => void;
  onRemove: (id: string) => void;
}

/** The settings of the step that is shown. What is typed in one field of it is one change. */
function ShownStep({ step, edit, onTest, onRemove, ...rest }: ShownStepProps) {
  const id = step.id;
  const change = useCallback<StepScope["change"]>(
    (update, field) =>
      edit((draft) => withStep(draft, id, update), field === undefined ? null : `${id}.${field}`),
    [edit, id],
  );
  return (
    <StepSettings
      {...rest}
      step={step}
      onChange={change}
      onTest={() => onTest(id)}
      onRemove={() => onRemove(id)}
    />
  );
}

/** The page on which a workflow is built: its steps in order, and the settings of one of them. */
export function Builder({ workflow: read }: { workflow: Workflow }) {
  const workflow = useNewest(read);
  const editor = useDraft(workflow);
  const { draft, saver, saveState, edit, select } = editor;
  const beside = useMediaQuery(BESIDE);
  const hasAssistant = useAssistantEnabled();
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useStoredChoice<View>("awa.builder.view", VIEWS, "list");
  // On a narrow screen the list is the only view: a canvas needs room, and a pointer.
  const canvas = beside && view === "canvas";

  const { definition } = draft;
  const steps = useMemo(() => stepsOf(definition), [definition]);
  const ordered = useMemo(() => inOrder(steps), [steps]);
  const problems = useMemo(() => listProblems(workflow.problems), [workflow.problems]);
  const counts = useMemo(() => countProblems(problems), [problems]);
  const outputs = useLastOutputs(workflow.id, steps);
  const sources = useSourceColumns(steps, outputs);

  // What a trigger for a new dataset most likely waits for: a name that a step asks for.
  const datasetNames = useMemo(() => {
    const names = steps.flatMap((step) =>
      step.type === "get_data" && step.config.source === "newest_dataset" ? [step.config.name] : [],
    );
    return [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  }, [steps]);

  const chosen = steps.find((step) => step.id === editor.selected) ?? null;
  // Beside the list there is room for the settings of a step at all times, so the first is shown.
  const shown = chosen ?? (beside ? (ordered[0] ?? null) : null);

  /* ------------------------------------------------------------------------------ focus */

  const wanted = useRef<{ target: FocusTarget; until: number } | null>(null);
  const want = useCallback((target: FocusTarget) => {
    wanted.current = { target, until: Date.now() + FOCUS_WAIT_MS };
  }, []);
  // After every change of the page: what was asked for gets the focus as soon as it is there.
  useEffect(() => {
    const request = wanted.current;
    if (!request) return;
    if (focusOn(root.current, request.target) || Date.now() > request.until) wanted.current = null;
  });

  /** Where the settings of a step are: beside the list under their heading, or in its row. */
  const placeOf = (id: string): FocusTarget => (beside ? { at: "settings" } : { at: "step", id });

  const show = (id: string) => {
    select(id);
    want(placeOf(id));
  };

  /* ------------------------------------------------------------------------------ steps */

  const added = useRef<string | null>(null);
  const add: AddStep = (type, after, branch) => {
    const step = newStep(type, steps, after, branch);
    added.current = step.id;
    edit(
      (current) => withSteps(current, insertAfter(stepsIn(current), step, after)),
      null,
      step.id,
    );
  };

  const follow = useCallback(
    (target: string, need: StepNeed) =>
      edit((current) => withSteps(current, connect(stepsIn(current), target, need))),
    [edit],
  );
  const unfollow = useCallback(
    (target: string, source: string) =>
      edit((current) => withSteps(current, disconnect(stepsIn(current), target, source))),
    [edit],
  );
  const problemBadge = useCallback(
    (step: WorkflowStep) => {
      const count = counts.get(step.id);
      if (count?.errors) return <Badge tone="danger">{pluralize(count.errors, "problem")}</Badge>;
      if (count?.warnings) {
        return <Badge tone="warning">{pluralize(count.warnings, "warning")}</Badge>;
      }
      return null;
    },
    [counts],
  );

  const [removing, setRemoving] = useVisitState<string | null>(null);
  const afterRemoval = useRef<FocusTarget | null>(null);
  const toRemove = steps.find((step) => step.id === removing);
  const users = toRemove ? usersOf(steps, toRemove.id) : [];

  /** Removes a step and says where the focus belongs then: on the step that took its place. */
  const remove = (id: string): FocusTarget => {
    const place = ordered.findIndex((step) => step.id === id);
    const next = ordered[place + 1] ?? ordered[place - 1];
    edit(
      (current) => withSteps(current, removeStep(stepsIn(current), id)),
      null,
      beside ? (next?.id ?? null) : null,
    );
    return next ? placeOf(next.id) : { at: "begin" };
  };

  /* ---------------------------------------------------------------------------- actions */

  const [problemsOpen, setProblemsOpen] = useState(false);
  const [conflict, setConflict] = useVisitState(NO_CONFLICT);
  const inConflict = saveState.kind === "conflict";
  // Said once when it happens, and again when the person comes back to the page.
  if (inConflict !== conflict.seen) setConflict({ seen: inConflict, open: inConflict });

  const actions = useBuilderActions({
    workflowId: workflow.id,
    saver,
    onProblems: () => {
      setProblemsOpen(true);
      want({ at: "problems" });
    },
    onConflict: () => setConflict({ seen: true, open: true }),
  });
  const { action } = actions;
  const guard = useLeaveGuard(saver, draft.name, `/app/workflows/${workflow.id}`);
  useUndoKeys(editor.undo, editor.redo);

  const unpublished = workflow.has_unpublished_changes || editor.unsavedSteps;

  const settings = (step: WorkflowStep) => {
    const testing = action?.kind === "test" && action.until === step.id;
    return (
      <ShownStep
        key={step.id}
        step={step}
        steps={steps}
        problems={problems}
        outputs={outputs}
        sources={sources}
        beside={beside}
        edit={edit}
        testing={testing}
        waiting={action !== null && !testing}
        onTest={(id) => void actions.test(id)}
        onRemove={(id) => {
          if (usersOf(steps, id).length > 0) setRemoving(id);
          else want(remove(id));
        }}
      />
    );
  };

  return (
    <PageContainer>
      <div ref={root} className="flex min-w-0 flex-col gap-6">
        <BuilderHeader
          draft={draft}
          version={workflow.published_version}
          unpublished={unpublished}
          empty={steps.length === 0}
          saveState={saveState}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          busy={busyOf(action)}
          triggers={
            <TriggersButton
              workflowId={workflow.id}
              published={workflow.published_version !== null}
              datasetNames={datasetNames}
            />
          }
          versions={
            workflow.published_version === null ? null : (
              <VersionsButton
                workflowId={workflow.id}
                published={workflow.published_version}
                draft={steps}
                onRestore={(definition, number) => {
                  edit(
                    (current) => ({ ...current, definition }),
                    null,
                    inOrder(stepsOf(definition))[0]?.id ?? null,
                  );
                  toast.message(`The draft has the steps of version ${number} now.`, {
                    description: "Undo brings back the steps it had before.",
                  });
                }}
              />
            )
          }
          assistant={
            hasAssistant ? (
              <AssistantButton
                workflowId={workflow.id}
                definition={definition}
                onTake={(proposal) => {
                  const proposed = inOrder(stepsOf(proposal));
                  // Shown afterwards: the first step that the proposal adds or changes.
                  const first = changesOf(proposed, steps).find(({ kind }) => kind !== "removed");
                  edit(
                    (current) => ({ ...current, definition: proposal }),
                    null,
                    first?.step.id ?? proposed[0]?.id ?? null,
                  );
                  toast.message("The draft has the steps of the proposal now.", {
                    description: "Undo brings back the steps it had before.",
                  });
                }}
              />
            ) : null
          }
          onName={(name) => edit((current) => ({ ...current, name }), "name")}
          onDescription={(description) =>
            edit((current) => ({ ...current, description }), "description")
          }
          onUndo={editor.undo}
          onRedo={editor.redo}
          onTest={() => void actions.test(null)}
          onPublish={() => void actions.publish()}
          onRun={() => void actions.run(unpublished)}
          onRetrySave={() => void saver.flush().catch(() => undefined)}
          onResolve={() => setConflict({ seen: true, open: true })}
        />

        {steps.length === 0 ? (
          <FirstStep
            onAdd={(type) => {
              add(type, undefined);
              if (added.current) want(placeOf(added.current));
            }}
          />
        ) : (
          <>
            <ProblemList
              problems={problems}
              steps={ordered}
              open={problemsOpen}
              onOpenChange={setProblemsOpen}
              onShow={show}
            />
            {beside ? <ViewSwitch view={view} onChange={setView} /> : null}
            {canvas ? (
              <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)] xl:items-start">
                <div className="flex min-w-0 flex-col gap-2 xl:sticky xl:top-18">
                  <div className="h-104 xl:h-[calc(100dvh-9rem)]">
                    <WorkflowCanvas
                      label={`Steps of ${draft.name}`}
                      steps={steps}
                      selected={shown?.id ?? null}
                      onSelect={select}
                      badge={problemBadge}
                      onConnect={follow}
                      onDisconnect={unfollow}
                    >
                      {shown ? (
                        <div className="flex max-w-80 items-center gap-1 rounded-md border border-border bg-card py-0.5 pr-1 pl-2.5 text-xs text-muted-foreground">
                          <span className="truncate">Add a step after “{shown.name}”</span>
                          <AddButtons
                            step={shown}
                            onAdd={add}
                            onAdded={() => {
                              if (added.current) focusOn(root.current, placeOf(added.current));
                            }}
                          />
                        </div>
                      ) : null}
                    </WorkflowCanvas>
                  </div>
                  <p className="text-xs leading-5 text-muted-foreground">
                    A line means “runs after”. Drag from the dot under a step to another step to
                    draw one, and choose a line to remove it. The places are set by themselves.
                  </p>
                </div>
                {shown ? (
                  <section
                    aria-label="Settings of the step"
                    className="min-w-0 rounded-lg border border-border bg-card p-5"
                  >
                    {settings(shown)}
                  </section>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-6 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] md:items-start">
                <div className="min-w-0 md:sticky md:top-18 md:max-h-[calc(100dvh-5.5rem)] md:overflow-y-auto">
                  <Outline
                    steps={steps}
                    ordered={ordered}
                    selected={shown?.id ?? null}
                    beside={beside}
                    counts={counts}
                    onSelect={(id) => {
                      if (beside) show(id);
                      // In the list itself, a second press closes the settings again.
                      else select(editor.selected === id ? null : id);
                    }}
                    onAdd={add}
                    onAdded={() => {
                      if (added.current) focusOn(root.current, placeOf(added.current));
                    }}
                    settings={settings}
                  />
                </div>
                {beside && shown ? (
                  <section
                    aria-label="Settings of the step"
                    className="min-w-0 rounded-lg border border-border bg-card p-5"
                  >
                    {settings(shown)}
                  </section>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        open={toRemove !== undefined}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={toRemove ? `Remove “${toRemove.name}”?` : ""}
        description={
          <p>
            {quoted(users)} {users.length === 1 ? "uses" : "use"} the data or the values of this
            step. Without it, {users.length === 1 ? "that step says" : "those steps say"} what is
            missing. Undo brings the step back.
          </p>
        }
        confirmLabel="Remove the step"
        onConfirm={() => {
          if (toRemove) afterRemoval.current = remove(toRemove.id);
          setRemoving(null);
        }}
        onCloseAutoFocus={(event) => {
          const target = afterRemoval.current;
          afterRemoval.current = null;
          if (!target) return;
          // What opened the dialog is gone with the step.
          event.preventDefault();
          focusOn(root.current, target);
        }}
      />
      <ConfirmDialog
        open={guard.blocked !== null}
        onOpenChange={(open) => (open ? undefined : guard.stay())}
        title="Leave without saving?"
        description={
          <div className="space-y-2">
            <p>The last changes to this workflow are not saved.</p>
            <p>{guard.blocked?.reason}</p>
            <p>If you leave now, they can be lost.</p>
          </div>
        }
        confirmLabel="Leave without saving"
        onConfirm={guard.leave}
      />
      <ConflictDialog
        open={conflict.open}
        onOpenChange={(open) => setConflict({ seen: inConflict, open })}
        onContinue={editor.continueFrom}
      />
    </PageContainer>
  );
}

"use client";

import { FlaskConical, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StepOutput, ToolForm, WorkflowStep } from "@/lib/api/types";
import { useWorkflowTools } from "@/lib/query/workflow-hooks";
import type { SourceColumns } from "@/lib/workflows/columns";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { problemsByPlace, TOP, type Listed } from "@/lib/workflows/problems";
import { STEP_INFO } from "@/lib/workflows/steps";
import { NameInput, ProblemLines, SettingField } from "./field";
import { AnalyseForm } from "./forms/analyse-form";
import { ApprovalForm } from "./forms/approval-form";
import { ComputeForm } from "./forms/compute-form";
import { ConditionForm } from "./forms/condition-form";
import { DeliverForm } from "./forms/deliver-form";
import { GetDataForm } from "./forms/get-data-form";
import { TransformForm } from "./forms/transform-form";
import { RunsAfter } from "./runs-after";
import { StepScopeProvider, type StepScope } from "./scope";

export interface StepSettingsProps {
  steps: readonly WorkflowStep[];
  step: WorkflowStep;
  /** All problems of the saved draft. */
  problems: readonly Listed[];
  outputs: ReadonlyMap<string, StepOutput>;
  sources: SourceColumns;
  /** Whether the settings stand beside the list of steps, with a heading of their own. */
  beside: boolean;
  onChange: StepScope["change"];
  /** Runs the draft up to this step. */
  onTest: () => void;
  testing: boolean;
  /** Whether something else is on its way, so that a test cannot start right now. */
  waiting?: boolean;
  onRemove: () => void;
}

/** The form of the step's kind. Each stores its settings as a whole. */
function KindForm({ step, onChange }: Pick<StepSettingsProps, "step" | "onChange">) {
  const store = (config: WorkflowStep["config"], field?: string) =>
    onChange(
      (current) =>
        current.type === step.type ? ({ ...current, config } as WorkflowStep) : current,
      field,
    );
  switch (step.type) {
    case "get_data":
      return <GetDataForm step={step} onChange={store} />;
    case "transform":
      return <TransformForm step={step} onChange={store} />;
    case "compute":
      return <ComputeForm step={step} onChange={store} />;
    case "analyse":
      return <AnalyseForm step={step} onChange={store} />;
    case "condition":
      return <ConditionForm step={step} onChange={store} />;
    case "approval":
      return <ApprovalForm step={step} onChange={store} />;
    case "deliver":
      return <DeliverForm step={step} onChange={store} />;
  }
}

function Settings({
  steps,
  step,
  problems,
  outputs,
  sources,
  beside,
  onChange,
  onTest,
  testing,
  waiting = false,
  onRemove,
  tool,
}: StepSettingsProps & { tool?: ToolForm }) {
  const placed = useMemo(() => problemsByPlace(problems, step, tool), [problems, step, tool]);
  const scope = useMemo<StepScope>(
    () => ({
      steps,
      step,
      change: onChange,
      problems: placed,
      outputs,
      sources,
      // Beside the list the settings begin with a heading of the second level, inside it of the third.
      heading: beside ? "h3" : "h4",
    }),
    [steps, step, onChange, placed, outputs, sources, beside],
  );
  const info = STEP_INFO[step.type];
  return (
    <StepScopeProvider value={scope}>
      <div className="@container space-y-5">
        <div className="space-y-1">
          {beside ? (
            <h2
              tabIndex={-1}
              data-settings-heading
              className="scroll-mt-20 rounded-sm text-base leading-6 font-semibold wrap-break-word"
            >
              {step.name}
            </h2>
          ) : (
            <h3 className="sr-only">Settings of {step.name}</h3>
          )}
          <p className="text-sm leading-6 text-muted-foreground">
            <span className="font-medium text-foreground">{info.label}.</span> {info.description}
          </p>
        </div>

        <ProblemLines problems={placed.get(TOP) ?? []} />

        <div className="grid gap-4 @xl:grid-cols-2">
          <SettingField label="Name">
            {(control) => (
              <NameInput
                {...control}
                autoComplete="off"
                maxLength={MAX_LENGTH.stepName}
                value={step.name}
                onChange={(name) => onChange((current) => ({ ...current, name }), "name")}
                emptied={(id) => (
                  <p id={id} className="text-xs leading-5 text-muted-foreground">
                    A step needs a name. Until you type one, it stays “{step.name}”.
                  </p>
                )}
              />
            )}
          </SettingField>
          <SettingField
            label="Id"
            hint="Other steps read the values of this step under this id. It does not change."
          >
            {(control) => (
              <Input
                {...control}
                readOnly
                value={step.id}
                className="bg-surface font-mono text-[13px]"
              />
            )}
          </SettingField>
        </div>

        <RunsAfter />

        <div className="space-y-4 border-t border-border pt-5">
          <KindForm step={step} onChange={onChange} />
        </div>

        <div className="space-y-2 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              loading={testing}
              aria-disabled={waiting || undefined}
              onClick={onTest}
            >
              {testing ? null : <FlaskConical aria-hidden="true" />}
              Test up to here
            </Button>
            <Button variant="destructive-outline" size="sm" onClick={onRemove}>
              <Trash2 aria-hidden="true" />
              Remove this step
            </Button>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            A test up to here runs this step and the steps before it with real data. Nothing is
            sent.
          </p>
        </div>
      </div>
    </StepScopeProvider>
  );
}

/** A calculation is described by the API. Its problems are placed at the fields it has. */
function ComputeSettings(props: StepSettingsProps) {
  const tools = useWorkflowTools().data?.items;
  const name = props.step.type === "compute" ? props.step.config.tool : "";
  return <Settings {...props} tool={tools?.find((item) => item.name === name)} />;
}

/** The settings of one step: its name, what it waits for, and the form of its kind. */
export function StepSettings(props: StepSettingsProps) {
  return props.step.type === "compute" ? <ComputeSettings {...props} /> : <Settings {...props} />;
}

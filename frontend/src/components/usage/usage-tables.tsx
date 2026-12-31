import Link from "next/link";
import type { ReactNode } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@/components/ui/table";
import type { StepType, UsageHistory } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { formatElapsed } from "@/lib/usage-history";
import { STEP_INFO } from "@/lib/workflows/steps";

const NUMBER = "tabular text-right";

function Elapsed({ ms }: { ms: number | null | undefined }) {
  if (ms === null || ms === undefined) {
    return <span className="text-muted-foreground">none</span>;
  }
  return <>{formatElapsed(ms)}</>;
}

function Section({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    // The table inside is a named region already, so the part around it is not a second one.
    <div className="space-y-2">
      <h2 id={id} className="text-base leading-6 font-semibold">
        {title}
      </h2>
      {children}
      {note ? <p className="max-w-3xl text-xs leading-5 text-muted-foreground">{note}</p> : null}
    </div>
  );
}

export function ModelsTable({ models }: { models: UsageHistory["models"] }) {
  if (models.length === 0) return null;
  return (
    <Section
      id="usage-models"
      title="Requests to the AI model"
      note="Tokens sent include those the provider had cached. The time is the middle value of the requests that were answered."
    >
      <TableScroll label="Requests to the AI model, by model">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Model</TableHead>
              <TableHead className={NUMBER}>Requests</TableHead>
              <TableHead className={NUMBER}>Not answered</TableHead>
              <TableHead className={NUMBER}>Tokens sent</TableHead>
              <TableHead className={NUMBER}>From the cache</TableHead>
              <TableHead className={NUMBER}>Tokens written</TableHead>
              <TableHead className={NUMBER}>Typical time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {models.map((model) => (
              <TableRow key={model.model}>
                <TableCell className="font-mono text-xs">{model.model}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(model.calls)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(model.failed)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(model.prompt_tokens)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(model.cached_tokens)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(model.completion_tokens)}</TableCell>
                <TableCell className={NUMBER}>
                  <Elapsed ms={model.median_duration_ms} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </Section>
  );
}

export function WorkflowsTable({ workflows }: { workflows: UsageHistory["workflows"] }) {
  if (workflows.length === 0) return null;
  return (
    <Section
      id="usage-workflows"
      title="Runs by workflow"
      note="The time is the middle value of the runs that succeeded, from start to end, with the time a run waited for an approval."
    >
      <TableScroll label="Runs by workflow">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Workflow</TableHead>
              <TableHead className={NUMBER}>Runs</TableHead>
              <TableHead className={NUMBER}>Succeeded</TableHead>
              <TableHead className={NUMBER}>Failed</TableHead>
              <TableHead className={NUMBER}>Cancelled</TableHead>
              <TableHead className={NUMBER}>In progress</TableHead>
              <TableHead className={NUMBER}>Typical time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {workflows.map((workflow) => (
              <TableRow key={workflow.workflow_id}>
                <TableCell className="max-w-64">
                  <Link
                    href={`/app/runs?workflow=${encodeURIComponent(workflow.workflow_id)}`}
                    className="block truncate font-medium underline-offset-4 hover:underline"
                    title={workflow.name}
                  >
                    {workflow.name}
                  </Link>
                </TableCell>
                <TableCell className={NUMBER}>{formatInteger(workflow.runs)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(workflow.succeeded)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(workflow.failed)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(workflow.cancelled)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(workflow.in_progress)}</TableCell>
                <TableCell className={NUMBER}>
                  <Elapsed ms={workflow.median_duration_ms} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </Section>
  );
}

function stepLabel(type: string): string {
  return STEP_INFO[type as StepType]?.label ?? type;
}

export function StepsTable({ steps }: { steps: UsageHistory["steps"] }) {
  if (steps.length === 0) return null;
  return (
    <Section
      id="usage-steps"
      title="Steps by kind"
      note="Steps that succeeded or failed. For an approval, and for an analysis, the time includes the wait for a person or for the analyst."
    >
      <TableScroll label="Steps by kind">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kind of step</TableHead>
              <TableHead className={NUMBER}>Ended</TableHead>
              <TableHead className={NUMBER}>Failed</TableHead>
              <TableHead className={NUMBER}>Further attempts</TableHead>
              <TableHead className={NUMBER}>Typical time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {steps.map((step) => (
              <TableRow key={step.type}>
                <TableCell className="font-medium">{stepLabel(step.type)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(step.ended)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(step.failed)}</TableCell>
                <TableCell className={NUMBER}>{formatInteger(step.further_attempts)}</TableCell>
                <TableCell className={NUMBER}>
                  <Elapsed ms={step.median_duration_ms} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </Section>
  );
}

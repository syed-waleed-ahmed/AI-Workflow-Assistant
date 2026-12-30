import { DateTime } from "@/components/common/date-time";
import { TextLink } from "@/components/common/links";
import { EvidenceTable } from "@/components/reports/evidence-table";
import { ScalarList, SubHeading } from "@/components/reports/scalar-list";
import type { Scalar, StepRun, StepType } from "@/lib/api/types";
import { MessageText } from "./message-text";

/** Values that the text of the step says already. */
const SAID: Partial<Record<StepType, readonly string[]>> = {
  analyse: ["summary"],
  approval: ["decided_by", "comment"],
  condition: ["result"],
};

function detailsOf(step: StepRun) {
  const output = step.output;
  const said = SAID[step.type] ?? [];
  const references = output?.references;
  const table = references?.dataset_id;
  return {
    values: Object.entries((output?.values ?? {}) as Record<string, Scalar>).filter(
      ([name]) => !said.includes(name),
    ),
    table: output?.table ?? null,
    notes: output?.notes ?? [],
    message: output?.message || null,
    // The record of a delivery outlives a new attempt; until that has ended, it is an old one.
    target: step.finished_at ? step.delivery?.target : undefined,
    links: [
      references?.report_id
        ? { href: `/app/reports/${references.report_id}`, label: "Open the report" }
        : null,
      references?.analysis_id
        ? { href: `/app/analyses/${references.analysis_id}`, label: "Open the analysis" }
        : null,
      table && !step.data_gone ? { href: `/app/datasets/${table}`, label: "Open the data" } : null,
    ].filter((link) => link !== null),
    /** The whole table is deleted some time after a run, or by its owner. The first rows stay here. */
    gone: Boolean(table && step.data_gone),
    until: table && !step.data_gone ? (step.data_until ?? null) : null,
  };
}

/** Whether there is more to show of a step than its text. */
export function hasDetails(step: StepRun): boolean {
  const { values, table, notes, message, target, links, gone } = detailsOf(step);
  return Boolean(
    values.length || table || notes.length || message || target || links.length || gone,
  );
}

/** Everything that a step has handed on. */
export function StepDetails({ step }: { step: StepRun }) {
  const { values, table, notes, message, target, links, gone, until } = detailsOf(step);
  return (
    <>
      {links.length > 0 ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm leading-6">
          {links.map((link) => (
            <TextLink key={link.href} href={link.href}>
              {link.label}
            </TextLink>
          ))}
        </p>
      ) : null}
      {gone ? (
        <p className="text-sm leading-6 text-muted-foreground">
          The whole table has been deleted. Only what this page shows of it is left.
        </p>
      ) : until ? (
        <p className="text-sm leading-6 text-muted-foreground">
          The whole table is kept until <DateTime iso={until} />. After that, only what this page
          shows of it is left.
        </p>
      ) : null}
      {target ? (
        <div className="space-y-1">
          <SubHeading>Recipient</SubHeading>
          <p className="text-sm leading-6 wrap-break-word">{target}</p>
        </div>
      ) : null}
      {message ? (
        <div className="space-y-1">
          <SubHeading>Message</SubHeading>
          <MessageText text={message} label={`Message of ${step.name}`} />
        </div>
      ) : null}
      {values.length > 0 ? (
        <div className="space-y-1">
          <SubHeading>Values</SubHeading>
          <ScalarList scalars={values} />
        </div>
      ) : null}
      {table ? (
        <div className="space-y-1">
          <SubHeading>Table</SubHeading>
          <EvidenceTable table={table} label={`Table of ${step.name}`} />
        </div>
      ) : null}
      {notes.length > 0 ? (
        <div className="space-y-1">
          <SubHeading>Notes</SubHeading>
          <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
            {notes.map((note, index) => (
              <li key={index} className="wrap-break-word">
                {note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

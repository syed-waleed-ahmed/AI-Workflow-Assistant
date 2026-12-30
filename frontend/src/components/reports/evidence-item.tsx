"use client";

import { ChevronRight, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import type { EvidenceRecord, Scalar } from "@/lib/api/types";
import { formatCell, humanize, isLabelColumn } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EvidenceTable } from "./evidence-table";
import { RefMark } from "./ref-mark";

function ScalarList({ scalars }: { scalars: readonly [string, Scalar][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
      {scalars.map(([key, value]) => (
        <div
          key={key}
          className="flex min-w-0 items-baseline justify-between gap-3 border-b border-border py-1"
        >
          <dt className="min-w-0 wrap-break-word text-muted-foreground">{humanize(key)}</dt>
          <dd className="tabular shrink-0 font-medium">{formatCell(value, isLabelColumn(key))}</dd>
        </div>
      ))}
    </dl>
  );
}

function SubHeading({ children }: { children: string }) {
  return <p className="text-[13px] font-semibold text-muted-foreground">{children}</p>;
}

function DownloadTableButton({
  evidenceId,
  onDownload,
}: {
  evidenceId: string;
  onDownload: () => Promise<unknown>;
}) {
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      await onDownload();
    } catch (error) {
      toast.error(errorMessage(error, "The table could not be downloaded."));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Button
      variant="outline"
      size="sm"
      data-print="hide"
      onClick={download}
      loading={downloading}
      aria-label={`Download the ${evidenceId} table as CSV`}
    >
      {downloading ? null : <Download aria-hidden="true" />}
      CSV
    </Button>
  );
}

interface EvidenceItemProps {
  record: EvidenceRecord;
  expanded: boolean;
  onToggle: () => void;
  domId: string;
  /** Downloads this record's table as CSV. Omitted when the report is not stored on the API. */
  onDownloadTable?: (evidenceId: string) => Promise<unknown>;
}

/** One computation of the report: its result, and which tool ran with which arguments. */
export function EvidenceItem({
  record,
  expanded,
  onToggle,
  domId,
  onDownloadTable,
}: EvidenceItemProps) {
  const panelId = `${domId}-panel`;
  const notes = record.notes ?? [];
  const scalars = Object.entries((record.scalars ?? {}) as Record<string, Scalar>);
  const hasArguments = Object.keys(record.arguments ?? {}).length > 0;

  return (
    <li id={domId} className="scroll-mt-24">
      <button
        type="button"
        id={`${domId}-trigger`}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface"
      >
        <ChevronRight
          aria-hidden="true"
          data-print="hide"
          className={cn(
            "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-90",
          )}
        />
        <RefMark id={record.id} />
        <span className="min-w-0 flex-1 text-sm leading-5 font-medium wrap-break-word">
          {record.label}
        </span>
        <span className="hidden shrink-0 items-center gap-2 sm:flex">
          {record.ok ? null : <Badge tone="danger">Failed</Badge>}
          <code className="font-mono text-xs text-muted-foreground">{record.tool}</code>
        </span>
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={`${domId}-trigger`}
        hidden={!expanded}
        data-print="expand"
        className="space-y-4 border-t border-border bg-surface/60 px-4 py-4 sm:pl-11"
      >
        <div className="space-y-1">
          <SubHeading>Result</SubHeading>
          <p className="text-sm leading-6 wrap-break-word">{record.summary}</p>
        </div>

        {notes.length > 0 ? (
          <div className="space-y-1">
            <SubHeading>Notes</SubHeading>
            <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
              {notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {scalars.length > 0 ? (
          <div className="space-y-1">
            <SubHeading>Computed values</SubHeading>
            <ScalarList scalars={scalars} />
          </div>
        ) : null}

        {record.table ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <SubHeading>Data table</SubHeading>
              {onDownloadTable ? (
                <DownloadTableButton
                  evidenceId={record.id}
                  onDownload={() => onDownloadTable(record.id)}
                />
              ) : null}
            </div>
            <EvidenceTable table={record.table} label={`${record.id} data table`} />
          </div>
        ) : null}

        <div className="space-y-1">
          <SubHeading>Computation</SubHeading>
          <p className="text-sm text-muted-foreground">
            Tool <code className="font-mono text-[13px] text-foreground">{record.tool}</code>
            {hasArguments ? " called with:" : " called with no arguments."}
          </p>
          {hasArguments ? (
            <pre
              className="max-h-64 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-xs leading-5"
              tabIndex={0}
            >
              {JSON.stringify(record.arguments, null, 2)}
            </pre>
          ) : null}
        </div>
      </div>
    </li>
  );
}

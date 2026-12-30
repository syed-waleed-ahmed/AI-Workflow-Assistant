import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@/components/ui/table";
import type { DataTable, Scalar } from "@/lib/api/types";
import { formatCell, formatInteger, isLabelColumn } from "@/lib/format";
import { cn } from "@/lib/utils";

function isNumberColumn(table: DataTable, index: number): boolean {
  let numeric = false;
  for (const row of table.rows) {
    const value = row[index];
    if (value === null || value === undefined) continue;
    if (typeof value !== "number") return false;
    numeric = true;
  }
  return numeric;
}

/** A computed result table, shown exactly as the tool returned it. */
export function EvidenceTable({ table, label }: { table: DataTable; label: string }) {
  const numeric = table.columns.map((_, index) => isNumberColumn(table, index));
  return (
    <div className="space-y-1.5">
      <TableScroll label={label} className="max-h-80 bg-background">
        <Table>
          <TableHeader>
            <TableRow>
              {table.columns.map((column, index) => (
                <TableHead
                  key={`${column}-${index}`}
                  className={cn(numeric[index] && "text-right")}
                >
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map((row, rowIndex) => (
              <TableRow key={rowIndex}>
                {table.columns.map((column, index) => (
                  <TableCell
                    key={`${column}-${index}`}
                    className={cn("whitespace-nowrap", numeric[index] && "tabular text-right")}
                  >
                    {formatCell(row[index] as Scalar | undefined, isLabelColumn(column))}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
      {table.truncated || table.total_rows > table.rows.length ? (
        <p className="text-xs text-muted-foreground">
          Showing {formatInteger(table.rows.length)} of {formatInteger(table.total_rows)} rows.
        </p>
      ) : null}
    </div>
  );
}

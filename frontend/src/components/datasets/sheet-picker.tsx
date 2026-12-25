import { useId, useState } from "react";
import { Button } from "@/components/ui/button";

interface SheetPickerProps {
  file: File;
  /** The sheets of the workbook; there is at least one. */
  sheets: readonly string[];
  onPick: (sheet: string) => void;
  onCancel: () => void;
}

/** Asks which sheet of a workbook to import. */
export function SheetPicker({ file, sheets, onPick, onCancel }: SheetPickerProps) {
  const groupName = useId();
  const [sheet, setSheet] = useState(sheets[0] ?? "");
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-border p-5"
      onSubmit={(event) => {
        event.preventDefault();
        onPick(sheet);
      }}
    >
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Choose a sheet to import</legend>
        <p className="text-sm leading-6 text-muted-foreground">
          <span className="font-medium break-all text-foreground">{file.name}</span> has{" "}
          {sheets.length} sheets. Each dataset holds one sheet.
        </p>
        <div className="max-h-56 space-y-1 overflow-y-auto">
          {sheets.map((name) => (
            <label
              key={name}
              className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border px-3 py-2 text-sm has-checked:border-ring has-checked:bg-accent-soft"
            >
              <input
                type="radio"
                name={groupName}
                value={name}
                checked={sheet === name}
                onChange={() => setSheet(name)}
                className="accent-(--primary)"
              />
              <span className="min-w-0 wrap-break-word">{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm">
          Import sheet
        </Button>
        <Button variant="outline" size="sm" onClick={onCancel}>
          Choose another file
        </Button>
      </div>
    </form>
  );
}

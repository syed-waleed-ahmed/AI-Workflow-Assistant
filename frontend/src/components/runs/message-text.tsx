/** The text that an approval asks or a delivery sends, as it is: never as HTML, never as a link. */
export function MessageText({ text, label }: { text: string; label: string }) {
  // Only a text that may scroll needs a stop for the keyboard.
  const long = text.length > 800 || text.split("\n").length > 10;
  return (
    <div
      {...(long ? { role: "region", "aria-label": label, tabIndex: 0 } : {})}
      className="max-h-72 overflow-auto rounded-md border border-border bg-background px-3 py-2 text-sm leading-6 wrap-break-word whitespace-pre-wrap"
    >
      {text}
    </div>
  );
}

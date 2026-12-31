"use client";

import { Check, Copy } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const code = "font-mono text-[13px] text-foreground";

/** How the program that takes the messages of a webhook finds out that one comes from here. */
export function SignatureCheck() {
  return (
    <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
      <li>
        Take the header <code className={code}>X-Workflow-Timestamp</code>, a full stop, and the
        body exactly as it arrived.
      </li>
      <li>
        Compute the HMAC-SHA256 of that with the signing secret as the key, and write it in hex.
      </li>
      <li>
        The message comes from here when the header{" "}
        <code className={code}>X-Workflow-Signature</code> is <code className={code}>sha256=</code>{" "}
        followed by that value. Refuse a timestamp that is more than five minutes old.
      </li>
    </ol>
  );
}

interface SigningSecretProps {
  /** The connection that it belongs to. */
  name: string;
  secret: string;
  /** It takes the place of an older one, which the receiver may still use. */
  replaced?: boolean;
  onDone: () => void;
}

/** The one time that a signing secret is on screen. The server made it and never returns it again. */
export function SigningSecret({ name, secret, replaced = false, onDone }: SigningSecretProps) {
  const id = useId();
  const [copied, setCopied] = useState<boolean | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Copy the signing secret now</DialogTitle>
        <DialogDescription>
          {replaced
            ? `“${name}” is saved with its new details. The server made a new signing secret for it, and the one before no longer works. This is the only time that the new one is shown.`
            : `“${name}” is saved. The server made a signing secret for it, and this is the only time that it is shown.`}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>Signing secret</Label>
        <Textarea
          id={id}
          readOnly
          autoFocus
          rows={2}
          value={secret}
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          aria-describedby={`${id}-note`}
          className="min-h-0 resize-none font-mono text-[13px] break-all"
        />
        <p id={`${id}-note`} className="text-xs leading-5 text-muted-foreground">
          It is not shown again. Give it to the program that takes the messages, and keep it nowhere
          else. If it gets lost, change the connection and enter its details again: that makes a new
          one.
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="outline" size="sm" onClick={() => void copy()}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            Copy the secret
          </Button>
          <p role="status" className="text-sm leading-5 text-muted-foreground">
            {copied === null
              ? null
              : copied
                ? "Copied."
                : "It could not be copied. Select the text and copy it yourself."}
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <h3 className="text-sm leading-5 font-medium">How the receiver checks a message</h3>
        <SignatureCheck />
      </div>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}

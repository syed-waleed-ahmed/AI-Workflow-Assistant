"use client";

import { Notice } from "@/components/connections/notice";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CreatedTrigger } from "@/lib/api/types";
import { CopyField } from "./copy-field";

const code = "font-mono text-[13px] text-foreground";

/** The address as a sender outside needs it: the path of the API on the origin of this site. */
function fullAddress(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).href;
}

function description(replaced: boolean, withSecret: boolean): string {
  if (replaced) {
    return withSecret
      ? "The webhook has a new address and a new signing secret. The ones before no longer work. This is the only time that the new ones are shown."
      : "The webhook has a new address. The one before no longer works. This is the only time that the new one is shown.";
  }
  return withSecret
    ? "The webhook is set up. This is the only time that its address and its signing secret are shown."
    : "The webhook is set up. This is the only time that its address is shown.";
}

interface WebhookAddressProps {
  /** The webhook as the API returned it once: with its address, and its signing secret if it has one. */
  created: CreatedTrigger;
  /** They take the place of older ones, which whatever sends the requests may still use. */
  replaced: boolean;
  onDone: () => void;
}

/** The one time that the address and the signing secret of a webhook are on screen. */
export function WebhookAddress({ created, replaced, onDone }: WebhookAddressProps) {
  const secret = created.signing_secret ?? null;
  const signed = created.require_signature !== false;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {secret === null ? "Copy the address now" : "Copy the address and the signing secret now"}
        </DialogTitle>
        <DialogDescription>{description(replaced, secret !== null)}</DialogDescription>
      </DialogHeader>
      <CopyField
        autoFocus
        label="Address"
        noun="the address"
        value={fullAddress(created.address ?? "")}
        note="It is not shown again: the list keeps its last four characters. Whoever has the address can reach the webhook, so keep it where you keep passwords."
      />
      {secret === null ? null : (
        <CopyField
          label="Signing secret"
          noun="the secret"
          value={secret}
          note={
            signed
              ? "It is not shown again. Give it to the program that sends the requests, and keep it nowhere else. If it gets lost, “New address” in the list makes a new address and a new secret."
              : "It is not shown again. Requests do not have to be signed at the moment: keep the secret if you may require a signature later."
          }
        />
      )}
      {signed ? null : (
        <Notice tone="warning">
          <p>Without a signature, anyone who learns the address can start a run.</p>
        </Notice>
      )}
      <div className="space-y-1.5">
        <h3 className="text-sm leading-5 font-medium">How a program starts a run</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
          <li>
            Send a <code className={code}>POST</code> request to the address. It needs no sign-in.
          </li>
          {signed ? (
            <>
              <li>
                Put the time, in seconds since 1970, into the header{" "}
                <code className={code}>X-Workflow-Timestamp</code>. The request is accepted while
                that time is at most five minutes away from the time of this server.
              </li>
              <li>
                Compute the HMAC-SHA256 of that timestamp, a full stop and the body exactly as it is
                sent, with the signing secret as the key. Put <code className={code}>sha256=</code>{" "}
                and the result in hex into the header{" "}
                <code className={code}>X-Workflow-Signature</code>.
              </li>
            </>
          ) : null}
          <li>
            To send a request again without starting a second run, give both the same{" "}
            <code className={code}>Idempotency-Key</code> header.
          </li>
        </ol>
        <p className="text-xs leading-5 text-muted-foreground">
          The body may be up to 64 KB{signed ? ", and it is part of the signature" : ""}. The run
          does not read it. While a run that this webhook started is still going, a new request is
          refused.
        </p>
      </div>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}

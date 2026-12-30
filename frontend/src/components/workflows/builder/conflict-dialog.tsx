"use client";

import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";

type Keep = "theirs" | "ours";

interface ConflictDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Goes on from the newest version: with what it holds, or with what this page holds. */
  onContinue: (keep: Keep) => Promise<void>;
}

/**
 * The workflow was saved somewhere else while it was open here, so the changes of this page
 * cannot be saved on top of it. The person chooses which of the two goes on. Nothing typed here
 * is dropped without that choice, and after it Undo still brings it back.
 */
export function ConflictDialog({ open, onOpenChange, onContinue }: ConflictDialogProps) {
  const [pending, setPending] = useState<Keep | null>(null);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setError(null);
    onOpenChange(false);
  };

  const choose = async (keep: Keep) => {
    setPending(keep);
    setError(null);
    try {
      await onContinue(keep);
      close();
    } catch (reason) {
      setError(errorMessage(reason, "The newest version could not be loaded. Please try again."));
    } finally {
      setPending(null);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => (next || pending ? undefined : close())}>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>This workflow was changed somewhere else</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                It was saved in another tab or window while it was open here. What you changed here
                since then is not saved.
              </p>
              <p>
                Load the newest version, and this page shows what was saved there. Undo then brings
                your changes back. Or keep your changes, and they are saved over the other version.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-sm leading-5 wrap-break-word text-destructive-text">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter className="sm:flex-wrap">
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={pending !== null}>
              Decide later
            </Button>
          </AlertDialogCancel>
          <Button
            variant="outline"
            loading={pending === "ours"}
            disabled={pending !== null}
            onClick={() => void choose("ours")}
          >
            Keep my changes
          </Button>
          <Button
            loading={pending === "theirs"}
            disabled={pending !== null}
            onClick={() => void choose("theirs")}
          >
            Load the newest version
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

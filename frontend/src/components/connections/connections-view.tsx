"use client";

import { Cable, Plus } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { Connection } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import {
  useConnections,
  useConnectionsNotSetUp,
  useConnectionUses,
  useDeleteConnection,
} from "@/lib/query/connection-hooks";
import { useNow } from "@/lib/use-now";
import { useVisitState } from "@/lib/use-visit-state";
import { ChangeConnectionDialog } from "./change-connection-dialog";
import { ConnectionRow } from "./connection-row";
import { NewConnectionDialog } from "./new-connection-dialog";
import { NotSetUpNotice } from "./notice";

const WITHOUT_NAMES =
  "A workflow that uses this connection fails at that step until you choose another one there and publish the workflow again.";

/** Which of its two forms a workflow has the connection in. Runs use the published one. */
function whereUsed(use: { in_draft: boolean; in_published: boolean }): string {
  if (use.in_draft && use.in_published) return "its published version and its draft";
  return use.in_published ? "its published version" : "its draft, which is not published";
}

/** What deleting a connection means: the workflows that lose it, by name where the API says. */
function WhatIsLost({ connection }: { connection: Connection }) {
  const uses = useConnectionUses(connection.id);
  if (uses.isPending) return <p>Looking for the workflows that use it…</p>;
  // Without the names the warning still holds.
  if (uses.isError) return <p>{WITHOUT_NAMES}</p>;
  const { workflows } = uses.data;
  if (workflows.length === 0) return <p>No workflow uses it.</p>;
  const running = workflows.some((use) => use.in_published);
  return (
    <>
      <p>
        {workflows.length === 1 ? "One workflow uses it" : `${workflows.length} workflows use it`}:
      </p>
      <ul className="list-disc space-y-0.5 pl-5">
        {workflows.map((use) => (
          <li key={use.workflow_id}>
            <span className="font-medium text-foreground">{use.name}</span>, in {whereUsed(use)}
          </li>
        ))}
      </ul>
      <p>
        {running
          ? "A run fails at the step with this connection until you choose another one there and publish the workflow again."
          : "A draft cannot be published until its step has another connection."}
      </p>
    </>
  );
}

/**
 * Every connection of the account, the newest first. The dialogs are on the page only while they
 * are open, and they close when the person leaves it: nothing that was typed into one, and no
 * secret that one showed, outlives it.
 */
export function ConnectionsView() {
  const connections = useConnections();
  const notSetUp = useConnectionsNotSetUp();
  const remove = useDeleteConnection();
  const now = useNow(30_000);
  const aboutTrying = useId();
  const [creating, setCreating] = useVisitState(false);
  const [changing, setChanging] = useVisitState<Connection | null>(null);
  const [deleting, setDeleting] = useVisitState<Connection | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const creator = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  /** Back to the button of a row that opened a dialog, or to the page when the row is gone. */
  const returnToRow = (event: Event) => {
    event.preventDefault();
    (opener.current?.isConnected ? opener.current : title.current)?.focus();
  };

  /** Back to the button for a new connection, wherever it is by then. */
  const returnToNew = (event: Event) => {
    event.preventDefault();
    (creator.current ?? title.current)?.focus();
  };

  // In the empty list at first, in the header from the first connection on: never in both.
  const newConnection = (
    <Button ref={creator} size="sm" onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      New connection
    </Button>
  );

  const confirmDelete = () => {
    if (!deleting) return;
    remove.mutate(deleting.id, {
      onSuccess: () => {
        toast.success("Connection deleted");
        setDeleting(null);
      },
      onError: (error) => {
        toast.error(errorMessage(error, "The connection could not be deleted."));
        setDeleting(null);
      },
    });
  };

  let body: ReactNode;
  if (connections.isPending) {
    body = (
      <LoadingRegion label="Loading connections" className="space-y-2">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-24 w-full" />
        ))}
      </LoadingRegion>
    );
  } else if (connections.isLoadingError) {
    body = (
      <ErrorState
        error={connections.error}
        title="Your connections could not be loaded"
        onRetry={() => void connections.refetch()}
        retrying={connections.isFetching}
      />
    );
  } else if (connections.data.total === 0) {
    body = (
      <EmptyState
        icon={Cable}
        title="No connections yet"
        description="A connection holds the sign-in for a place that a workflow reads data from or sends messages to: a website with files, a PostgreSQL database, a Slack channel, a webhook or email. Its details are stored encrypted and are never shown again."
        action={newConnection}
      />
    );
  } else {
    const { items, total } = connections.data;
    body = (
      <div className="space-y-3">
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {items.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              now={now}
              aboutTrying={aboutTrying}
              onChange={(button) => {
                opener.current = button;
                setChanging(connection);
              }}
              onDelete={(button) => {
                opener.current = button;
                setDeleting(connection);
              }}
            />
          ))}
        </ul>
        <p className="text-sm leading-6 text-muted-foreground">
          “Try it out” checks whether a connection can be reached and, where that is possible
          without sending anything, whether its sign-in is accepted.{" "}
          <span id={aboutTrying}>Nobody gets a message from it.</span>
        </p>
        {total > items.length ? (
          <p className="text-sm text-muted-foreground">
            These are the newest {formatInteger(items.length)} of {formatInteger(total)}.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        titleRef={title}
        title="Connections"
        description="Where your workflows get data and send messages, with the sign-in for each place."
        actions={connections.data?.total === 0 ? null : newConnection}
      />
      {notSetUp ? (
        <NotSetUpNotice said={notSetUp}>
          Until then nothing can be saved or tried out here.
        </NotSetUpNotice>
      ) : null}
      {body}
      {creating ? (
        <NewConnectionDialog onClose={() => setCreating(false)} onCloseAutoFocus={returnToNew} />
      ) : null}
      {changing ? (
        <ChangeConnectionDialog
          connection={changing}
          onClose={() => setChanging(null)}
          onCloseAutoFocus={returnToRow}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete this connection?"
        description={
          <div className="space-y-2">
            <p>
              <span className="font-medium text-foreground">{deleting?.name}</span> and its stored
              sign-in details will be permanently deleted.
            </p>
            {deleting ? <WhatIsLost connection={deleting} /> : null}
          </div>
        }
        confirmLabel="Delete connection"
        pending={remove.isPending}
        onConfirm={confirmDelete}
        onCloseAutoFocus={returnToRow}
      />
    </PageContainer>
  );
}

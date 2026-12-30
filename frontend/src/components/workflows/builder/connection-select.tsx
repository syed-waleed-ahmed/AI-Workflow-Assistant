"use client";

import type { ReactNode } from "react";
import { TextLink } from "@/components/common/links";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import type { ConnectionKind } from "@/lib/api/types";
import { useConnections } from "@/lib/query/connection-hooks";
import { CONNECTION_KINDS } from "./connection-kinds";
import { SettingField } from "./field";

interface ConnectionSelectProps {
  kind: ConnectionKind;
  value: string | null | undefined;
  onChange: (connection: string | null) => void;
  /** What "no connection" means, for a step that can do without one. */
  none?: string;
}

/**
 * The connection of a step: one of the person's connections of the kind that the step needs.
 * Where it leads and how to sign in is kept there, so nothing of that stands in the workflow.
 */
export function ConnectionSelect({ kind, value, onChange, none }: ConnectionSelectProps) {
  const connections = useConnections();
  const all = connections.data?.items ?? [];
  const fitting = all.filter((item) => item.kind === kind);
  const current = value ?? "";
  const listed = fitting.some((item) => item.id === current);
  const chosen = all.find((item) => item.id === current);

  let hint: ReactNode;
  if (connections.isError) {
    hint = (
      <>
        Your connections could not be loaded.{" "}
        <Button variant="link" className="text-xs" onClick={() => void connections.refetch()}>
          Try again
        </Button>
      </>
    );
  } else if (connections.isSuccess && fitting.length === 0) {
    hint = (
      <>
        You have no {CONNECTION_KINDS[kind].inSentence} connection yet.{" "}
        <TextLink href="/app/connections">Add one under Connections</TextLink>
      </>
    );
  } else {
    hint = (
      <>
        Where it leads and how to sign in is kept in the connection.{" "}
        <TextLink href="/app/connections">Connections</TextLink>
      </>
    );
  }

  return (
    <SettingField label="Connection" place="config.connection_id" hint={hint}>
      {(control) => (
        <NativeSelect
          {...control}
          value={current}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">
            {connections.isPending ? "Loading your connections…" : (none ?? "Choose a connection")}
          </option>
          {fitting.map((item) => (
            <option key={item.id} value={item.id}>
              {item.summary ? `${item.name} (${item.summary})` : item.name}
            </option>
          ))}
          {current && !listed ? (
            <option value={current}>
              {chosen
                ? `${chosen.name} (a ${CONNECTION_KINDS[chosen.kind].inSentence} connection)`
                : connections.isSuccess
                  ? "A connection that no longer exists"
                  : "The chosen connection"}
            </option>
          ) : null}
        </NativeSelect>
      )}
    </SettingField>
  );
}

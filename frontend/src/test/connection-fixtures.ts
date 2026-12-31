import type { Connection, ConnectionKind } from "@/lib/api/types";

/** Where each kind leads, in the words of the API. */
const SUMMARIES: Record<ConnectionKind, string> = {
  http: "files.example.com",
  postgresql: "shop on db.example.com",
  slack: "#sales on Slack",
  webhook: "hooks.example.com",
  email: "ann@example.com, bob@example.com",
};

/** A connection that was never tried out. Its id says its kind, so that tests can name it. */
export function connection(
  kind: ConnectionKind = "postgresql",
  overrides: Partial<Connection> = {},
): Connection {
  return {
    id: `conn-${kind}`,
    name: `My ${kind}`,
    kind,
    summary: SUMMARIES[kind],
    tested_at: null,
    test_error: null,
    created_at: "2026-12-20T09:00:00Z",
    updated_at: "2026-12-20T09:00:00Z",
    ...overrides,
  };
}

export const TRIED_AT = "2026-12-30T10:00:00Z";

/**
 * A secret in the form that the API makes one for a webhook. It says what it is, so that nothing
 * takes it for a key that opens something.
 */
export const MADE_SECRET = "whsec_made-for-a-test_it-opens-nothing_0123456789";

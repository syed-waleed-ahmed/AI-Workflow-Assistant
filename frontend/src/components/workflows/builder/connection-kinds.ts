import type { ConnectionKind } from "@/lib/api/types";

interface KindWords {
  /** On its own, as a choice in a list. */
  label: string;
  /** Inside a sentence: "You have no webhook connection yet." */
  inSentence: string;
}

/** How the builder names the kinds of connection. No other file of the builder spells them out. */
export const CONNECTION_KINDS: Record<ConnectionKind, KindWords> = {
  http: { label: "Web address", inSentence: "web address" },
  postgresql: { label: "PostgreSQL", inSentence: "PostgreSQL" },
  slack: { label: "Slack", inSentence: "Slack" },
  webhook: { label: "Webhook", inSentence: "webhook" },
  email: { label: "Email", inSentence: "email" },
};

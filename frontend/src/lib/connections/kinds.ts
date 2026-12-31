import type { ConnectionKind } from "@/lib/api/types";

interface KindInfo {
  label: string;
  /** Inside a sentence: "You have no webhook connection yet." */
  inSentence: string;
  /** One line on what it is for. */
  description: string;
  /** What a person needs to fill in its form. */
  needs: string;
}

/** The kinds of connection, first those that bring data, then those that take messages. */
export const KIND_INFO: Record<ConnectionKind, KindInfo> = {
  http: {
    label: "Website with files",
    inSentence: "website",
    description: "Fetch CSV or Excel files from a server that asks for a sign-in.",
    needs:
      "For files that a server gives out only after a sign-in. The sign-in is sent to exactly this server, and only over https.",
  },
  postgresql: {
    label: "PostgreSQL database",
    inSentence: "PostgreSQL",
    description: "Read tables with a query that you write.",
    needs:
      "For tables that a workflow reads with a query. A query can only read: the database refuses everything else.",
  },
  slack: {
    label: "Slack channel",
    inSentence: "Slack",
    description: "Post messages to one channel.",
    needs:
      "For messages to one channel. In Slack, add an incoming webhook for that channel and copy its address.",
  },
  webhook: {
    label: "Webhook",
    inSentence: "webhook",
    description: "Send messages to an address of your own, signed so that it can check them.",
    needs:
      "For messages to an address of your own. Each one is signed, so that the receiver can check where it comes from.",
  },
  email: {
    label: "Email",
    inSentence: "email",
    description: "Send messages to fixed addresses, through Resend.",
    needs:
      "For messages by email, sent through Resend. You need an API key of your Resend account, and a sender on a domain that is verified there.",
  },
};

export const KINDS = Object.keys(KIND_INFO) as ConnectionKind[];

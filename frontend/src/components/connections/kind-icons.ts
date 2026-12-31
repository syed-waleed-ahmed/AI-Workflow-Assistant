import { Database, Globe, Hash, Mail, Webhook, type LucideIcon } from "lucide-react";
import type { ConnectionKind } from "@/lib/api/types";

export const KIND_ICONS: Record<ConnectionKind, LucideIcon> = {
  http: Globe,
  postgresql: Database,
  slack: Hash,
  webhook: Webhook,
  email: Mail,
};

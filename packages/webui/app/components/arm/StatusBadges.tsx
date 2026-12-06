import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowRight,
  Check,
  CircleCheck,
  CircleX,
  Clock,
  ShieldAlert,
} from "lucide-react";
import type { SemanticStatus, TelemetryRecord } from "@/contracts";
import { useI18n } from "../../lib/i18n";
import { Badge } from "../ui/Badge";

const statusIcons = {
  active: CircleCheck,
  superseded: ArrowRight,
  stale: Clock,
  contradicted: CircleX,
  downgraded: ArrowDown,
} satisfies Record<SemanticStatus, LucideIcon>;
const statusTones = {
  active: "success",
  superseded: "info",
  stale: "warning",
  contradicted: "danger",
  downgraded: "downgraded",
} as const;
const outcomeIcons = { ok: Check, rejected: ShieldAlert, failed: CircleX };
const outcomeTones = {
  ok: "success",
  rejected: "warning",
  failed: "danger",
} as const;

export function SemanticStatusBadge({ status }: { status: SemanticStatus }) {
  const { t } = useI18n();
  return (
    <Badge tone={statusTones[status]} icon={statusIcons[status]}>
      {t(status)}
    </Badge>
  );
}

export function OutcomeBadge({
  outcome,
}: {
  outcome: TelemetryRecord["outcome"];
}) {
  const { t } = useI18n();
  return (
    <Badge tone={outcomeTones[outcome]} icon={outcomeIcons[outcome]}>
      {t(outcome)}
    </Badge>
  );
}

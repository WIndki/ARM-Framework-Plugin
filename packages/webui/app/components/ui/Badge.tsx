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
import type { ReactNode } from "react";
import { useI18n } from "@/app/lib/i18n";
import type { SemanticStatus, TelemetryRecord } from "@/app/lib/types";

const icons = {
  active: CircleCheck,
  superseded: ArrowRight,
  stale: Clock,
  contradicted: CircleX,
  downgraded: ArrowDown,
} satisfies Record<SemanticStatus, LucideIcon>;
const outcomeIcons = { ok: Check, rejected: ShieldAlert, failed: CircleX };
const outcomeTone = {
  ok: "active",
  rejected: "stale",
  failed: "contradicted",
} as const;

export function Badge({
  tone = "neutral",
  icon: Icon,
  children,
}: {
  tone?: SemanticStatus | "neutral";
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span className="ui-badge" data-tone={tone}>
      {Icon && <Icon size={13} aria-hidden />}
      {children}
    </span>
  );
}

export function SemanticStatusBadge({ status }: { status: SemanticStatus }) {
  const { t } = useI18n();
  return (
    <Badge tone={status} icon={icons[status]}>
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
    <Badge tone={outcomeTone[outcome]} icon={outcomeIcons[outcome]}>
      {t(outcome)}
    </Badge>
  );
}

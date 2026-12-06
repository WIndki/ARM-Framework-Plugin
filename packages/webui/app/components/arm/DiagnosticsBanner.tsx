import {
  Activity,
  CircleCheck,
  CircleOff,
  ListEnd,
  ShieldCheck,
} from "lucide-react";
import type { StatusResponse } from "@/contracts";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { Alert } from "../ui/Alert";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card, CardBody, CardHeader } from "../ui/Card";
import { OutcomeBadge } from "./StatusBadges";

function diagnosticHint(status: StatusResponse) {
  if (!status.enabled) return "hintDisabled";
  const cursors = Object.values(status.cursors);
  if (
    status.diagnostics.hookEventsSeen === 0 &&
    cursors.length === 0 &&
    status.committedVersion === 0
  )
    return "hintNoHooks";
  if (status.busy) return "hintBusy";
  const { daemonRunning, lastBatchOutcome } = status.diagnostics;
  if (lastBatchOutcome === "failed" || lastBatchOutcome === "rejected")
    return "hintBatchFailed";
  if (
    cursors.some(
      ({ scheduledUnit, completedUnit }) => scheduledUnit > completedUnit,
    )
  )
    return daemonRunning === false ? "hintPendingOffline" : "hintPending";
  return undefined;
}

export function DiagnosticsBanner({
  status,
  onVerify,
  onDrain,
  pending,
}: {
  status: StatusResponse;
  onVerify: () => void;
  onDrain: () => void;
  pending?: "verify" | "drain";
}) {
  const { t, locale } = useI18n();
  const info = status.diagnostics;
  const hint = diagnosticHint(status);
  const events = [
    [t("lastNotify"), info.lastNotifyAt],
    [t("lastPull"), info.lastPullAt],
    [t("lastBatch"), info.lastBatchAt],
  ] as const;
  return (
    <Card>
      <CardHeader
        icon={Activity}
        title={t("diagnostics")}
        action={
          <div className="flex flex-wrap gap-2">
            <Button
              icon={ShieldCheck}
              size="sm"
              onClick={onVerify}
              disabled={pending !== undefined}
              loading={pending === "verify"}
            >
              {t("verify")}
            </Button>
            <Button
              icon={ListEnd}
              size="sm"
              onClick={onDrain}
              disabled={pending !== undefined}
              loading={pending === "drain"}
            >
              {t("drain")}
            </Button>
          </div>
        }
      />
      <CardBody>
        <div className="flex flex-wrap items-center gap-2">
          {info.daemonRunning !== undefined && (
            <Badge
              tone={info.daemonRunning ? "success" : "neutral"}
              icon={info.daemonRunning ? CircleCheck : CircleOff}
            >
              {t(info.daemonRunning ? "daemonOnline" : "daemonOffline")}
            </Badge>
          )}
          <Badge>
            {t("hookEvents")} · {info.hookEventsSeen}
          </Badge>
          {info.lastBatchOutcome && (
            <OutcomeBadge outcome={info.lastBatchOutcome} />
          )}
        </div>
        {events.some(([, value]) => value) && (
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
            {events.map(
              ([label, value]) =>
                value && (
                  <div key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd>
                      <time dateTime={value}>
                        {formatDate(value, locale, {
                          dateStyle: "short",
                          timeStyle: "medium",
                        })}
                      </time>
                    </dd>
                  </div>
                ),
            )}
          </dl>
        )}
        {hint && <p className="mt-3 text-sm text-muted">{t(hint)}</p>}
        {info.lastError && <Alert className="mt-3">{info.lastError}</Alert>}
      </CardBody>
    </Card>
  );
}

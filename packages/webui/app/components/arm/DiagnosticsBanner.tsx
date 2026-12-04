import {
  Activity,
  CircleCheck,
  CircleOff,
  ListEnd,
  ShieldCheck,
} from "lucide-react";
import { Badge, OutcomeBadge } from "@/app/components/ui/Badge";
import { Button } from "@/app/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { useI18n } from "@/app/lib/i18n";
import type { StatusResponse } from "@/app/lib/types";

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
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "medium",
  });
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
              tone={info.daemonRunning ? "active" : "neutral"}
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
                        {date.format(new Date(value))}
                      </time>
                    </dd>
                  </div>
                ),
            )}
          </dl>
        )}
        {info.hint && <p className="mt-3 text-sm text-muted">{info.hint}</p>}
        {info.lastError && (
          <p className="mt-3 wrap-anywhere rounded-lg bg-danger-soft p-3 font-mono text-xs text-danger">
            {info.lastError}
          </p>
        )}
      </CardBody>
    </Card>
  );
}

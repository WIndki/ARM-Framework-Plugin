import { Activity, Braces, ListTree, Route } from "lucide-react";
import type { StatusResponse, TelemetryRecord } from "@/contracts";
import { CursorProgress } from "../components/arm/CursorProgress";
import { DiagnosticsBanner } from "../components/arm/DiagnosticsBanner";
import { OutcomeBadge } from "../components/arm/StatusBadges";
import { Badge } from "../components/ui/Badge";
import { Card, CardBody, CardHeader } from "../components/ui/Card";
import { type DataColumn, DataTable } from "../components/ui/DataTable";
import { EmptyState } from "../components/ui/EmptyState";
import { formatDate, formatNumber } from "../lib/format";
import { useI18n } from "../lib/i18n";
import type { RuntimeActions } from "../lib/ui-types";

const latency = (row: TelemetryRecord) =>
  row.event === "batch"
    ? row.backgroundBatchLatencyMs
    : row.foregroundHookLatencyMs;
const tokenCount = (row: TelemetryRecord) =>
  row.tokens.input + row.tokens.output;

export function RuntimePage({
  status,
  records,
  actions,
}: {
  status: StatusResponse | undefined;
  records: readonly TelemetryRecord[];
  actions: RuntimeActions;
}) {
  const { t, locale } = useI18n();
  const number = (value: number) =>
    formatNumber(value, locale, { maximumFractionDigits: 1 });
  const textSort =
    (get: (row: TelemetryRecord) => string | undefined) =>
    (a: TelemetryRecord, b: TelemetryRecord) =>
      (get(a) ?? "").localeCompare(get(b) ?? "", locale);
  const columns: DataColumn<TelemetryRecord>[] = [
    {
      id: "timestamp",
      label: t("timestamp"),
      render: (row) => (
        <time dateTime={row.timestamp}>
          {formatDate(row.timestamp, locale, {
            dateStyle: "short",
            timeStyle: "medium",
          })}
        </time>
      ),
      compare: textSort((row) => row.timestamp),
    },
    {
      id: "event",
      label: t("event"),
      render: (row) => <Badge>{t(row.event)}</Badge>,
      compare: textSort((row) => row.event),
    },
    {
      id: "source",
      label: t("source"),
      render: (row) => (
        <code className="block max-w-36 truncate" title={row.sourceId}>
          {row.sourceId ?? "–"}
        </code>
      ),
      compare: textSort((row) => row.sourceId),
    },
    {
      id: "outcome",
      label: t("outcome"),
      render: (row) => <OutcomeBadge outcome={row.outcome} />,
      compare: textSort((row) => row.outcome),
    },
    {
      id: "latency",
      label: t("latencyMs"),
      render: (row) => number(latency(row)),
      compare: (a, b) => latency(a) - latency(b),
    },
    {
      id: "verification",
      label: t("verification"),
      render: (row) => (
        <span title={t("verificationOrder")}>
          {row.verificationPassCount} / {row.verificationRejectCount} /{" "}
          {row.retryCount}
        </span>
      ),
      compare: (a, b) =>
        a.verificationPassCount - b.verificationPassCount ||
        a.verificationRejectCount - b.verificationRejectCount ||
        a.retryCount - b.retryCount,
    },
    {
      id: "tokens",
      label: t("totalTokens"),
      render: (row) => (
        <span title={t("tokenOrder")}>
          {number(tokenCount(row))} / {number(row.tokens.reasoning)}
        </span>
      ),
      compare: (a, b) => tokenCount(a) - tokenCount(b),
    },
    {
      id: "lag",
      label: t("lag"),
      render: (row) => (row.lineLag === undefined ? "–" : number(row.lineLag)),
      compare: (a, b) => (a.lineLag ?? -1) - (b.lineLag ?? -1),
    },
    {
      id: "error",
      label: t("error"),
      render: (row) => (
        <span title={row.error} className="block max-w-48 truncate">
          {row.error ?? "–"}
        </span>
      ),
      compare: textSort((row) => row.error),
    },
  ];
  const cursors = Object.entries(status?.cursors ?? {});
  return (
    <>
      {status && <DiagnosticsBanner status={status} {...actions} />}
      <section className="grid gap-3" aria-label={t("trajectoryCursors")}>
        <h2 className="console-section-title">
          <Route size={19} aria-hidden />
          {t("trajectoryCursors")} <Badge>{cursors.length}</Badge>
        </h2>
        {cursors.length ? (
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {cursors.map(([sourceId, cursor]) => (
              <CursorProgress
                key={sourceId}
                sourceId={sourceId}
                cursor={cursor}
              />
            ))}
          </div>
        ) : (
          <EmptyState icon={Route} title={t("noCursors")} />
        )}
      </section>
      <section className="grid min-w-0 gap-3" aria-label={t("batchTelemetry")}>
        <h2 className="console-section-title">
          <Activity size={19} aria-hidden />
          {t("batchTelemetry")} <Badge>{records.length}</Badge>
        </h2>
        <Card>
          <CardBody>
            <DataTable
              columns={columns}
              rows={records.toReversed()}
              rowKey={(row, index) =>
                `${row.sourceId}:${row.timestamp}:${index}`
              }
              empty={<EmptyState icon={Activity} title={t("noTelemetry")} />}
            />
          </CardBody>
        </Card>
      </section>
      {status && (
        <Card>
          <CardHeader icon={ListTree} title={t("schedulerState")} />
          <CardBody className="grid gap-4">
            {status.handoffSummary && (
              <section className="space-y-2">
                <h3 className="font-medium">{t("handoff")}</h3>
                <p className="wrap-anywhere whitespace-pre-wrap text-sm text-muted">
                  {status.handoffSummary.text}
                </p>
              </section>
            )}
            <details>
              <summary className="console-summary">
                <Braces size={16} aria-hidden />
                {t("rawState")}
              </summary>
              <pre className="console-code mt-3">
                {JSON.stringify(status, null, 2)}
              </pre>
            </details>
          </CardBody>
        </Card>
      )}
    </>
  );
}

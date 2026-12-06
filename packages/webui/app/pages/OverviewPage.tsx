import {
  Archive,
  ArrowUpRight,
  Cpu,
  Database,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type {
  MemoryResponse,
  StatusResponse,
  TelemetryRecord,
  WorkspaceScope,
} from "@/contracts";
import { DiagnosticsBanner } from "../components/arm/DiagnosticsBanner";
import { MarkdownPreview } from "../components/arm/MarkdownPreview";
import { TrendChart } from "../components/arm/TrendChart";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card, CardBody, CardHeader } from "../components/ui/Card";
import { EmptyState } from "../components/ui/EmptyState";
import { KpiCard } from "../components/ui/KpiCard";
import { formatNumber } from "../lib/format";
import { useI18n } from "../lib/i18n";
import type { AnchorHandler, RuntimeActions } from "../lib/ui-types";

export function OverviewPage({
  status,
  memory,
  records,
  scope,
  actions,
  onAnchor,
  onArchives,
}: {
  status: StatusResponse | undefined;
  memory: MemoryResponse | null | undefined;
  records: readonly TelemetryRecord[];
  scope: WorkspaceScope;
  actions: RuntimeActions;
  onAnchor: AnchorHandler;
  onArchives: () => void;
}) {
  const { t, locale } = useI18n();
  const number = (value: number) => formatNumber(value, locale);
  const percent = (value: number) =>
    formatNumber(value, locale, {
      style: "percent",
      maximumFractionDigits: 1,
    });
  const active = memory?.document.semantics.filter(
    (block) => (block.status ?? "active") === "active",
  );
  const batch = records.filter(({ event }) => event === "batch");
  const totals = batch.reduce(
    (sum, record) => ({
      input: sum.input + record.tokens.input,
      cached: sum.cached + record.tokens.cachedInput,
      tokens: sum.tokens + record.tokens.input + record.tokens.output,
      pass: sum.pass + record.verificationPassCount,
      reject: sum.reject + record.verificationRejectCount,
    }),
    { input: 0, cached: 0, tokens: 0, pass: 0, reject: 0 },
  );
  const latency = batch.reduce(
    (sum, record) => sum + record.backgroundBatchLatencyMs,
    0,
  );
  const verified = totals.pass + totals.reject;
  return (
    <>
      {status && <DiagnosticsBanner status={status} {...actions} />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          icon={Database}
          label={t("committedVersion")}
          value={status ? `v${status.committedVersion}` : "–"}
          caption={
            memory ? `${memory.fileName} · ${t("active")}` : t("uninitialized")
          }
        />
        <KpiCard
          icon={Sparkles}
          tone="success"
          label={t("activeMemories")}
          value={active?.length ?? "–"}
          caption={`${number(memory?.document.episodics.length ?? 0)} ${t("episodic")}`}
        />
        <KpiCard
          icon={Cpu}
          label={t("cacheEfficiency")}
          value={
            totals.input
              ? percent(Math.min(1, totals.cached / totals.input))
              : "–"
          }
          caption={`${t("totalTokens")} · ${number(totals.tokens)}`}
        />
        <KpiCard
          icon={ShieldCheck}
          tone="success"
          label={t("latencyVerification")}
          value={
            batch.length
              ? `${number(Math.round(latency / batch.length))} ${t("milliseconds")}`
              : "–"
          }
          caption={
            t("verificationPasses") +
            " · " +
            number(totals.pass) +
            (verified ? ` / ${percent(totals.pass / verified)}` : "")
          }
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <TrendChart records={records} kind="latency" />
        <TrendChart records={records} kind="tokens" />
      </div>
      <Card>
        <CardHeader
          icon={Sparkles}
          title={t("latestMemories")}
          action={
            <Button icon={Archive} size="sm" onClick={onArchives}>
              {t("archives")} <Badge>{memory?.archives.length ?? 0}</Badge>
            </Button>
          }
        />
        <CardBody>
          {active?.length ? (
            <ul className="divide-y divide-line">
              {active
                .toSorted(
                  (a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)),
                )
                .slice(0, 4)
                .map((block) => (
                  <li
                    key={block.id}
                    className="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <Button
                      size="sm"
                      icon={ArrowUpRight}
                      onClick={() =>
                        onAnchor({ id: block.id, file: "memories.md" })
                      }
                    >
                      ^{block.id}
                    </Button>
                    <div className="min-w-0 flex-1">
                      <MarkdownPreview
                        text={block.text}
                        scope={scope}
                        onAnchor={onAnchor}
                      />
                    </div>
                  </li>
                ))}
            </ul>
          ) : (
            <EmptyState icon={Sparkles} title={t("noActiveMemories")} />
          )}
        </CardBody>
      </Card>
    </>
  );
}

import {
  Archive,
  ArrowUpRight,
  Cpu,
  Database,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { DiagnosticsBanner } from "@/app/components/arm/DiagnosticsBanner";
import type { AnchorHandler } from "@/app/components/arm/MarkdownPreview";
import { MarkdownPreview } from "@/app/components/arm/MarkdownPreview";
import { TrendChart } from "@/app/components/arm/TrendChart";
import { Badge } from "@/app/components/ui/Badge";
import { Button } from "@/app/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { KpiCard } from "@/app/components/ui/KpiCard";
import { useI18n } from "@/app/lib/i18n";
import type {
  MemoryResponse,
  StatusResponse,
  TelemetryRecord,
} from "@/app/lib/types";

export interface RuntimeActions {
  onVerify: () => void;
  onDrain: () => void;
  pending?: "verify" | "drain";
}

export function OverviewPage({
  status,
  memory,
  records,
  actions,
  onAnchor,
  onArchives,
}: {
  status: StatusResponse | undefined;
  memory: MemoryResponse | null | undefined;
  records: readonly TelemetryRecord[];
  actions: RuntimeActions;
  onAnchor: AnchorHandler;
  onArchives: () => void;
}) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, {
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
          value={status ? "v" + status.committedVersion : "–"}
          caption={
            memory ? memory.fileName + " · " + t("active") : t("uninitialized")
          }
        />
        <KpiCard
          icon={Sparkles}
          tone="active"
          label={t("activeMemories")}
          value={active?.length ?? "–"}
          caption={
            number.format(memory?.document.episodics.length ?? 0) +
            " " +
            t("episodic")
          }
        />
        <KpiCard
          icon={Cpu}
          label={t("cacheEfficiency")}
          value={
            totals.input
              ? percent.format(Math.min(1, totals.cached / totals.input))
              : "–"
          }
          caption={t("totalTokens") + " · " + number.format(totals.tokens)}
        />
        <KpiCard
          icon={ShieldCheck}
          tone="active"
          label={t("latencyVerification")}
          value={
            batch.length
              ? number.format(Math.round(latency / batch.length)) + " ms"
              : "–"
          }
          caption={
            t("verificationPasses") +
            " · " +
            number.format(totals.pass) +
            (verified ? " / " + percent.format(totals.pass / verified) : "")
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
                    <MarkdownPreview text={block.text} />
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

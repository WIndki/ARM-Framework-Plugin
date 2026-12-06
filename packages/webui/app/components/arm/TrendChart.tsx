import { Activity, ChartNoAxesColumnIncreasing } from "lucide-react";
import { useId, useState } from "react";
import type { TelemetryRecord } from "@/contracts";
import { formatDate, formatNumber } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { Card, CardBody, CardHeader } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";

const width = 480;
const height = 136;
const baseline = 122;
const series = ["input", "cached", "output", "reasoning"] as const;

function tokenValues({ tokens }: TelemetryRecord) {
  // 缓存命中和推理 Token 分别属于输入和输出总数，绘图时按互斥区间计算。
  return [
    Math.max(0, tokens.input - tokens.cachedInput),
    tokens.cachedInput,
    Math.max(0, tokens.output - tokens.reasoning),
    tokens.reasoning,
  ];
}

export function TrendChart({
  records,
  kind,
}: {
  records: readonly TelemetryRecord[];
  kind: "latency" | "tokens";
}) {
  const { t, locale } = useI18n();
  const [focused, setFocused] = useState<number>();
  const detailId = useId();
  const batches = records.filter(({ event }) => event === "batch").slice(-24);
  const buckets = batches.map(tokenValues);
  const latency = kind === "latency";
  const title = t(latency ? "latency" : "tokens");
  const step = width / Math.max(1, batches.length);
  const max = Math.max(
    1,
    ...(latency
      ? batches.map(({ backgroundBatchLatencyMs }) => backgroundBatchLatencyMs)
      : buckets.map((parts) => parts.reduce((a, b) => a + b, 0))),
  );
  const y = (value: number) => baseline - (value / max) * 108;
  const points = batches.map(
    (record, index) =>
      [step * (index + 0.5), y(record.backgroundBatchLatencyMs)] as const,
  );
  const first = points[0];
  const last = points.at(-1);
  const line = points.map((point) => point.join(",")).join(" ");
  const formatter = (value: number) =>
    formatNumber(value, locale, { maximumFractionDigits: 1 });
  const selected = focused === undefined ? undefined : batches[focused];
  function detail(record: TelemetryRecord) {
    const metrics = latency
      ? `${formatter(record.backgroundBatchLatencyMs)} ${t("milliseconds")}`
      : tokenValues(record)
          .map((value, index) => {
            const key = series[index];
            return key ? `${t(key)} ${formatter(value)}` : "";
          })
          .join(" · ");
    return (
      formatDate(record.timestamp, locale, {
        dateStyle: "short",
        timeStyle: "medium",
      }) +
      " · " +
      metrics
    );
  }

  return (
    <Card>
      <CardHeader
        icon={latency ? Activity : ChartNoAxesColumnIncreasing}
        title={title}
      />
      <CardBody>
        {batches.length === 0 ? (
          <EmptyState title={t("noBatches")} />
        ) : (
          <>
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="ui-trend"
              aria-label={title}
            >
              <title>{title}</title>
              <line
                x1="0"
                x2={width}
                y1={baseline}
                y2={baseline}
                className="chart-baseline"
              />
              {latency && first && last && (
                <>
                  <polygon
                    points={
                      first[0] +
                      "," +
                      baseline +
                      " " +
                      line +
                      " " +
                      last[0] +
                      "," +
                      baseline
                    }
                    className="chart-area"
                  />
                  <polyline points={line} className="chart-line" />
                  {points.map(([x, position], index) => (
                    <circle
                      key={x}
                      cx={x}
                      cy={position}
                      r={index === focused ? 5 : 3}
                      className="chart-dot"
                    />
                  ))}
                </>
              )}
              {!latency &&
                buckets.map((parts, index) => {
                  let offset = 0;
                  return parts.map((value, part) => {
                    const bottom = y(offset);
                    offset += value;
                    return (
                      <rect
                        key={`${index}:${part}`}
                        className={`chart-${series[part]}`}
                        x={step * (index + 0.16)}
                        y={y(offset)}
                        width={step * 0.68}
                        height={bottom - y(offset)}
                      />
                    );
                  });
                })}
              {batches.map((record, index) => (
                <a
                  key={record.timestamp + index}
                  href={`#${detailId}`}
                  aria-label={detail(record)}
                  onFocus={() => setFocused(index)}
                  onBlur={() => setFocused(undefined)}
                  onPointerEnter={() => setFocused(index)}
                  onPointerLeave={() => setFocused(undefined)}
                  onClick={(event) => event.preventDefault()}
                >
                  <rect
                    x={step * index}
                    y="0"
                    width={step}
                    height={height}
                    className="chart-hit"
                  />
                  <title>{detail(record)}</title>
                </a>
              ))}
            </svg>
            {!latency && (
              <ul className="flex flex-wrap gap-3 text-xs text-muted">
                {series.map((key) => (
                  <li key={key} className="flex items-center gap-1">
                    <svg width="10" height="10" aria-hidden>
                      <rect
                        width="10"
                        height="10"
                        rx="2"
                        className={`chart-${key}`}
                      />
                    </svg>
                    {t(key)}
                  </li>
                ))}
              </ul>
            )}
            <p
              id={detailId}
              className="mt-2 min-h-5 text-xs text-muted"
              aria-live="polite"
            >
              {selected && detail(selected)}
            </p>
          </>
        )}
      </CardBody>
    </Card>
  );
}

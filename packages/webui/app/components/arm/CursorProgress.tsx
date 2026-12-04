import { GitCommitHorizontal } from "lucide-react";
import { useI18n } from "@/app/lib/i18n";
import type { TrajectoryCursor } from "@/app/lib/types";

export function CursorProgress({
  sourceId,
  cursor,
}: {
  sourceId: string;
  cursor: TrajectoryCursor;
}) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale);
  const { completedUnit, inflightUnit, scheduledUnit, byteOffset } = cursor;
  return (
    <section className="grid gap-3 rounded-xl border border-line p-4">
      <header className="flex items-center gap-2">
        <GitCommitHorizontal
          size={17}
          className="shrink-0 text-brand"
          aria-hidden
        />
        <h3
          className="min-w-0 flex-1 truncate font-mono text-sm"
          title={sourceId}
        >
          {sourceId}
        </h3>
        <span className="text-sm tabular-nums">
          {number.format(completedUnit)} / {number.format(scheduledUnit)}
        </span>
      </header>
      <progress
        className="ui-progress"
        aria-label={sourceId}
        value={completedUnit}
        max={Math.max(1, scheduledUnit)}
      />
      <dl className="flex flex-wrap gap-x-4 text-xs text-muted">
        <div className="flex gap-1">
          <dt>{t("inflight")}</dt>
          <dd>{number.format(inflightUnit)}</dd>
        </div>
        <div className="flex gap-1">
          <dt>{t("lag")}</dt>
          <dd>{number.format(Math.max(0, scheduledUnit - completedUnit))}</dd>
        </div>
        {byteOffset !== undefined && (
          <div className="flex gap-1">
            <dt>{t("bytes")}</dt>
            <dd>{number.format(byteOffset)}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

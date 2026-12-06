import { GitCommitHorizontal } from "lucide-react";
import type { TrajectoryCursor } from "@/contracts";
import { formatNumber } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { Card, CardBody, CardHeader } from "../ui/Card";

export function CursorProgress({
  sourceId,
  cursor,
}: {
  sourceId: string;
  cursor: TrajectoryCursor;
}) {
  const { t, locale } = useI18n();
  const number = (value: number) => formatNumber(value, locale);
  const { completedUnit, scheduledUnit, byteOffset } = cursor;
  return (
    <Card>
      <CardHeader
        icon={GitCommitHorizontal}
        title={
          <span className="block truncate font-mono text-sm" title={sourceId}>
            {sourceId}
          </span>
        }
        action={
          <span className="text-sm tabular-nums">
            {number(completedUnit)} / {number(scheduledUnit)}
          </span>
        }
      />
      <CardBody className="grid gap-3">
        <progress
          className="ui-progress"
          aria-label={sourceId}
          value={completedUnit}
          max={Math.max(1, scheduledUnit)}
        />
        <dl className="flex flex-wrap gap-x-4 text-xs text-muted">
          <div className="flex gap-1">
            <dt>{t("lag")}</dt>
            <dd>{number(Math.max(0, scheduledUnit - completedUnit))}</dd>
          </div>
          {byteOffset !== undefined && (
            <div className="flex gap-1">
              <dt>{t("bytes")}</dt>
              <dd>{number(byteOffset)}</dd>
            </div>
          )}
        </dl>
      </CardBody>
    </Card>
  );
}

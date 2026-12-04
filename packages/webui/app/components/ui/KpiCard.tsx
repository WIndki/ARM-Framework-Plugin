import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardBody } from "./Card";

export function KpiCard({
  icon: Icon,
  label,
  value,
  delta,
  caption,
  tone = "active",
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  delta?: ReactNode;
  caption?: ReactNode;
  tone?: "active" | "stale" | "contradicted" | "downgraded";
}) {
  return (
    <Card>
      <CardBody>
        <div className="flex items-center justify-between gap-3">
          <span className="ui-medallion" data-tone={tone}>
            <Icon size={19} aria-hidden />
          </span>
          {delta && (
            <span className="text-xs font-semibold text-brand">{delta}</span>
          )}
        </div>
        <p className="mt-4 text-sm text-muted">{label}</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
          {value}
        </p>
        {caption && <p className="mt-1 text-xs text-muted">{caption}</p>}
      </CardBody>
    </Card>
  );
}

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardBody } from "./Card";

export function KpiCard({
  icon: Icon,
  label,
  value,
  caption,
  tone = "success",
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  caption?: ReactNode;
  tone?: "neutral" | "info" | "success" | "warning" | "danger";
}) {
  return (
    <Card>
      <CardBody>
        <span className="ui-medallion" data-tone={tone}>
          <Icon size={19} aria-hidden />
        </span>
        <p className="mt-4 text-sm text-muted">{label}</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
          {value}
        </p>
        {caption && <p className="mt-1 text-xs text-muted">{caption}</p>}
      </CardBody>
    </Card>
  );
}

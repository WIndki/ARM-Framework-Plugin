import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardBody, CardHeader } from "./Card";

export function ConfigSection({
  icon,
  title,
  subtitle,
  children,
  className = "grid gap-4",
}: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card>
      <CardHeader icon={icon} title={title} subtitle={subtitle} />
      <CardBody className={className}>{children}</CardBody>
    </Card>
  );
}

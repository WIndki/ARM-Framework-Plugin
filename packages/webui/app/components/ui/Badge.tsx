import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function Badge({
  tone = "neutral",
  icon: Icon,
  children,
}: {
  tone?: "neutral" | "info" | "success" | "warning" | "danger" | "downgraded";
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span className="ui-badge" data-tone={tone}>
      {Icon && <Icon size={13} aria-hidden />}
      {children}
    </span>
  );
}

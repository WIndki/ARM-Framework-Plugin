import type { LucideIcon } from "lucide-react";
import { Inbox } from "lucide-react";

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
}) {
  return (
    <div className="grid justify-items-center gap-3 px-5 py-12 text-center">
      <span className="ui-medallion">
        <Icon size={22} aria-hidden />
      </span>
      <p className="font-semibold">{title}</p>
      {description && (
        <p className="max-w-sm text-sm text-muted">{description}</p>
      )}
    </div>
  );
}

import type { LucideIcon } from "lucide-react";
import { Badge } from "./Badge";

export interface TabOption<T extends string> {
  id: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
}

export function Tabs<T extends string>({
  items,
  value,
  label,
  onChange,
}: {
  items: readonly TabOption<T>[];
  value: T;
  label: string;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="ui-tabs" aria-label={label}>
      {items.map(({ id, label, icon: Icon, count }) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === value}
          onClick={() => onChange(id)}
        >
          {Icon && <Icon size={16} aria-hidden />}
          {label}
          {count !== undefined && <Badge>{count}</Badge>}
        </button>
      ))}
    </fieldset>
  );
}

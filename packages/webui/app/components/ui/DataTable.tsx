import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { useI18n } from "@/app/lib/i18n";
import { EmptyState } from "./EmptyState";

export interface DataColumn<T> {
  id: string;
  label: string;
  render: (row: T) => ReactNode;
  compare?: (a: T, b: T) => number;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
}: {
  columns: readonly DataColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
}) {
  const { t } = useI18n();
  const [sort, setSort] = useState<{ id: string; descending: boolean }>();
  const compare = columns.find(({ id }) => id === sort?.id)?.compare;
  const sorted = compare
    ? [...rows].sort((a, b) =>
        sort?.descending ? compare(b, a) : compare(a, b),
      )
    : rows;
  if (!rows.length)
    return <>{empty ?? <EmptyState title={t("noResults")} />}</>;
  return (
    <div className="overflow-x-auto">
      <table className="ui-table">
        <thead>
          <tr>
            {columns.map(({ id, label, compare }) => {
              const active = sort?.id === id;
              const Icon = active
                ? sort.descending
                  ? ArrowDown
                  : ArrowUp
                : ArrowUpDown;
              return (
                <th
                  key={id}
                  scope="col"
                  aria-sort={
                    active
                      ? sort.descending
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  {compare ? (
                    <button
                      type="button"
                      onClick={() =>
                        setSort({ id, descending: active && !sort.descending })
                      }
                    >
                      {label}
                      <Icon size={14} aria-hidden />
                    </button>
                  ) : (
                    label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={rowKey(row)}
              data-clickable={Boolean(onRowClick)}
              onClick={
                onRowClick
                  ? (event) => {
                      if (
                        !(event.target instanceof Element) ||
                        !event.target.closest("button,a,input,select,textarea")
                      )
                        onRowClick(row);
                    }
                  : undefined
              }
            >
              {columns.map(({ id, render }, index) => (
                <td key={id}>
                  {index === 0 && onRowClick ? (
                    <button
                      type="button"
                      className="text-left text-brand"
                      onClick={() => onRowClick(row)}
                    >
                      {render(row)}
                    </button>
                  ) : (
                    render(row)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

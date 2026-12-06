import type { ReactNode } from "react";

export function FormField({
  label,
  id,
  effective,
  children,
}: {
  label: string;
  id: string;
  effective?: ReactNode;
  children: (control: { id: string; "aria-describedby"?: string }) => ReactNode;
}) {
  const descriptionId = effective === undefined ? undefined : `${id}-effective`;
  return (
    <div className="console-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        ...(descriptionId && { "aria-describedby": descriptionId }),
      })}
      {descriptionId && (
        <small id={descriptionId} className="text-muted">
          {effective}
        </small>
      )}
    </div>
  );
}

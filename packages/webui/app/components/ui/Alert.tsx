import type { ReactNode } from "react";

export function Alert({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="alert" className={`ui-alert ${className}`}>
      {children}
    </div>
  );
}

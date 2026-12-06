import type { LucideIcon } from "lucide-react";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";
import { useI18n } from "../../lib/i18n";
import { Button } from "./Button";

export function Drawer({
  open,
  onClose,
  title,
  icon: Icon,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerDownOnBackdrop = useRef<number | undefined>(undefined);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // 原生模态对话框限制焦点，并在关闭时将焦点交还原控件。
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
    return () => {
      pointerDownOnBackdrop.current = undefined;
      if (element.open) element.close();
    };
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="ui-drawer"
      aria-labelledby={titleId}
      onPointerDown={(event) => {
        pointerDownOnBackdrop.current =
          event.button === 0 && event.target === event.currentTarget
            ? event.pointerId
            : undefined;
      }}
      onPointerUp={(event) => {
        const startedOnBackdrop =
          pointerDownOnBackdrop.current === event.pointerId;
        pointerDownOnBackdrop.current = undefined;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget
        )
          onClose();
      }}
      onPointerCancel={() => {
        pointerDownOnBackdrop.current = undefined;
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="flex items-center gap-3 border-b border-line p-5">
        {Icon && (
          <span className="ui-medallion">
            <Icon size={19} aria-hidden />
          </span>
        )}
        <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold">
          {title}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label={t("close")}
          onClick={onClose}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
    </dialog>
  );
}

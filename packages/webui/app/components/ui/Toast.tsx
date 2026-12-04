import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useI18n } from "@/app/lib/i18n";
import { Button } from "./Button";

const icons = { success: CircleCheck, error: CircleAlert, info: Info };
type Tone = keyof typeof icons;
type Publish = (message: string, tone?: Tone) => void;
const ToastContext = createContext<Publish | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [items, setItems] = useState<
    { id: number; message: string; tone: Tone }[]
  >([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  function dismiss(id: number) {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  }
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const publish: Publish = (message, tone = "info") => {
    const id = ++next.current;
    setItems((current) => [...current, { id, message, tone }]);
    timers.current.set(
      id,
      setTimeout(() => dismiss(id), 4500),
    );
  };
  return (
    <ToastContext value={publish}>
      {children}
      <div className="ui-toasts" role="status" aria-live="polite">
        {items.map(({ id, message, tone }) => {
          const Icon = icons[tone];
          return (
            <div key={id} data-tone={tone} className="ui-toast">
              <Icon size={18} aria-hidden />
              <span>{message}</span>
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label={t("dismiss")}
                onClick={() => dismiss(id)}
              />
            </div>
          );
        })}
      </div>
    </ToastContext>
  );
}

export function useToast() {
  const publish = useContext(ToastContext);
  if (!publish) throw new Error("useToast requires ToastProvider");
  return publish;
}

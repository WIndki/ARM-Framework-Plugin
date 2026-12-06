import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../lib/i18n";
import { Button } from "./Button";

const icons = { success: CircleCheck, danger: CircleAlert, info: Info };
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
  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const publish = useCallback<Publish>(
    (message, tone = "info") => {
      const id = ++next.current;
      setItems((current) => [...current, { id, message, tone }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), 4500),
      );
    },
    [dismiss],
  );
  const contextValue = useMemo(() => publish, [publish]);
  return (
    <ToastContext value={contextValue}>
      {children}
      <div className="ui-toasts" role="status" aria-live="polite">
        {items.map(({ id, message, tone }) => {
          const Icon = icons[tone];
          return (
            <div key={id} data-tone={tone} className="ui-toast">
              <Icon size={18} aria-hidden />
              <span className="min-w-0 wrap-anywhere">{message}</span>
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

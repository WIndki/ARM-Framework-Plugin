import { Search, X } from "lucide-react";
import { useRef } from "react";
import { useI18n } from "@/app/lib/i18n";
import { Button } from "./Button";

export function SearchInput({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="ui-search">
      <Search size={17} aria-hidden />
      <input
        ref={field}
        type="text"
        value={value}
        aria-label={label ?? t("search")}
        placeholder={label ?? t("search")}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {value && (
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label={t("clear")}
          onClick={() => {
            onChange("");
            field.current?.focus();
          }}
        />
      )}
    </div>
  );
}

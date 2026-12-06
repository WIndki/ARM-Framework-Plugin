import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

interface SelectProps {
  id?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}

function menuPlacement(trigger: HTMLButtonElement) {
  const rect = trigger.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  const spaceAbove = rect.top;
  return {
    visible:
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth,
    above: spaceBelow < 240 && spaceAbove > spaceBelow,
  };
}

export function Select({
  id,
  "aria-describedby": description,
  "aria-label": label,
  value,
  options,
  onChange,
  disabled,
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const triggerId = id ?? `${menuId}-trigger`;
  const [menu, setMenu] = useState<{ index: number; above: boolean }>();
  const selectedIndex = options.findIndex((option) => option.value === value);
  const open = menu !== undefined && !disabled && options.length > 0;
  const index = Math.min(menu?.index ?? 0, options.length - 1);
  const activeId = open ? `${menuId}-${index}` : undefined;

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target)) return;
      if (
        Array.from(triggerRef.current?.labels ?? []).some((label) =>
          label.contains(target),
        )
      ) {
        // 保留触发按钮的焦点，直到标签转发点击事件。
        event.preventDefault();
        return;
      }
      setMenu(undefined);
    }
    function reposition() {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const { visible, above } = menuPlacement(trigger);
      setMenu((current) => {
        if (!visible || !current) return undefined;
        return current.above === above ? current : { ...current, above };
      });
    }
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!activeId) return;
    const listbox = listboxRef.current;
    const option = listbox?.children[index];
    if (!listbox || !(option instanceof HTMLElement)) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    // 只滚动选项列表，让键盘导航期间的页面位置保持稳定。
    if (top < listbox.scrollTop) listbox.scrollTop = top;
    else if (bottom > listbox.scrollTop + listbox.clientHeight)
      listbox.scrollTop = bottom - listbox.clientHeight;
  }, [activeId, index]);

  function show(position: number) {
    const trigger = triggerRef.current;
    if (!trigger || !options.length) return;
    const { visible, above } = menuPlacement(trigger);
    if (visible) setMenu({ index: position, above });
  }

  function close() {
    setMenu(undefined);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function choose(position: number) {
    const option = options[position];
    if (!option) return;
    close();
    onChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case "Escape":
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        close();
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (open) choose(index);
        else show(Math.max(0, selectedIndex));
        break;
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End": {
        event.preventDefault();
        const last = options.length - 1;
        const origin = open ? index : selectedIndex;
        const position = {
          Home: 0,
          End: last,
          ArrowDown: Math.min(last, origin + 1),
          ArrowUp: origin < 0 ? last : Math.max(0, origin - 1),
        }[event.key];
        if (open) setMenu({ ...menu, index: position });
        else show(position);
        break;
      }
    }
  }

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-activedescendant={activeId}
        aria-describedby={description}
        aria-label={label}
        disabled={disabled}
        className="ui-select-trigger"
        onBlur={(event) => {
          if (!rootRef.current?.contains(event.relatedTarget))
            setMenu(undefined);
        }}
        onClick={() => {
          if (open) close();
          else show(Math.max(0, selectedIndex));
        }}
        onKeyDown={onKeyDown}
      >
        <span className="truncate">
          {options[selectedIndex]?.label ?? value}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className="shrink-0 text-muted transition-transform duration-150"
          data-open={open}
        />
      </button>
      <div
        ref={listboxRef}
        id={menuId}
        role="listbox"
        hidden={!open}
        aria-label={label}
        aria-labelledby={label ? undefined : triggerId}
        className="ui-select-menu"
        data-above={menu?.above}
        onMouseDown={(event) => event.preventDefault()}
      >
        {open &&
          options.map((option, position) => (
            // biome-ignore lint/a11y/useFocusableInteractive: 焦点由 combobox 通过 aria-activedescendant 管理。
            // biome-ignore lint/a11y/useKeyWithClickEvents: combobox 的键盘事件负责选中当前选项。
            <div
              key={option.value}
              id={`${menuId}-${position}`}
              role="option"
              aria-selected={option.value === value}
              data-active={position === index}
              className="ui-select-option"
              onMouseEnter={() =>
                setMenu((current) => current && { ...current, index: position })
              }
              onClick={() => choose(position)}
            >
              <span className="wrap-anywhere">{option.label}</span>
              {option.value === value && (
                <Check size={15} aria-hidden className="shrink-0" />
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
